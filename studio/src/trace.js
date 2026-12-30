import { frameFields } from './frames.js';
import { direction } from './traffic.js';
import { portAt, presets } from './project.js';

const headers = new WeakMap();
export function sentHeader(event) {
  if (event?.kind !== 'TX') return null;
  if (!headers.has(event)) headers.set(event, frameFields(event.data).header ?? null);
  return headers.get(event);
}

function isPayload(tx, send, project) {
  const h = sentHeader(tx);
  return !!direction(h, send, project);
}

// Whole-run comparison can inspect a completed trace at either cursor position.
export function switchInput(events, decision) {
  let parent = events[decision.parentSeq - 1];
  while (parent?.kind === 'PROTOCOL' && parent.nodeId === decision.nodeId && parent.traceId === decision.traceId) {
    if (!parent.parentSeq || parent.parentSeq >= parent.seq) return null;
    parent = events[parent.parentSeq - 1];
  }
  if (parent?.kind !== 'RX' || parent.nodeId !== decision.nodeId || parent.portId !== decision.data.ingress ||
      parent.traceId !== decision.traceId) return null;
  const tx = events[parent.parentSeq - 1];
  return tx?.kind === 'TX' && tx.data.frameId === parent.data.frameId ? tx : null;
}

// Derive the highlighted path from transmissions already visible at the cursor.
const visiblePackets = new WeakMap();
export function packetView(run) {
  if (!run?.state.packets.size) return null;
  if (visiblePackets.has(run.state)) return visiblePackets.get(run.state);
  const { packets } = run.state;
  const packet = packets.get(run.current?.traceId) ?? [...packets.values()].at(-1);
  const history = run.history(packet.traceId);
  const send = history.find(e => e.kind === 'SEND');
  const legs = new Map();
  const hops = [];
  let split = null, lastHeader = null;
  for (const e of history) {
    if (e.kind === 'TX' && isPayload(e, send.data, run.project)) {
      legs.set(e.data.linkId, e.data);
      lastHeader = sentHeader(e);
    } else if (e.kind === 'SPLIT' || e.kind === 'FORWARD') {
      lastHeader = e.data.headersOut[0];
      if (e.kind === 'SPLIT') split = e;
    }
    if (['SEND', 'ECHO', 'DNS', 'FORWARD', 'SPLIT', 'DROP', 'WIRE_DROP', 'ICMP', 'REASSEMBLED', 'DELIVER', 'LOST'].includes(e.kind)) {
      hops.push(e);
    }
  }
  const visible = { packet, history, send, legs, split, hops, lastHeader };
  visiblePackets.set(run.state, visible);
  return visible;
}

// Bookmarks are navigation targets, never a source of state, metrics or route predictions.
const bookmarks = new WeakMap();
export function chapters(run) {
  if (bookmarks.has(run)) return bookmarks.get(run);
  const items = [];
  const split = run.events.find(e => e.kind === 'SPLIT');
  for (const e of run.events) {
    if (e.kind === 'LINK') {
      const id = e.data.linkId;
      items.push({ seq: e.seq, time: e.tMs, link: id, label: e.data.up ? '恢复' : '断开', kind: 'link' });
    } else if (e === split) {
      items.push({ seq: e.seq, time: e.tMs, label: 'IPv4 分片', kind: 'split' });
    }
  }
  bookmarks.set(run, items);
  return items;
}

// Pick a recorded moment when all pieces share the same segment, if one exists.
export function splitMoment(run, split) {
  // Encoders may record one or more decisions between the split and each TX.
  const parents = new Set([split.seq]), frames = [];
  for (const e of run.traces.get(split.traceId)) {
    if (e.seq <= split.seq || e.nodeId !== split.nodeId || !parents.has(e.parentSeq)) continue;
    if (e.kind === 'PROTOCOL') parents.add(e.seq);
    if (e.kind === 'TX' && e.portId === split.data.egress) frames.push(e);
  }
  if (frames.length !== split.data.headersOut.length) return split.tMs;
  const start = frames.at(-1).tMs, end = Math.min(...frames.map(e => e.data.arrivalMs));
  if (end <= start) return split.tMs;
  return start + Math.floor((end - start) / 3);
}

export function lessonMoment(run, id) {
  const events = run.events;
  if (id === 'five-layers') {
    const query = events.find(e => e.kind === 'DNS' && e.data.phase === 'query');
    const encoded = query && events.find(e => e.seq > query.seq && e.traceId === query.traceId &&
      e.kind === 'PROTOCOL' && e.data.protocol === 'line' && e.data.role === 'send');
    if (encoded) run.seek(encoded.seq);
    return;
  }
  const failure = events.find(e => e.kind === 'LINK' && !e.data.up);
  const item = events.find(e => {
    if (e.seq <= (failure?.seq ?? 0)) return false;
    switch (id) {
      case 'campus': return e.kind === 'SPLIT';
      case 'campus-reject': return e.kind === 'DROP' && e.data.reason === 'no_route';
      case 'mtu1500': {
        if (e.kind !== 'FORWARD') return false;
        const original = portAt(presets.campus, { nodeId: e.nodeId, portId: e.data.egress });
        return original && e.data.mtu !== original.mtu;
      }
      case 'df': return e.kind === 'ICMP' && e.data.type === 3 && e.data.code === 4;
      case 'missing': return e.kind === 'WIRE_DROP' && e.data.reason === 'injected';
    }
  });
  if (!item) return;
  if (item.kind === 'SPLIT') run.seekTime(splitMoment(run, item));
  else run.seek(item.seq);
}
