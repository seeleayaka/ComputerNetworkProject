import { Issue } from './contract.js';
import { byId, portAt, same, ends, endpoint } from './project.js';
import { flowScope } from './scope.js';

function problem(p, end, field, message) {
  const i = p.nodes.findIndex(node => node.id === end.nodeId);
  const j = p.nodes[i]?.ports.findIndex(port => port.id === end.portId);
  const error = new Issue(endpoint(end) + ' ' + message, `/nodes/${i}/ports/${j}/${field}`, end.nodeId);
  error.portId = end.portId;
  return error;
}

export function requireAddress(p, end) {
  const port = portAt(p, end);
  if (!port?.ip || port.bits == null) throw problem(p, end, port?.ip ? 'bits' : 'ip', '请先配置 IPv4 地址与前缀');
  return port;
}

export function requireEndpoints(p, from, to) {
  const source = requireAddress(p, from), dest = requireAddress(p, to);
  const value = ip => ip.split('.').reduce((a, b) => (a << 8) + Number(b), 0);
  if (source.bits && !source.gateway && (value(source.ip) ^ value(dest.ip)) >>> (32 - source.bits)) {
    throw problem(p, from, 'gateway', '跨网段发送需要先设置默认网关');
  }
}

// Keep low-layer and transparent inputs usable on an incomplete topology.
// Only require configuration, never infer routes or reject a deliberately wrong address.
export function networkInputIssue(p) {
  if (!p.lab?.goal) return null;
  const host = nodeId => ({ nodeId, portId: byId(p.nodes, nodeId)?.ports[0]?.id });
  try {
    for (const input of p.lab.inputs) {
      if (input.body.kind === 'arp') requireAddress(p, input);
    }
    const routed = p.flows.filter(flow => flowScope(p, flow.traffic).network);
    for (const flow of routed) requireEndpoints(p, host(flow.source), host(flow.target));
    if (routed.length || p.lab.enabled.includes('rip') && p.lab.enabled.includes('ipv4')) {
      for (const node of p.nodes.filter(n => n.type === 'router')) {
        for (const port of node.ports) {
          const end = { nodeId: node.id, portId: port.id };
          if (p.links.some(link => ends(link).some(e => same(e, end)))) requireAddress(p, end);
        }
      }
    }
  } catch (error) {
    if (error instanceof Issue) return error;
    throw error;
  }
  return null;
}
