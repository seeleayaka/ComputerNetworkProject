// Only view preferences. A different IP, running program or cursor must not
// change the wiring identity or bring old observations into the next run.
export const slotsPerPage = 4;
export function layoutKey(project, practice) {
  const nodes = project.nodes.map(n => [n.id, n.type, n.ports.map(p => p.id).sort()]).sort();
  const wires = project.links.map(({ a, b }) => [a, b].map(e => e.nodeId + '/' + e.portId).sort()).sort();
  return 'netlab.instruments.v1.' + JSON.stringify([!!practice, nodes, wires]);
}

export function encodeLayout(meter) {
  return JSON.stringify(meter.devices.map(id => [id, meter.tables?.get(id) || '']));
}

export function decodeLayout(text, nodes) {
  let rows;
  try { rows = JSON.parse(text); } catch { return null; }
  const valid = new Set(nodes.map(n => n.id));
  if (!Array.isArray(rows) || !rows.length || rows.length > valid.size) return null;
  const tables = new Map();
  for (const item of rows) {
    if (!Array.isArray(item) || item.length !== 2 || !valid.delete(item[0]) ||
      !['', 'arp', 'fdb', 'routes', 'reassembly'].includes(item[1])) return null;
    tables.set(item[0], item[1]);
  }
  return { devices: [...tables.keys()], tables, page: 0, focusId: '', prefix: '' };
}

// Use only current state. A prefix that has not appeared yet must not be
// offered just because the replay contains a route to it in a later event.
export function routePrefixes(nodes, ids) {
  return [...new Set(ids.flatMap(id => nodes[id].routes.map(r => r.prefix)))].sort();
}
