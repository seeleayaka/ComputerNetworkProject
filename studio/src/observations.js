// Index only immutable event references. Every query is bounded by the replay cursor.
const indexes = new WeakMap();

function indexed(run, kind, nodeId) {
  if (!indexes.has(run)) {
    const groups = new Map();
    for (const e of run.events) {
      if (!['ROUTE', 'SWITCH', 'LINK'].includes(e.kind)) continue;
      const k = e.kind + '/' + (e.nodeId ?? '');
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(e);
    }
    indexes.set(run, groups);
  }
  const list = indexes.get(run).get(kind + '/' + (nodeId ?? '')) || [];
  return list.filter(e => e.seq <= run.state.seq);
}

export function routing(run, nodeId, prefix) {
  const initial = run.result.initial.nodes[nodeId].routes.find(r => r.prefix === prefix);
  const points = [{ seq: 0, tMs: 0, metric: initial?.metric ?? null, port: initial?.portId, via: initial?.via }];
  const interruptions = [];
  let outage = null;
  for (const e of indexed(run, 'ROUTE', nodeId)) {
    if (e.data.prefix !== prefix) continue;
    const { after } = e.data;
    const last = points.at(-1);
    const metric = after?.metric ?? null;
    if (metric === last.metric && after?.portId === last.port && after?.via === last.via) continue;
    points.push({ seq: e.seq, tMs: e.tMs, metric, port: after?.portId, via: after?.via });
    if ((metric === null || metric === 16) && last.metric !== null && last.metric < 16) {
      outage = { start: e, end: null };
      interruptions.push(outage);
    } else if (outage && metric !== null && metric < 16) {
      outage.end = e;
      outage = null;
    }
  }
  return { points, interruptions };
}

export function macChanges(run, event) {
  const { nodeId, seq } = event;
  if (seq > run.state.seq) return [];
  let before = run.result.initial.nodes[nodeId].fdb;
  const key = '/nodes/' + nodeId + '/fdb';
  const previous = indexed(run, 'SWITCH', nodeId);
  for (const e of previous) {
    if (e.seq >= seq) break;
    before = e.data.patch?.find(p => p.path === key)?.value ?? before;
  }
  const after = event.data.patch?.find(p => p.path === key)?.value;
  if (!after) return [];
  const old = new Map(before.map(r => [r.mac, r])), next = new Map(after.map(r => [r.mac, r]));
  return [...new Set([...old.keys(), ...next.keys()])].map(mac => ({ mac, from: old.get(mac), to: next.get(mac) }))
    .filter(({ from, to }) => from?.portId !== to?.portId || from?.learnedMs !== to?.learnedMs);
}

export function arpWait(run, end) {
  if (end.seq > run.state.seq || end.kind !== 'ARP') return null;
  const { nodeId, portId, data } = end;
  const timeout = data.op === 'lookup' && data.outcome === 'timeout';
  if (!timeout && !(data.op === 'reply' && data.outcome === 'learned')) return null;
  const rows = data.patch?.find(p => p.path === '/nodes/' + nodeId + '/arp')?.value || [];
  const matches = e => e.nodeId === nodeId && e.portId === portId && e.kind === 'ARP' &&
    e.data.op === 'request' && e.data.outcome === 'sent' &&
    (timeout ? e.data.targetIp === data.targetIp : rows.some(r => r.ip === e.data.targetIp && r.portId === portId));
  const list = timeout ? run.history(end.traceId).filter(e => e.seq < end.seq) : run.causes(end);
  const sent = list.findLast(matches);
  return sent ? { seq: sent.seq, target: sent.data.targetIp, ms: end.tMs - sent.tMs } : null;
}

export function icmpPath(run, event) {
  if (event.seq > run.state.seq || event.kind !== 'ICMP') return [];
  const chain = [event, ...run.causes(event)];
  const root = chain.find(e => e.kind === 'ICMP' && e.data.phase === 'generated');
  if (!root) return [event];
  return chain.slice(0, chain.indexOf(root) + 1).reverse().filter(e => ['ICMP', 'TX', 'RX', 'WIRE_DROP'].includes(e.kind));
}

export function transmission(run, event) {
  if (event.seq > run.state.seq) return null;
  const tx = event.kind === 'TX' ? event : run.events[event.parentSeq - 1];
  if (tx?.kind !== 'TX' || tx.data.frameId !== event.data.frameId) return null;
  const d = tx.data;
  const previous = indexed(run, 'LINK').findLast(e => e.data.linkId === d.linkId);
  const observed = run.history(event.traceId).find(e =>
    e.parentSeq === tx.seq && ['RX', 'WIRE_DROP'].includes(e.kind) && e.data.frameId === d.frameId);
  const status = observed?.kind === 'RX' ? '对端已收帧' : observed ? '线上丢失' :
    previous && previous.data.epoch > d.epoch ? '链路已切换，帧失效' : '在途';
  const rate = run.project.links.find(link => link.id === d.linkId)?.rateKbps;
  return { tx, status, observed, rate };
}
