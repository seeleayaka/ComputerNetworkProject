export const layers = [
  ['line', '物理层', '编码 · 传输', 'line-peer'],
  ['link', '数据链路层', '组帧 · 交换', 'ethernet-peer', 'ppp-peer'],
  ['network', '网络层', '选路 · 分片', 'ipv4-peer', 'ipv4-pieces'],
  ['transport', '传输层', '端口 · 校验', 'udp-peer'],
  ['app', '应用层', '查询 · 应答', 'dns-peer'],
];
const mapping = {
  line: 'line', ethernet: 'link', ppp: 'link', bridge: 'link', arp: 'network', ipv4: 'network',
  icmp: 'network', rip: 'network', udp: 'transport', dns: 'app',
};
export const layerTitle = protocol => layers.find(([key]) => key === mapping[protocol])?.[1];
const fixed = {
  LINK: ['line'], TX: ['line', 'link'], RX: ['line', 'link'], WIRE_DROP: ['line'],
  SWITCH: ['link'], ARP: ['network'], SUBNET: ['network'], FORWARD: ['network'], SPLIT: ['network'],
  REASSEMBLED: ['network'], ECHO: ['network'], ICMP: ['network'], RIP_RX: ['network'], RIP_TX: ['network'],
  ROUTE: ['network'], DNS: ['app'], SEND: ['app'], DELIVER: ['app'], LOST: ['app'],
};
function scopes(e, events) {
  if (e.kind === 'PROTOCOL' || e.kind === 'PROTOCOL_OFF') return [mapping[e.data.protocol]];
  if (e.kind === 'DROP') {
    const prev = events[e.parentSeq - 1];
    return prev && prev.seq < e.seq && prev.kind !== 'DROP' ? scopes(prev, events) : ['network'];
  }
  return fixed[e.kind] ?? [];
}

// Build a per-run index once. Apply the cursor to every read, including the
// opposite end of a cable. A scheduled arrival is not a receipt.
const cache = new WeakMap();
function index(run) {
  if (cache.has(run)) return cache.get(run);
  const groups = new Map(layers.map(([id]) => [id, []])), frames = new Map();
  const cables = new Map(run.project.links.map(link => [link.id, [link.a.nodeId, link.b.nodeId]]));
  for (const event of run.events) {
    const { kind, data, nodeId } = event;
    if (kind === 'TX' || kind === 'RX' || kind === 'WIRE_DROP') {
      const pair = frames.get(data.frameId) || {};
      pair[kind === 'TX' ? 'tx' : 'end'] = event;
      frames.set(data.frameId, pair);
    }
    for (const layer of scopes(event, run.events)) {
      const nodes = layer === 'line' && data.linkId ? cables.get(data.linkId) : [nodeId];
      groups.get(layer)?.push({ event, nodes: nodes || [nodeId] });
    }
  }
  const result = { groups, frames };
  cache.set(run, result);
  return result;
}

export function framePair(run, event) {
  const { tx, end } = index(run).frames.get(event.data.frameId) || {};
  const visible = e => e?.seq <= run.state.seq && e.data.linkId === event.data.linkId;
  return { tx: visible(tx) ? tx : null, end: visible(end) ? end : null };
}

export function meterSlice(run, { layer, nodeId, trace, selected, kind }) {
  const rows = [], traces = new Set(), types = new Set();
  let next = null, position = -1;
  for (const { event, nodes } of index(run).groups.get(layer)) {
    const visible = event.seq <= run.state.seq;
    if (visible && event.traceId) traces.add(event.traceId);
    if (nodeId && !nodes.includes(nodeId) || trace && trace !== event.traceId) continue;
    const type = event.kind === 'PROTOCOL' ? event.data.protocol : event.kind;
    if (visible) types.add(type);
    if (kind && type !== kind) continue;
    if (!visible) { next ??= event.seq; continue; }
    if (event.seq === selected) position = rows.length;
    rows.push(event);
  }
  if (position < 0) position = rows.length - 1;
  return { rows, event: rows[position], position, next, traces: [...traces], types: [...types] };
}

export function signalBits(hex, start = 0, count = 48) {
  if (typeof hex !== 'string' || hex.length % 2 || /[^0-9a-f]/i.test(hex)) return '';
  return [...hex.slice(Math.floor(start / 4), Math.ceil((start + count) / 4))]
    .map(n => parseInt(n, 16).toString(2).padStart(4, '0')).join('').slice(start % 4, start % 4 + count);
}
