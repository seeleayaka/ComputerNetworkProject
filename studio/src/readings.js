import { framePair } from './layers.js';
import { dnsNames, phaseNames, service } from './traffic.js';
import { labels, summary } from './report.js';
import { endpoint } from './project.js';
import { actionTitle, api, byKey, display, hexView } from './extension-model.js';

const bytes = raw => typeof raw === 'string' ? raw.length / 2 : undefined;
const octets = raw => typeof raw === 'string' ? `${bytes(raw)} B` : '未记录';
const portPair = o => o?.src_port != null && o?.dst_port != null ? `${o.src_port} → ${o.dst_port}` : '';
const size = n => n == null ? '未记录' : `${n} B`;
const action = d => d.reason || d.action || '无返回值';
const envelope = (label, raw) => `${label} ${octets(raw)}`;

// A frame can wait behind other frames. Use its own encoding, never just the
// last sample on the cable. Reception does not imply that decoding succeeded.
export function lineSample(run, event) {
  if (!event || event.seq > run.state.seq) return null;
  if (event.kind === 'LAB_OUTPUT' && event.data.medium === 'bits') {
    const parent = run.events[event.parentSeq - 1];
    return parent && parent.seq < event.seq && parent.traceId === event.traceId &&
      parent.data.protocol === 'line' ? lineSample(run, parent) : null;
  }
  if (event.kind === 'PROTOCOL' && event.data.protocol === 'line') {
    return { event, ...event.data, result: event.data.outputs };
  }
  if (!['TX', 'RX', 'WIRE_DROP'].includes(event.kind)) return null;
  const { tx } = framePair(run, event);
  if (!tx || tx.seq > event.seq) return null;
  if (tx.data.preheatLevels != null) {
    return { event: tx, protocol: 'line', role: 'send', preheat: true,
      inputs: { payload: tx.data.frameHex }, result: { raw: tx.data.preheatLevels } };
  }
  const source = run.events[tx.parentSeq - 1];
  if (source?.kind === 'LAB_INPUT' && source.data.body.kind === 'bits' && source.data.body.levels &&
      source.traceId === tx.traceId) {
    return { event: source, protocol: 'line', role: 'send', direct: true,
      inputs: { payload: source.data.body.payload }, result: { raw: source.data.body.levels } };
  }
  if (source?.kind !== 'PROTOCOL' || source.seq >= tx.seq || source.data.protocol !== 'line' ||
      source.data.role !== 'send' || source.nodeId !== tx.nodeId || source.traceId !== tx.traceId) return null;
  return lineSample(run, source);
}

// The simulator timestamps whole frames. Use elapsed transmission time to
// select a window of recorded levels, never to generate or interpolate levels.
export function sampleStart(event, sample, time) {
  if (event.kind !== 'TX' || !event.data.txMs || !sample?.result?.raw) return 0;
  const bits = sample.result.raw.length * 4;
  const fraction = Math.max(0, time - event.tMs) / event.data.txMs;
  return Math.min(Math.max(0, bits - 32), Math.floor(fraction * bits / 32) * 32);
}

function callPair(d) {
  const i = d.inputs, o = d.outputs || {}, send = d.role === 'send';
  const input = i || {};
  const { raw, payload, header, name, target_ip, sender_ip, local_ip } = input;
  let pair;
  switch (d.protocol) {
    case 'line':
      pair = send ? [envelope('帧', payload), o.raw != null ? `${o.raw.length * 4} 个电平样值` : action(d)] :
        [raw == null ? '未采集' : `${raw.length * 4} 个电平样值`, o.payload != null ? envelope('还原帧', o.payload) : action(d)];
      break;
    case 'ethernet': case 'ppp':
      pair = send ? [envelope('载荷', payload), o.raw != null ? envelope('帧', o.raw) : action(d)] :
        [envelope('帧', raw), o.payload != null ? envelope('载荷', o.payload) : action(d)];
      break;
    case 'udp':
      pair = send ? [`${portPair(i)} · 载荷 ${octets(payload)}`, o.raw != null ? envelope('UDP 段', o.raw) : action(d)] :
        [envelope('UDP 段', raw), o.payload != null ? `${portPair(o)} · 载荷 ${octets(o.payload)}` : action(d)];
      break;
    case 'ipv4':
      pair = [header ? `TTL ${header.ttl} · ${size(header.len)}` : envelope('载荷', payload),
        o.packets?.length ? `${o.packets.length} 个数据报 · ${size(o.packets.reduce((n, p) => n + bytes(p), 0))}` :
          o.payload != null ? envelope('载荷', o.payload) : action(d)];
      break;
    case 'dns':
      pair = [name ? `${name} · ID ${input.txid}` : envelope('查询', raw),
        o.raw != null ? envelope(d.callback === 'on_query' ? '查询' : '应答', o.raw) :
          o.address || (o.address === null && d.action === 'accept' ? '名称不存在' : action(d))];
      break;
    case 'rip':
      pair = [`${input.routes?.length ?? '—'} 条路由 · ${input.egress ?? ''}`,
        o.entries ? `通告 ${o.entries.length} 条路由` : action(d)];
      break;
    case 'arp':
      pair = [[local_ip, target_ip || sender_ip].filter(Boolean).join(' · '), action(d)];
      break;
    default:
      pair = [raw != null ? envelope('报文', raw) : payload != null ? envelope('载荷', payload) : d.callback, action(d)];
  }
  if (!i) pair[0] = '未采集输入';
  return pair;
}

// These are measurements of the event itself. Wire, forwarding and service
// observations remain useful even in old logs without callback arguments.
function extensionPair(d, project) {
  const x = project && byKey(project, d.protocol);
  const fields = x ? api(x, d.programId ?? x[d.role]).fields : [];
  const brief = values => {
    const keys = Object.keys(values);
    const shown = keys.slice(0, 2).map(key => {
      const f = fields.find(field => field.key === key);
      const text = display(f, values[key]);
      return (f?.name || key) + ' ' + (text.length > 20 ? text.slice(0, 19) + '…' : text || '空');
    });
    if (keys.length > 2) shown.push('另 ' + (keys.length - 2) + ' 项');
    return shown.join(' · ');
  };
  const frame = raw => hexView(raw.slice(0, 16)) + (raw.length > 16 ? ' …' : '') + ' · ' + octets(raw);
  const action = d.programId === null ? (d.role === 'send' ? '发送已关闭' : '接收已关闭') :
    d.note || actionTitle[d.action] || d.action;
  if (!d.inputs || !d.outputs) return ['未采集', action];
  const inputFields = brief(d.inputs.values);
  const input = d.callback === 'on_timer' ? '定时器到期' :
    [inputFields, d.inputs.hex && frame(d.inputs.hex)].filter(Boolean).join(' · ') || '空载荷';
  if (d.action === 'drop') return [input, action];
  const output = [brief(d.outputs.values), d.outputs.hex && frame(d.outputs.hex)].filter(Boolean).join(' · ') || action;
  return [input, output];
}

export function eventPair(e, entry = 0, project) {
  const d = e.data;
  switch (e.kind) {
    case 'LAB_INPUT': {
      const b = d.body;
      return [b.targetIp ?? b.dst ?? (b.levels ? '给定电平' : b.kind), b.kind === 'arp' ? '请求解析' :
        (b.kind === 'bits' ? bytes(b.payload) * 8 + ' bit' : octets(b.payload ?? b.raw)) + ' · ' + e.portId];
    }
    case 'LAB_OUTPUT': return [d.medium + ' · ' + e.portId, e.nodeId + ' 收到 ' + octets(d.payload)];
    case 'HANDOFF': return d.service === 'neighbor' ? [d.targetIp, d.mac || '没有邻居'] :
      ['透明交接 · ' + octets(d.raw), ({ send: '交给', receive: '来自', drop: '丢弃' })[d.phase] +
        ' ' + (d.reason || (d.peer && endpoint(d.peer)) || d.service)];
    case 'TRIGGER': return ['条件满足 · #' + e.parentSeq, summary(e)];
    case 'PROTOCOL': return callPair(d);
    case 'PROTOCOL_OFF': return [`${d.protocol} · ${d.role}`, '角色关闭，未调用'];
    case 'TX': return [`${endpoint(d.from)} · ${size(d.frameBytes)}`, `发往 ${endpoint(d.to)}`];
    case 'RX': return [`来自 ${endpoint(d.from)}`, `${endpoint(d.to)} · ${size(d.frameBytes)}`];
    case 'WIRE_DROP': return [`${d.linkId} · ${size(d.frameBytes)}`, `丢帧 · ${d.reason}`];
    case 'LINK': return [d.linkId, d.up ? '链路恢复' : '链路断开'];
    case 'SWITCH': return [`${d.ingress} · ${d.srcMac}`, d.outputs.join('、') || '不转发'];
    case 'ARP': return [d.targetIp, [({ request: '请求', reply: '应答', lookup: '查表' })[d.op] ?? d.op,
      ({ sent: '已发出', learned: '已学习', hit: '命中', miss: '未命中' })[d.outcome] ?? d.outcome].join(' · ')];
    case 'SUBNET': return [`${d.ip} / ${d.mask}`, `下一跳 ${d.nextHop ?? '未记录'}`];
    case 'FORWARD': case 'SPLIT':
      return [`${d.ingress} · TTL ${d.headerIn.ttl} · ${size(d.headerIn.len)}`,
        `${d.egress} · TTL ${d.headersOut[0].ttl} · ${d.headersOut.length} ${e.kind === 'SPLIT' ? '片' : '个数据报'}`];
    case 'REASSEMBLED': return [`${d.ranges.length} 片 · ID ${d.ident}`, `载荷 ${size(d.payloadBytes)}`];
    case 'ROUTE': return [`${d.prefix} · ${d.before ? d.before.metric + ' 跳' : '无旧路由'}`,
      d.after ? `${d.after.portId} · ${d.after.metric} 跳` : '移除路由'];
    case 'RIP_TX': return [`${d.entries.length} 条路由`, `${d.neighborIp} · ${octets(d.payloadHex)}`];
    case 'RIP_RX': {
      const item = d.entries[entry] ?? d.entries[0];
      return item ? [`${item.prefix} · ${item.advertised} 跳`, `${item.action} · 候选 ${item.candidate} 跳`] :
        [d.neighborIp, '空通告'];
    }
    case 'ECHO': return [`ID ${d.identifier} · 序号 ${d.sequence}`, phaseNames[d.phase]];
    case 'ICMP': return [`类型 ${d.type} · 代码 ${d.code}`, d.phase];
    case 'EXTENSION': return extensionPair(d, project);
    case 'SEND': return [`${d.flowId} · ${service(d.traffic)}`, d.ipBytes === null ? '发往 ' + d.dst : `发往 ${d.dst} · IP ${size(d.ipBytes)}`];
    case 'DELIVER': return [d.ipBytes === null ? e.traceId : `${e.traceId} · IP ${size(d.ipBytes)}`, `交付 ${d.dst}`];
    case 'LOST': case 'DROP': return [e.traceId ?? e.nodeId, `${labels[e.kind]} · ${d.reason}`];
    case 'DNS': return [`${d.name} · ID ${d.txid}`, `${dnsNames[d.phase]} · ` +
      (['reply', 'returned'].includes(d.phase) ? d.address ?? '名称不存在' : octets(d.raw))];
    default: return [labels[e.kind], summary(e)];
  }
}
