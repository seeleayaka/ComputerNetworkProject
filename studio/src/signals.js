// A reading is a location in a recorded call. Never run a protocol to render one.
import { byKey, declaration, scaled, extPrograms, fits, assigned, stack, validSamples } from './extension-model.js';
import { labels, equalJSON } from './report.js';
import { byte } from './frames.js';
import { titles } from './library.js';

const catalogs = new WeakMap();

function catalog(p) {
  if (!catalogs.has(p)) {
    const programs = [...(p.programs || []), ...(p.protocols?.programs || []), ...extPrograms(p)];
    catalogs.set(p, new Map(programs.map(v => [v.id, v])));
  }
  return catalogs.get(p);
}

export function checkReadings(project, event, sent, expect, parent) {
  const d = event.data;
  for (const record of event.kind === 'RIP_RX' ? d.entries : [d]) {
    if (!record.observations) continue;
    const version = catalog(project).get(record.programId);
    expect(project.settings.captureInputs && validSamples(version, record.observations), '未开启采集、读数未声明或类型不符');
  }
  if (event.kind !== 'EXTENSION') return;
  const x = byKey(project, d.protocol), actor = project.nodes.find(n => n.id === event.nodeId);
  expect(x && actor && x.name === d.name && x.layer === d.layer && x.lower === d.lower &&
    assigned(actor, x, d.role) === d.programId && (d.programId !== null || d.action === 'drop') &&
    event.portId && (!d.patch?.length) && (d.callback === 'on_timer' || d.callback === 'on_' + d.role) &&
    (d.action === 'wait') === (d.delayMs != null) && (!['wait', 'cancel'].includes(d.action) || d.key) &&
    (!d.close || d.action === 'down'), '自定义协议的角色或版本与工程不符');
  if (d.lower === 'bridge') {
    expect(actor.vlan?.protocol === x.id && actor.vlan.ports[event.portId], '交换机未启用这个端口协议');
  } else {
    const traffic = sent?.event.data.traffic;
    expect(traffic?.kind === 'extension' && stack(project, traffic.protocol).includes(x) &&
      [sent.event.nodeId, sent.target].includes(event.nodeId), '协议不属于这次端点通信');
  }
  expect(!!d.inputs === !!project.settings.captureInputs && !!d.inputs === !!d.outputs, '协议采集状态不符');
  if (d.inputs) {
    const version = catalog(project).get(d.programId || x[d.role]);
    const spec = declaration(version);
    for (const io of [d.inputs, d.outputs]) {
      expect(Object.entries(io.values).every(([k, v]) => fits(spec.fields.find(f => f.key === k), v)),
        '采集字段与程序声明不符');
    }
    const a = parent?.data;
    let previous;
    if (parent?.kind === 'SEND') {
      const initial = Object.fromEntries(spec.fields.map(f => [f.key, f.initial]));
      expect(d.callback === 'on_send' && x.id === a.traffic?.protocol &&
        equalJSON(d.inputs.values, { ...initial, ...a.traffic.values }), '发起程序的字段与实验输入不符');
      previous = (a.traffic.body ?? '').toLowerCase();
    } else if (parent?.kind === 'EXTENSION' && d.callback !== 'on_timer' &&
        ((a.action === 'down' && a.lower === x.id && d.role === 'send') ||
        (a.action === 'up' && x.lower === a.protocol && d.role === 'receive'))) {
      previous = a.outputs.hex;
    } else if (parent?.kind === 'HANDOFF' && a.phase === 'receive' && d.callback === 'on_receive') {
      previous = a.raw ?? '';
    } else if (parent?.kind === 'PROTOCOL' && a.protocol === x.lower && ['ipv4', 'udp'].includes(x.lower) &&
        a.role === 'receive' && d.callback === 'on_receive') {
      previous = a.outputs?.payload;
    }
    if (previous != null) expect(previous === d.inputs.hex, '上游输出和接收输入的字节不符');
  }
}

export function checkFault(event, sent, expect) {
  const { kind, nodeId, data: d } = event, fault = sent?.event.data.traffic?.fault;
  if (kind === 'TX' || d.phase === 'send') {
    if (!fault || sent.faultSeq) return;
    let raw = d.raw || '';
    if (kind === 'TX') {
      if (d.frameHex.slice(24, 30) !== '080045') return;
      raw = d.frameHex.slice(28);
    }
    if (kind === 'TX' || d.service === 'network') {
      if (raw.length < 80 || byte(raw, 0) !== 69 || byte(raw, 9) !== 6 || (byte(raw, 6, 2) & 8191)) return;
      raw = raw.slice(40, 2 * byte(raw, 2, 2));
    } else if (d.service !== 'datagram') return;
    if (raw.length < 40) return;
    const width = (byte(raw, 12) >> 4) * 4, flags = byte(raw, 13), size = raw.length / 2 - width;
    if (width >= 20 && (fault === 'first_data' ? nodeId === sent.event.nodeId && size > 0 && !(flags & 7) :
        fault === 'first_ack' && nodeId === sent.target && size === 0 && flags === 16)) sent.faultSeq = event.seq;
  } else {
    const marked = sent?.faultSeq != null && sent.faultSeq === event.parentSeq;
    // A coincident fragment loss is checked separately against dropOnce.
    expect(marked ? ['injected', 'link_changed_in_flight', 'tcp_' + fault].includes(d.reason) :
      !['tcp_first_ack', 'tcp_first_data'].includes(d.reason), 'TCP 故障与实验输入或实际帧不符');
  }
}

const eventCache = new WeakMap();
const fieldUnits = { frameBytes: 'B', ipBytes: 'B', payloadBytes: 'B', delayMs: 'ms', queuedMs: 'ms', txMs: 'ms',
  len: 'B', mtu: 'B', offset: ' × 8 B' };
const names = { frameBytes: '帧长', payloadBytes: '载荷长度', ipBytes: 'IP 总长', delayMs: '传播时延', queuedMs: '排队时间',
  txMs: '发送时长', ttl: 'TTL', len: '长度', src_port: '源端口', dst_port: '目的端口', offset: '片偏移',
  metric: '度量', mtu: 'MTU', vlan: 'VLAN ID', checksum: '校验和', ether_type: '帧类型' };
const ignored = new Set(['patch', 'now_ms', 'causeSeq', 'relatedSeq', 'headerHex', 'frameHex', 'observations', 'traffic']);

export function readings(p, event) {
  if (eventCache.has(event)) return eventCache.get(event);
  const { data, kind } = event;
  const custom = kind === 'EXTENSION';
  const result = [];
  const program = x => catalog(p).get(x.programId);
  const prefix = custom || kind === 'PROTOCOL' ? kind + '/' + data.protocol : kind;
  const group = custom ? data.name : kind === 'PROTOCOL' ? titles[data.protocol] : labels[kind];
  function add(path, value, name, unit = '', primary = false) {
    if (Number.isFinite(value) || typeof value === 'string') {
      result.push({ key: prefix + '/' + path, group, name, unit, value, primary });
    }
  }
  for (const [i, row] of (kind === 'RIP_RX' ? data.entries : [data]).entries()) {
    if (!row.observations) continue;
    const spec = declaration(program(row));
    for (const f of spec.signals) {
      if (Object.hasOwn(row.observations, f.key)) add('signal/' + f.key + (kind === 'RIP_RX' ? '/' + i : ''),
        row.observations[f.key], f.name + (kind === 'RIP_RX' ? ' #' + i : ''), f.unit || '', true);
    }
  }
  if (custom) {
    const spec = declaration(program(data));
    for (const [key, title] of [['outputs', '输出'], ['inputs', '输入']]) {
      const values = data[key]?.values;
      if (!values) continue;
      for (const f of spec.fields) {
        if (Object.hasOwn(values, f.key)) add(key + '/' + f.key, scaled(f, values[f.key]), title + ' · ' + f.name, f.unit);
      }
      add(key + '/_bytes', data[key].hex.length / 2, title + ' · 字节数', 'B');
    }
  } else {
    const walk = (obj, path, title, depth) => {
      for (const [key, value] of Object.entries(obj)) {
        if (ignored.has(key)) continue;
        if (Number.isFinite(value)) add(path + key, value, title + (names[key] || key), fieldUnits[key]);
        else if (typeof value === 'string' && ['action', 'reason', 'phase', 'note', 'op', 'outcome'].includes(key))
          add(path + key, value, title + ({ action: '动作', reason: '原因', phase: '阶段', note: '说明', op: '操作', outcome: '结果' })[key]);
        else if (typeof value === 'string' && ['raw', 'payload', 'levels'].includes(key) && /^(?:[a-f\d]{2})*$/i.test(value))
          add(path + key + '/_bytes', value.length / 2, title + ({raw:'字节串',payload:'载荷',levels:'样值'})[key] + '长度', 'B');
        else if (depth && value && typeof value === 'object' && !Array.isArray(value)) {
          const part = ({ inputs: '输入', outputs: '输出', headerIn: '入站首部' })[key] || key;
          walk(value, path + key + '/', title + part + ' · ', depth - 1);
        }
      }
    };
    walk(data, '', '', 2);
  }
  eventCache.set(event, result);
  return result;
}

export const layerKey = layer => ({ app: 'application', line: 'physical' })[layer] ?? layer;

export function channelList(project, scope) {
  const all = new Map();
  for (let i = scope.position; i >= 0; i--) {
    for (const item of readings(project, scope.rows[i])) if (!all.has(item.key)) all.set(item.key, item);
  }
  return [...all.values()].sort((a, b) => Number(b.primary) - Number(a.primary));
}

export function seriesFor(project, scope, choice) {
  if (!scope.event) return null;
  const items = [], points = [], keys = choice ? [choice.signal, choice.overlay].filter(Boolean) : [];
  const current = scope.event;
  for (let i = scope.position; i >= 0 && points.length < 40; i--) {
    const event = scope.rows[i];
    if (!keys.length && i !== scope.position) {
      // A delivery shares the reading of its receiving callback. An unrelated
      // earlier flow or protocol must never supply the default chart.
      if (current.kind !== 'DELIVER' || !current.traceId) return null;
      if (event.traceId !== current.traceId || event.nodeId !== current.nodeId ||
          (event.kind !== 'EXTENSION' && event.kind !== 'PROTOCOL')) continue;
    }
    const d = readings(project, event);
    if (!keys.length) {
      const first = d.find(c => c.primary);
      if (first) keys.push(first.key);
      else if (event.kind === 'EXTENSION') {
        const candidate = d.find(c => c.key.includes('/outputs/') && !c.key.endsWith('/_bytes'));
        if (candidate) keys.push(candidate.key);
      }
    }
    if (!keys.length) {
      if (event.kind !== 'DELIVER') return null;
      continue;
    }
    const values = keys.map((k, j) => {
      const hit = d.find(c => c.key === k);
      if (!hit || (items[j] && (items[j].unit !== hit.unit || typeof items[j].value !== typeof hit.value))) return null;
      if (keys.length > 1 && (typeof hit.value !== 'number' || items.some(a => a && a.unit !== hit.unit))) return null;
      items[j] ??= { ...hit, seq: event.seq };
      return hit.value;
    });
    if (values.some(v => v !== null)) points.push({ values, seq: event.seq, tMs: event.tMs, node: event.nodeId });
  }
  if (!keys.length) return null;
  return { items, points: points.reverse(), kind: choice?.kind || (points.length === 1 ? 'value' : 'line') };
}
