import { labels } from './report.js';

const bytes = raw => typeof raw === 'string' ? raw.length / 2 : undefined;
const physical = { LINK: 0, TX: 1, RX: 2, WIRE_DROP: 3, DROP: 3 };
const business = { SEND: 0, DELIVER: 1, LOST: 4 };
const dns = { query: 0, received: 1, reply: 2, returned: 3, ignored: 4, client_ignored: 4, lost: 4 };
const call = { on_query: 0, on_request: 2, on_response: 3 };

export function fragmentRanges(event) {
  const d = event.data;
  if (event.kind === 'REASSEMBLED') return d.ranges;
  if (event.kind !== 'SPLIT') return null;
  return d.headersOut.map(h => [h.offset * 8, h.offset * 8 + h.len - 20]);
}

function lanes(layer) {
  if (layer === 'app') return {
    title: '业务与 DNS 过程', names: ['发起', '交付', '应答', '返回', '异常'],
    read(e, d) {
      if (e.kind === 'DNS') return dns[d.phase];
      if (e.kind === 'PROTOCOL') return ['drop', 'ignore'].includes(d.action) ? 4 : call[d.callback];
      return business[e.kind] ?? 4;
    },
  };
  if (layer === 'line') return {
    title: '链路活动', names: ['通断', '发出', '到达', '丢弃'],
    read: (e, d) => e.kind === 'PROTOCOL' ? (d.role === 'send' ? 1 : 2) : physical[e.kind] ?? 3,
  };
  return {
    title: '处理过程', names: ['发送', '接收', '转发', '其他'],
    read: (e, d) => e.kind === 'PROTOCOL_OFF' ? 3 :
      ({ send: 0, receive: 1, forward: 2, initiator: 0, responder: 1 })[d.role] ??
      ({ TX: 0, RX: 1, SWITCH: 2, FORWARD: 2, SPLIT: 2 })[e.kind] ?? 3,
  };
}

function instrument(layer, e) {
  if (e.kind === 'PROTOCOL_OFF' || e.kind === 'DROP') return lanes(layer);
  if (layer === 'link' && e.kind === 'SWITCH') return {
    title: '交换机转发', unit: '个端口', keys: ['可选', '转发'],
    read: (e, d) => e.kind === 'SWITCH' && [d.inputs?.ports?.length, d.outputs.length],
  };
  if (layer === 'link') return {
    title: '链路帧长', unit: 'B', keys: ['帧长', '载荷'],
    read: (e, d) => e.kind === 'PROTOCOL' ?
      [bytes(d.inputs?.raw ?? d.outputs?.raw), bytes(d.inputs?.payload ?? d.outputs?.payload)] : [d.frameBytes],
  };
  if (layer === 'transport') return {
    title: 'UDP 长度', unit: 'B', keys: ['UDP 段', '载荷'],
    read: (e, d) => e.kind === 'PROTOCOL' &&
      [bytes(d.inputs?.raw ?? d.outputs?.raw), bytes(d.inputs?.payload ?? d.outputs?.payload)],
  };
  if (layer === 'network') {
    if (e.kind === 'ARP' || e.data.protocol === 'arp') return {
      title: 'ARP 地址解析', names: ['查表', '请求', '应答', '学习', '其他'],
      read(e, d) {
        if (e.kind === 'ARP') return d.outcome === 'learned' ? 3 :
          ({ lookup: 0, request: 1, reply: 2 })[d.op] ?? 4;
        if (d.protocol === 'arp') return ({ request: 1, reply: 2, accept: 2 })[d.action] ?? 4;
      },
    };
    if (e.kind === 'SUBNET' || e.kind === 'ICMP' || e.kind === 'ECHO' || e.data.protocol === 'icmp') return {
      title: '寻址与控制消息', names: ['寻址', '发出', '收到', '其他'],
      read(e, d) {
        if (e.kind === 'SUBNET') return 0;
        if (e.kind === 'ECHO' || e.kind === 'ICMP') return (
          { generated: 1, request: 1, reply: 1, received: 2, returned: 2 })[d.phase] ?? 3;
        if (d.protocol === 'icmp') return d.role === 'receive' ? 2 : 1;
      },
    };
    if (['ROUTE', 'RIP_RX'].includes(e.kind)) return {
      title: '路由度量', unit: '跳', keys: ['变更前 / 通告', '变更后 / 候选'],
      read(e, d, entry) {
        if (e.kind === 'ROUTE') return [d.before?.metric, d.after?.metric];
        const item = e.kind === 'RIP_RX' && d.entries[entry];
        return item && [item.advertised, item.candidate];
      },
    };
    if (e.kind === 'RIP_TX' || e.data.protocol === 'rip') return {
      title: 'RIP 通告', unit: '条', keys: ['输入路由', '通告条目'],
      read: (e, d) => [d.inputs?.routes?.length, d.outputs?.entries?.length ?? (e.kind === 'RIP_TX' ? d.entries.length : undefined)],
    };
    return {
      title: 'IPv4 生存时间', unit: 'TTL', keys: ['输入', '出口首部'],
      read: (e, d) => [d.headerIn?.ttl ?? d.inputs?.header?.ttl, d.headersOut?.[0]?.ttl],
    };
  }
  return lanes(layer);
}

// Column spacing denotes event order, not elapsed time. Missing observations
// are omitted, while an actual zero is kept as a zero-sized measurement.
function collect({ rows, position }, spec, entry) {
  const points = [];
  for (let i = position; i >= 0 && points.length < 16; --i) {
    const e = rows[i], values = spec.read(e, e.data, entry);
    if (spec.names ? !Number.isInteger(values) : !values || !values.some(Number.isFinite)) continue;
    points.push({ seq: e.seq, tMs: e.tMs, node: e.nodeId, label: labels[e.kind], values });
  }
  return points.reverse();
}

export function meterSeries(layer, scope, entry = 0) {
  const spec = instrument(layer, scope.event);
  const points = collect(scope, spec, entry);
  if (points.length) return { ...spec, points };
  const fallback = lanes(layer);
  return { ...fallback, points: collect(scope, fallback, entry) };
}
