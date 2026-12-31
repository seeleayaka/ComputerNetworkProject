import { Issue } from './contract.js';
import { equalJSON } from './report.js';

const socket = end => end.nodeId + '/' + end.portId;
export const controlKey = c => c.kind + '/' + c.nodeId + '/' + (c.protocol ?? c.portId);

// This is a replay index. Restoring the port must not repair a separately cut
// cable or bring the other endpoint back up. Neither action rewires the graph.
export function carrierActions(project, actions, due, events) {
  const cables = new Map(), attached = new Map(), stopped = new Set();
  for (const l of project.links) {
    const ports = [socket(l.a), socket(l.b)];
    cables.set(l.id, { enabled: l.up, ports });
    for (const end of ports) attached.set(end, l.id);
  }
  const operations = actions.map(a => ({ ...a, origin: a.parent, rank: 0 }));
  for (const e of events) {
    if (e.kind !== 'CONTROL') continue;
    const { index, command: c } = e.data, expected = due.get(index);
    if (!expected || e.nodeId !== c.nodeId || e.portId !== (c.portId ?? null) ||
      e.tMs !== expected.start || e.parentSeq !== expected.parent ||
      !equalJSON(c, expected.item) || e.data.patch?.length)
      throw new Issue('动态操作与计划的对象、参数、时刻或触发来源不符', '/payload/events/' + (e.seq - 1));
    due.delete(index);
    if (c.kind === 'port') operations.push({ ...c, tMs: e.tMs, origin: e.parentSeq, rank: 1, index, parent: e.seq });
  }
  if (due.size) throw new Issue('回放缺少已到期的动态操作', '/runtime/controls');
  return operations.sort((a, b) => a.tMs - b.tMs || (a.origin ?? 0) - (b.origin ?? 0) ||
    a.rank - b.rank || (a.index ?? 0) - (b.index ?? 0)).map(a => {
    const end = a.kind === 'port' ? socket(a) : null;
    const linkId = end ? attached.get(end) : a.linkId;
    const cable = cables.get(linkId);
    if (!cable) throw new Issue('动态操作没有对应的接线', '/runtime/controls');
    if (end) {
      if (a.up) stopped.delete(end);
      else stopped.add(end);
    } else cable.enabled = a.up;
    return { tMs: a.tMs, parent: a.parent, linkId, up: cable.enabled && cable.ports.every(p => !stopped.has(p)) };
  });
}

export function trackControl(active, event) {
  const command = event.data.command;
  if (command.kind === 'arpClear') return;
  const id = controlKey(command);
  if (command.enabled ?? command.up) active.delete(id);
  else active.set(id, event);
}

export function addressPair(initial, flow) {
  return ['source', 'target'].map(role => {
    const nodeId = flow[role], ports = initial.nodes[nodeId].ports;
    const portId = flow[role + 'PortId'] || Object.keys(ports)[0];
    if (!Object.hasOwn(ports, portId)) throw new Issue('输入引用的主机端口不存在', '/flows');
    return { nodeId, portId, ip: ports[portId].ip };
  });
}

export function controlSummary(c) {
  const id = [c.nodeId, c.portId].filter(Boolean).join(' · ');
  switch (c.kind) {
    case 'protocol': return id + ' · ' + (c.enabled ? '恢复 ' : '停用 ') + c.protocol.toUpperCase();
    case 'port': return id + (c.up ? ' · 恢复端口' : ' · 停用端口');
    case 'direction': return id + ' → ' + c.linkId + (c.up ? ' · 恢复发送' : ' · 单向中断');
    case 'arpClear': return id + ' · 清除 ARP 缓存' + (c.targetIp ? ' ' + c.targetIp : '');
    default: return c.kind;
  }
}
