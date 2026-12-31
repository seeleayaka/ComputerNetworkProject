import { carriers, layerOf } from './lab-model.js';

export const layers = [
  ['line', '物理层', '编码 · 传输', 'line-peer'],
  ['link', '数据链路层', '组帧 · 交换', 'ethernet-peer', 'ppp-peer'],
  ['network', '网络层', '选路 · 分片', 'ipv4-peer', 'ipv4-pieces'],
  ['transport', '传输层', '端口 · 校验', 'udp-peer'],
  ['app', '应用层', '查询 · 应答', 'dns-peer'],
];
export const layerKey = id => ({ physical: 'line', application: 'app' })[id] ?? id;
export const layerTitle = protocol => layers.find(([key]) => key === layerKey(layerOf(protocol)))?.[1];
const fixed = {
  LINK: ['line'], TX: ['line', 'link'], RX: ['line', 'link'], WIRE_DROP: ['line'],
  SWITCH: ['link'], ARP: ['network'], SUBNET: ['network'], FORWARD: ['network'], SPLIT: ['network'],
  REASSEMBLED: ['network'], ECHO: ['network'], ICMP: ['network'], RIP_RX: ['network'], RIP_TX: ['network'],
  ROUTE: ['network'], DNS: ['app'], SEND: ['app'], DELIVER: ['app'], LOST: ['app'],
};
export function scopes(e, events, lab) {
  if (e.kind === 'HANDOFF') return [({ neighbor: 'network', network: 'network', datagram: 'transport' })[e.data.service] || 'app'];
  if (e.kind === 'LAB_INPUT') return [({ bits: 'line', arp: 'network' })[e.data.body.kind] ?? 'link'];
  if (e.kind === 'LAB_OUTPUT') return [e.data.medium === 'bits' ? 'line' : 'link'];
  if (e.kind === 'EXTENSION') return [layerKey(e.data.layer)];
  if (e.kind === 'PROTOCOL' || e.kind === 'PROTOCOL_OFF') {
    const id = e.data.protocol;
    const owner = lab && !lab.enabled.includes(id) && lab.enabled.find(key => carriers[key]?.includes(id));
    return [layerKey(layerOf(owner || id))];
  }
  if (e.kind === 'DROP') {
    const prev = events[e.parentSeq - 1];
    return prev && prev.seq < e.seq && prev.kind !== 'DROP' ? scopes(prev, events, lab) : ['network'];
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
    for (const layer of scopes(event, run.events, run.project.lab)) {
      const nodes = layer === 'line' && data.linkId ? cables.get(data.linkId) : [nodeId];
      groups.get(layer)?.push({ event, nodes: nodes || [nodeId] });
    }
  }
  const result = { groups, frames, slices: new Map() };
  cache.set(run, result);
  return result;
}

export function framePair(run, event) {
  const { tx, end } = index(run).frames.get(event.data.frameId) || {};
  const visible = e => e?.seq <= run.state.seq && e.data.linkId === event.data.linkId;
  return { tx: visible(tx) ? tx : null, end: visible(end) ? end : null };
}

export function meterSlice(run, { layer, nodeId, trace, selected, kind }) {
  const book = index(run), seq = run.state.seq;
  const last = book.slices.get(layer);
  if (last && last.seq === seq && last.layer === layer && last.nodeId === nodeId &&
      last.trace === trace && last.kind === kind && last.selected === selected) return last.slice;
  const rows = [], traces = new Set(), types = new Set();
  let next = null, position = -1;
  for (const { event, nodes } of book.groups.get(layer)) {
    const visible = event.seq <= seq;
    if (visible && event.traceId) traces.add(event.traceId);
    if (nodeId && !nodes.includes(nodeId) || trace && trace !== event.traceId) continue;
    const type = event.kind === 'EXTENSION' ? 'ext:' + event.data.protocol :
      event.kind === 'PROTOCOL' ? event.data.protocol : event.kind;
    if (visible) types.add(type);
    if (kind && type !== kind) continue;
    if (!visible) { next = event.seq; break; }
    if (event.seq === selected) position = rows.length;
    rows.push(event);
  }
  if (position < 0) position = rows.length - 1;
  const slice = { rows, event: rows[position], position, next, traces: [...traces], types: [...types] };
  book.slices.set(layer, { seq, layer, nodeId, trace, kind, selected, slice });
  return slice;
}

export function allMeters(run, { nodeId, trace }) {
  const traces = new Set();
  const meters = layers.map(([layer, label]) => {
    const scope = meterSlice(run, { layer, nodeId, trace });
    for (const id of scope.traces) traces.add(id);
    return { layer, label, scope };
  });
  return { meters, traces: [...traces] };
}

// Every bin covers 100 ms on the same clock. Several events can share a
// timestamp, so check the sequence first, even in the most recent bin.
export function activity(run, { nodeId, trace }) {
  const book = index(run), { seq, tMs } = run.state;
  const tick = Math.floor(tMs / 100), previous = book.activity;
  if (previous && previous.seq === seq && previous.tick === tick &&
      previous.nodeId === nodeId && previous.trace === trace) return previous.meters;
  const meters = {};
  for (const [layer, group] of book.groups) {
    const bins = Array(20).fill(0);
    let count = 0, latest;
    for (const { event, nodes } of group) {
      if (event.seq > seq) break;
      if (nodeId && !nodes.includes(nodeId) || trace && event.traceId !== trace) continue;
      const i = bins.length - 1 - tick + Math.floor(event.tMs / 100);
      if (i >= 0) bins[i]++;
      latest = event;
      count++;
    }
    meters[layer] = { bins, count, latest };
  }
  book.activity = { seq, tick, nodeId, trace, meters };
  return meters;
}

export function signalBits(hex, start = 0, count = 48) {
  if (typeof hex !== 'string' || hex.length % 2 || /[^0-9a-f]/i.test(hex)) return '';
  return [...hex.slice(Math.floor(start / 4), Math.ceil((start + count) / 4))]
    .map(n => parseInt(n, 16).toString(2).padStart(4, '0')).join('').slice(start % 4, start % 4 + count);
}
