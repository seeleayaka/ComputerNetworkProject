import { controlSummary } from './runtime-model.js';
import { endpoints, names, trafficId } from './lab-model.js';

const inputs = { ethernet: '以太网帧', bits: '比特', arp: 'ARP 查询', ppp: 'PPP 帧', raw: '原始帧' };

// A relative offset is not an event time. Only absolute times belong on the ruler.
export function stepsOf(p) {
  const ends = endpoints(p);
  const item = (kind, index, data, title, detail) => ({
    key: kind + index, kind, index, title, detail,
    time: data.when ? null : data.startMs ?? data.tMs,
    offset: data.startMs ?? data.tMs, when: data.when, count: data.count ?? 1,
  });
  return [
    ...(p.lab?.inputs ?? []).map((t, i) => {
      const dest = t.body.dst && ends.find(e => e.mac?.toLowerCase() === t.body.dst.toLowerCase());
      const target = dest ? dest.nodeId + ' · ' + dest.portId : t.body.dst || t.body.targetIp;
      return item('native', i, t, t.id + ' · ' + inputs[t.body.kind],
        t.nodeId + ' · ' + t.portId + (target ? ' → ' + target : ''));
    }),
    ...p.flows.map((f, i) => item('flow', i, f, f.id + ' · ' + (names[trafficId(f.traffic)] ?? trafficId(f.traffic)),
      f.source + ' → ' + f.target)),
    ...(p.runtime?.controls || []).map((c, i) =>
      item('control', i, c, controlSummary(c), c.targetIp ?? c.protocol ?? c.linkId ?? c.portId ?? '')),
    ...p.actions.map((a, i) => {
      const link = p.links.find(l => l.id === a.linkId);
      return item('action', i, a, (a.up ? '恢复' : '断开') + ' · ' + a.linkId, link ?
        [link.a, link.b].map(e => e.nodeId + ' · ' + e.portId).join(' ↔ ') : '链路不存在');
    }),
  ].sort((a, b) => (a.time ?? Infinity) - (b.time ?? Infinity));
}

export function reschedule(p, step, time) {
  const list = step.kind === 'control' ? p.runtime.controls : step.kind === 'action' ? p.actions : step.kind === 'native' ? p.lab.inputs : p.flows;
  const entry = list[step.index];
  if (!entry || entry.when || !Number.isInteger(time)) return;
  if (step.kind === 'control') {
    if (time >= 0 && time <= p.lab.endMs) entry.tMs = time;
  } else if (step.kind === 'action') entry.tMs = time;
  else entry.startMs = time;
}
