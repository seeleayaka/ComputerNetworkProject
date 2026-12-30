import { addNodes, addPort, byId, connect, Draft, presets, renameNode } from '../../studio/src/project.js';

// Construct a new network without importing a scenario or a recorded run.
export function routedPair() {
  const draft = new Draft();
  draft.edit(p => {
    const [left, right, router] = addNodes(p, { host: 2, router: 1 });
    renameNode(p, left, 'Desk');
    renameNode(p, right, 'Lab');
    renameNode(p, router, 'Edge');
    const edge = byId(p.nodes, 'Edge');
    Object.assign(edge, { x: 507, y: 226 });
    for (const [i, name] of ['Desk', 'Lab'].entries()) {
      const host = byId(p.nodes, name);
      const net = '172.20.' + (11 + i);
      Object.assign(host, { x: 145 + i * 719, y: 226 });
      Object.assign(host.ports[0], { ip: net + '.7', bits: 24, gateway: net + '.1' });
      Object.assign(edge.ports[i], { id: 'port' + i, ip: net + '.1', bits: 24 });
      connect(p, { nodeId: name, portId: host.ports[0].id }, { nodeId: edge.id, portId: edge.ports[i].id });
      p.links[i].delayMs = 17 + i;
      p.flows.push({ id: i ? 'reply' : 'request', source: name, target: i ? 'Desk' : 'Lab',
        startMs: 250 + 1000 * i, intervalMs: 430, count: 1, ipBytes: 128, ttl: 47 + i, df: false });
    }
    p.settings.coldArp = true;
  });
  return draft.data;
}

// A new source LAN is attached to the former transit router, not the old gateway.
export function extendedCampus() {
  const p = structuredClone(presets.campus);
  const [h1, h2, sw, r5] = addNodes(p, { host: 2, switch: 1, router: 1 });
  for (const [id, x, y] of [[h1, 60, 164], [h2, 60, 36], [sw, 164, 100], [r5, 272, 100]]) {
    Object.assign(byId(p.nodes, id), { x, y });
  }
  const uplink = addPort(byId(p.nodes, 'R2'), 'ppp');
  const end = (nodeId, portId) => ({ nodeId, portId });
  connect(p, end(h1, 'eth0'), end(sw, 'p1'));
  connect(p, end(h2, 'eth0'), end(sw, 'p2'));
  connect(p, end(sw, 'p3'), end(r5, 'lan1'));
  connect(p, end(r5, 'ppp1'), end('R2', uplink));
  p.flows[0].source = h2;
  return p;
}
