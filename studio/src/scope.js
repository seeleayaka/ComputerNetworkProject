// One projection of the release and the lab selection. Hiding an inactive
// service must never erase a version assigned by another scene.
import { capabilities } from './roles.js';
import { hasPlan, entries, isExtension, inScope, participates, names, trafficId, layerOf } from './lab-model.js';

export function deviceScope(p, node) {
  const groups = capabilities[node.type];
  const keys = Object.keys(groups).filter(id => participates(p.lab, id) &&
    (!p.lab || id !== 'udp' || inScope(p, 'udp') || node.type === 'router'));
  const custom = (p.extensions || []).filter(x =>
    node.type === (x.lower === 'bridge' ? 'switch' : 'host') && inScope(p, x.id));
  const ids = [...keys, ...custom.map(x => x.id)];
  return { groups, keys, custom, ids };
}

export function portScope(p, node, port) {
  const ip = node.type !== 'switch' && (inScope(p, 'ipv4') || inScope(p, 'arp'));
  return {
    mtu: !p.lab || (node.type !== 'switch' && inScope(p, 'ipv4')),
    ip, gateway: node.type === 'host' && inScope(p, 'ipv4'),
    mac: node.type !== 'switch' && port.medium === 'ethernet' && inScope(p, 'ethernet'),
  };
}

// Follow the selected service path only up to its first transparent boundary.
// The project may include independent inputs below this particular task.
export function servicePath(p, id) {
  const path = [];
  while (id && !path.includes(id) && inScope(p, id)) {
    path.push(id);
    const next = entries[id]?.lower ?? p.extensions?.find(x => x.id === id)?.lower;
    id = layerOf(next) ? next : null;
  }
  return path;
}

export function flowScope(p, t) {
  const id = trafficId(t), path = servicePath(p, id);
  const network = !p.lab || path.includes('ipv4');
  return { id, path, network, tcp: path.includes('tcp'), udp: path.includes('udp'),
    description: [...path.map(key => names[key] ?? key), ...(!network && p.lab ? ['透明交接'] : [])].join(' → ') };
}

export function activeFlows(p) {
  if (!hasPlan(p) || p.lab.goal && entries[p.lab.goal]?.input !== 'flow') return [];
  return p.lab.enabled.filter(id => layerOf(id) === p.lab.layer && entries[id]?.input === 'flow' &&
    (!isExtension(id) || p.extensions?.some(x => x.id === id)));
}

export function inputKinds(p) {
  if (!hasPlan(p)) return { kinds: [], primary: undefined };
  const kinds = [...new Set(p.lab.enabled.filter(id => layerOf(id) === p.lab.layer)
    .map(id => entries[id]?.input).filter(kind => kind && kind !== 'flow' && kind !== 'timer'))];
  if (kinds.includes('ethernet') || kinds.includes('ppp')) kinds.push('raw');
  const primary = entries[p.lab.goal]?.input ?? kinds[0];
  if (primary === 'timer') return { kinds: [], primary };
  return { kinds, primary };
}

export function clearVisibleRoles(node, ids) {
  for (const key of ['protocolRoles', 'extensionRoles']) {
    if (!node[key]) continue;
    for (const id of ids) delete node[key][id];
    if (!Object.keys(node[key]).length) delete node[key];
  }
}
