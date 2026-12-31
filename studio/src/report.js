import { controlSummary } from './runtime-evidence.js';
import { Issue } from './contract.js';
import { keyOf } from './project.js';
import { phaseNames, service, dnsNames } from './traffic.js';

export const statuses = { delivered: '已交付', pending: '待决', lost: '已判失' };
export const labels = {
  HANDOFF: '服务边界', LAB_INPUT: '本层输入', LAB_OUTPUT: '本层交付', TRIGGER: '触发条件',
  EXTENSION: '协议调用', PROTOCOL: '协议决策', PROTOCOL_OFF: '角色关闭',
  BLOCKED: '输入受阻', CONTROL: '动态操作', SEND: '发出原报', SUBNET: '子网判断', ARP: '地址解析', SWITCH: '交换决策',
  RIP_RX: '接收通告', RIP_TX: '发送通告', ROUTE: '路由更新', LINK: '链路变化',
  TX: '发送帧', RX: '接收帧', WIRE_DROP: '链路丢帧', FORWARD: '路由转发',
  SPLIT: '分片', REASSEMBLED: '重组完成', ICMP: '差错通知', DROP: '局部丢弃',
  DELIVER: '交付', LOST: '原报判失', ECHO: 'ICMP 回显', DNS: 'DNS 查询',
};

export function summary({ kind, data: d }) {
  switch (kind) {
    case 'CONTROL': return controlSummary(d.command);
    case 'BLOCKED': return d.flowId + ' · 第 ' + d.ordinal + ' 次 · 缺少 IPv4 地址，未发送';
    case 'EXTENSION': return [d.name, d.note || d.action, ...Object.values(d.observations || {})].join(' · ');
    case 'PROTOCOL_OFF': if (d.controlSeq) return d.protocol + '.' + d.role + ' · 操作 #' + d.controlSeq + ' 已停用';
      return `${d.protocol}.${d.role} · 已关闭，未执行`;
    case 'PROTOCOL': return `${d.builtin ? '内置 · ' : ''}${d.protocol}.${d.role} · ${d.action} · ${d.reason}`;
    case 'SEND': return `${d.src} → ${d.dst} · ${d.ipBytes === null ? '' : d.ipBytes + ' B · '}TTL ${d.ttl} · ${service(d.traffic)}`;
    case 'DNS': return `${dnsNames[d.phase]} · ${d.name} · ID ${d.txid}` +
      (['reply','returned'].includes(d.phase) ? ' · ' + (d.address ?? '名称不存在') : '');
    case 'ECHO': return `${phaseNames[d.phase]} · ID ${d.identifier} · 序号 ${d.sequence} · ${d.payloadBytes} B`;
    case 'SUBNET': return `${d.localNet} / ${d.targetNet} · 下一跳 ${d.nextHop ?? '未记录'}`;
    case 'ARP': return `${d.op} · ${d.targetIp} · ${d.outcome}`;
    case 'HANDOFF': return d.service === 'neighbor' ? '给定邻接 · ' + d.targetIp + ' → ' + (d.mac || '未找到') :
      '透明交接 · ' + d.service + ' · ' + d.phase + ' · ' + (d.raw?.length / 2 || 0) + ' B';
    case 'LAB_INPUT': return `${d.inputId} · 第 ${d.ordinal} 次 · ${d.body.kind}${d.body.dst ? ' → ' + d.body.dst : ''}`;
    case 'LAB_OUTPUT': return `${d.inputId} · ${d.medium} · ${d.payload.length / 2} B`;
    case 'TRIGGER': return `${({ controls: '动态操作', actions: '通断', inputs: '本层输入', flows: '业务' })[d.group]} #${d.index + 1} · ${d.dueMs} ms`;
    case 'SWITCH': return `${d.vlan == null ? '' : 'VLAN ' + d.vlan + ' · '}${d.ingress} → ${d.outputs.join('、') || '不转发'} · ${d.reason}`;
    case 'RIP_RX': case 'RIP_TX': return `${d.neighborIp} · ${d.entries.length} 条路由`;
    case 'ROUTE': return `${d.prefix} · ${d.before?.metric ?? '—'} → ${d.after?.metric ?? '—'} · ${d.reason}`;
    case 'LINK': return `${d.linkId} · ${d.up ? '接通' : '断开'} · 代际 ${d.epoch}`;
    case 'TX': case 'RX': case 'WIRE_DROP':
      return `${d.from.nodeId} → ${d.to.nodeId} · ${d.medium.toUpperCase()} · ${d.frameBytes} B${d.reason ? ' · ' + d.reason : ''}`;
    case 'FORWARD': case 'SPLIT':
      return `${d.ingress} → ${d.egress} · MTU ${d.mtu} · ${d.headersOut.map(h => h.len).join(' + ')} B`;
    case 'REASSEMBLED': return `ID ${d.ident} · 载荷 ${d.payloadBytes} B`;
    case 'ICMP': return `${d.type}/${d.code} · ${d.phase}`;
    case 'DROP': case 'LOST': return d.reason === 'vlan_no_egress' ?
      '没有允许该 VLAN 的其他在线出口 · vlan_no_egress' : d.reason;
    case 'DELIVER': return d.ipBytes === null ? d.dst + ' · 对端已接收' : `${d.dst} · ${d.ipBytes} B`;
    default: return kind;
  }
}

export function dropCondition(replay, event, index) {
  if (event.kind !== 'SPLIT' || !event.data.headersOut[index] || event.seq > replay.state.seq) {
    throw new Issue('请选择游标之前的有效分片');
  }
  const packet = replay.state.packets.get(event.traceId);
  return { flowId: packet.flowId, ordinal: packet.ordinal, nodeId: event.nodeId,
    portId: event.data.egress, fragmentIndex: index + 1 };
}

export function displayHex(hex) {
  return hex.match(/.{1,2}/g)?.join(' ').toUpperCase() || '';
}

export function checksum(hex) {
  if (hex.length % 4 === 2) hex += '00';
  let sum = 0;
  for (let i = 0; i < hex.length; i += 4) {
    sum += parseInt(hex.slice(i, i + 4), 16);
    sum = (sum & 0xffff) + (sum >>> 16);
  }
  return sum.toString(16).toUpperCase().padStart(4, '0');
}

export function packetsCSV(result) {
  const keys = ['traceId', 'flowId', 'ordinal', 'sentMs', 'doneMs', 'status', 'reason', 'fragments', 'path'];
  const field = data => {
    const value = Array.isArray(data) ? data.join(' -> ') : String(data ?? '');
    const safe = /^[\s\uFEFF]*[+=@-]|^[\t\r\n]/.test(value) ? "'" + value : value;
    return /[",\r\n]/.test(safe) ? '"' + safe.replaceAll('"', '""') + '"' : safe;
  };
  const rows = result.metrics.packets.map(p => keys.map(k => field(p[k])).join(','));
  return [keys.join(','), ...rows, ''].join('\r\n');
}

export function pairPackets(a, b) {
  const rows = new Map();
  for (const [i, run] of [a, b].entries()) {
    for (const p of run.result.metrics.packets) {
      const key = p.flowId + ' · ' + p.ordinal;
      if (!rows.has(key)) rows.set(key, { key, pair: [null, null] });
      rows.get(key).pair[i] = p;
    }
  }
  return [...rows.values()];
}

// A run id or a gallery name cannot identify a network. Require the same
// devices, port endpoints and flow identities before aligning experiments.
export function sameNetwork(a, b) {
  const shape = p => {
    const sorted = rows => rows.map(row => JSON.stringify(row)).sort();
    return JSON.stringify([
      sorted(p.nodes.map(n => [n.id, n.type, sorted(n.ports.map(port => [port.id, port.medium]))])),
      sorted(p.links.map(l => [l.id, sorted([l.a, l.b].map(e => [e.nodeId, e.portId]))])),
      sorted(p.flows.map(f => [f.id, f.source, f.target])),
    ]);
  };
  return shape(a) === shape(b);
}

export function relatedBaseline(ui, project, delta) {
  const [path, before, after] = delta[0] ?? [];
  const simple = delta.length <= 1 && (path === '/settings/dropOnce' ||
    ![before, after].some(value => value && typeof value === 'object'));
  return sameNetwork(ui.baseline.project, project) &&
    (ui.baselineDocument === ui.documentId || simple);
}

// RIP advertisements have their own control traces. A UDP packet ID cannot
// match them. Align identical announcements and compare the recorded decisions.
export function ripDifference(a, b) {
  const first = new Map();
  for (const run of [a, b]) {
    for (const event of run.events) {
      if (event.kind !== 'RIP_RX') continue;
      const { nodeId, portId, tMs, data } = event;
      for (const entry of data.entries) {
        const key = JSON.stringify([tMs, nodeId, portId, data.neighborIp, entry.prefix, entry.advertised]);
        if (run === a) {
          if (!first.has(key)) first.set(key, []);
          first.get(key).push({ event, entry });
          continue;
        }
        const prior = first.get(key)?.shift();
        if (prior && (prior.entry.action !== entry.action || prior.entry.candidate !== entry.candidate)) {
          return [prior, { event, entry }];
        }
      }
    }
  }
  return null;
}

export function differences(a, b) {
  const rows = [];
  function walk(left, right, path) {
    if (left === right) return;
    if (path.includes('/protocolRoles') && (left === undefined || right === undefined) &&
        (left || right) && typeof (left || right) === 'object') {
      return walk(left ?? {}, right ?? {}, path);
    }
    if (left && right && typeof left === 'object' && typeof right === 'object') {
      const keyed = Array.isArray(left) && [...left, ...right].every(v => v?.id);
      const index = arr => Object.fromEntries(arr.map(v => [v.id, v]));
      if (keyed) return walk(index(left), index(right), path);
      const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
      for (const k of keys) walk(left[k], right[k], path + '/' + k);
    } else {
      rows.push([path, left, right]);
    }
  }
  walk(JSON.parse(keyOf(a)), JSON.parse(keyOf(b)), '');
  return rows;
}

// JSON objects have no key order. Arrays, scalar types and missing keys matter.
export function equalJSON(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === b.length && a.every((item, i) => equalJSON(item, b[i]));
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && equalJSON(a[key], b[key]));
}

export function firstEventDifference(a, b) {
  const count = Math.max(a.events.length, b.events.length);
  for (let i = 0; i < count; i++) {
    if (!equalJSON(a.events[i], b.events[i])) return i + 1;
  }
  return null;
}

export function firstDifference(a, b, seq = firstEventDifference(a, b)) {
  if (!equalJSON(a.result.initial, b.result.initial)) return '初始状态不同';
  if (seq !== null) return `首个不同事件 #${seq}`;
  return equalJSON(a.result.metrics, b.result.metrics) ? '事件与统计一致' : '统计不同';
}

// A single displayed row may be a whole object, an unrecorded program change,
// or two reordered input arrays. Only label comparisons we can actually verify.
export function singleVariable(a, b, delta = differences(a.project, b.project)) {
  if (delta.length !== 1 || a.unverified || b.unverified || !sameNetwork(a.project, b.project)) return false;
  const [path, before, after] = delta[0], left = a.result, right = b.result;
  if (!left.build || left.build !== right.build || !left.sourceDigests ||
      !equalJSON(left.sourceDigests, right.sourceDigests) || !left.initial || !right.initial) return false;
  if (typeof before !== typeof after || !['number', 'boolean'].includes(typeof before)) return false;
  const project = JSON.parse(keyOf(a.project));
  const parts = path.slice(1).split('/'), key = parts.pop();
  let target = project;
  for (const id of parts) {
    if (!target || typeof target !== 'object') return false;
    target = Array.isArray(target) && target.every(row => row?.id)
      ? target.find(row => row.id === id) : Object.hasOwn(target, id) ? target[id] : null;
  }
  if (!target || !Object.hasOwn(target, key) || target[key] !== before) return false;
  target[key] = after;
  if (!equalJSON(project, JSON.parse(keyOf(b.project)))) return false;
  if (equalJSON(left.initial, right.initial)) return true;
  // An MTU is repeated in the initial port state. Allow this exact echo only.
  const match = /^\/nodes\/([^/]+)\/ports\/([^/]+)\/mtu$/.exec(path);
  if (!match) return false;
  const initial = structuredClone(left.initial);
  const port = initial.nodes[match[1]]?.ports[match[2]];
  if (port?.mtu !== before) return false;
  port.mtu = after;
  return equalJSON(initial, right.initial);
}
