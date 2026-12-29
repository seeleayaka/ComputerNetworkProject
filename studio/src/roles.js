import materials from '../build/materials.json' with { type: 'json' };

// Device capabilities are independent of cabling. The medium determines
// whether a configured role is actually invoked during this run.
const pair = ['send', 'receive'];
const arp = ['initiator', 'responder'];
export const capabilities = {
  host: { ethernet: pair, arp, ipv4: pair, icmp: ['receive'], udp: pair },
  switch: { ethernet: pair, bridge: ['forward'] },
  router: { ethernet: pair, ppp: pair, arp, ipv4: ['send', 'forward', 'receive'], icmp: pair, udp: pair, rip: pair },
};
for (const group of Object.values(capabilities)) {
  if (materials.catalog.protocols.line) group.line = pair;
}
if (materials.catalog.protocols.dns) capabilities.host.dns = arp;

export const slotRole = { bridge: 'forward', rip: 'receive' };
export const supportsRole = (node, protocol, role) =>
  capabilities[node?.type]?.[protocol]?.includes?.(role) === true;

export function sourceFor(project, node, protocol, role, inherited = false) {
  const local = node?.protocolRoles?.[protocol]?.[role];
  if (!inherited && local !== undefined) return { id: local, origin: '本机' };
  const global = project.protocols?.roles[protocol]?.[role];
  if (global !== undefined) return { id: global, origin: '全局' };
  if (slotRole[protocol] === role) return { id: node?.bindings?.[protocol], origin: '设备绑定' };
  return { id: undefined, origin: '内置' };
}

export function setRole(node, protocol, role, id) {
  if (!supportsRole(node, protocol, role)) throw new Error('设备不支持此角色');
  if (id === undefined) {
    const roles = node.protocolRoles;
    if (!roles?.[protocol]) return;
    delete roles[protocol][role];
    if (!Object.keys(roles[protocol]).length) delete roles[protocol];
    if (!Object.keys(roles).length) delete node.protocolRoles;
  } else {
    const roles = node.protocolRoles ??= {};
    (roles[protocol] ??= {})[role] = id;
  }
}

export function overrides(project) {
  const entries = [];
  for (const node of project.nodes) {
    const groups = Object.entries(node.protocolRoles ?? {}).filter(([, roles]) => Object.keys(roles).length);
    if (groups.length) entries.push([node.id, Object.fromEntries(groups)]);
  }
  return Object.fromEntries(entries);
}
