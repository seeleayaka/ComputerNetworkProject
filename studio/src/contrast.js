import { inScope } from './lab-model.js';
import { flowScope } from './scope.js';
import { byId, endpoint, ends, keyOf, linkAt, portAt, presets, same } from './project.js';
import flood from '../examples/flood.json' with { type: 'json' };
import { catalog, choose, globalId, program, roleEntries, roleTitle, samples, selectedId, slotRole } from './library.js';
import { dropCondition } from './report.js';
import { setRole, sourceFor } from './roles.js';

// Look for connected ports on either side of a device. This describes possible
// inputs only. Routing, forwarding and delivery are exclusively replay data.
function network(p) {
  const nodes = new Map(p.nodes.map(n => [n.id, n]));
  const edges = new Map(p.nodes.map(n => [n.id, []]));
  const scheduled = new Set(p.actions.filter(a => a.up).map(a => a.linkId));
  for (const link of p.links) {
    if (!link.up && !scheduled.has(link.id)) continue;
    const a = portAt(p, link.a), b = portAt(p, link.b);
    if (!a || !b || a.medium !== b.medium) continue;
    edges.get(link.a.nodeId).push({ port: a, peer: link.b });
    edges.get(link.b.nodeId).push({ port: b, peer: link.a });
  }
  const cache = new Map();
  function reach(host, exclude) {
    if (!cache.has(host)) cache.set(host, new Map());
    const known = cache.get(host);
    if (known.has(exclude)) return known.get(exclude);
    const seen = new Set([host]);
    for (const id of seen) {
      if (id !== host && nodes.get(id).type === 'host') continue;
      for (const { peer } of edges.get(id)) {
        const next = nodes.get(peer.nodeId);
        if (exclude === next || (exclude === 'lan' && next.type === 'router')) continue;
        seen.add(next.id);
      }
    }
    known.set(exclude, seen);
    return seen;
  }

  const traffic = [], switches = new Set(), gateways = new Set(), exits = new Map();
  let ppp = false, switched = false;
  for (const flow of p.flows) {
    const source = nodes.get(flow.source), target = nodes.get(flow.target);
    if (source?.type !== 'host' || target?.type !== 'host' || source === target ||
        !reach(source.id).has(target.id)) continue;
    const lan = reach(source.id, 'lan');
    const routed = !lan.has(target.id);
    const route = { flow, source, routed, narrow: false };
    traffic.push(route);
    for (const { port, peer } of edges.get(source.id)) {
      if (port.mtu < flow.ipBytes && reach(target.id, source).has(peer.nodeId)) {
        route.narrow = true;
        exits.set(port, { node: source, port, peer });
      }
    }
    for (const node of p.nodes) {
      if (node.type === 'host' || (!routed && !lan.has(node.id))) continue;
      const ports = edges.get(node.id);
      // The same neighbor cannot be both a required predecessor and an exit.
      // A fork may be several hops downstream of the source's first router.
      const incoming = ports.filter(e => reach(source.id, node).has(e.peer.nodeId) &&
        reach(target.id, nodes.get(e.peer.nodeId)).has(node.id));
      const outgoing = ports.filter(e => reach(target.id, node).has(e.peer.nodeId) &&
        reach(source.id, nodes.get(e.peer.nodeId)).has(node.id) && incoming.some(i => i !== e));
      if (!outgoing.length) continue;
      if (node.type === 'switch') {
        switched = true;
        if (ports.length > 2) switches.add(node);
        continue;
      }
      if (!routed) continue;
      if (incoming.some(i => outgoing.filter(e => e !== i).length > 1)) gateways.add(node);
      for (const { port, peer } of outgoing) {
        if (port.medium === 'ppp') ppp = true;
        if (port.mtu >= flow.ipBytes) continue;
        route.narrow = true;
        exits.set(port, { node, port, peer });
      }
    }
  }
  return { traffic, switches, gateways, exits, ppp, switched };
}

const change = (target, before, after, set, code = false) => ({ target, before, after, set, code });
const flowName = f => `${f.id} · ${f.source} → ${f.target}`;
export const version = v => `${v.name} · v${v.revision} · ${v.id}`;
const arpExample = samples.quiet.project.protocols;

// Only label bundled programs by their known behaviour when the source matches.
// User versions keep their actual names and IDs, regardless of naming convention.
const examples = {
  arp: program(arpExample, selectedId(arpExample, 'arp', 'responder')).source,
  bridge: flood.source,
  rip: presets.campus.programs.find(v => v.slot === 'rip' &&
    !presets.campus.nodes.some(n => n.bindings?.rip === v.id))?.source,
};

function alternatives(lib, protocol, role, active) {
  const required = catalog.protocols[protocol][role].filter(c => !c.optional);
  return (lib?.programs || []).filter(v => v.protocol === protocol && v.id !== active &&
    required.every(c => new RegExp(`^\\s*def\\s+${c.callback}\\s*\\(`, 'm').test(v.source)));
}

function roleChange(lib, protocol, role, next) {
  const id = selectedId(lib, protocol, role);
  const display = id === null ? '关闭应答' : id === undefined ? '标准处理' : version(program(lib, id));
  return change('全局 ' + roleTitle(protocol, role), display, next ? version(next) : '关闭应答',
    (q, undo) => choose(q, protocol, role, undo ? id : next?.id ?? null), true);
}

function strategyChanges(p, nodes, slot) {
  const role = slotRole[slot], id = globalId(p, slot);
  nodes = new Set([...nodes].filter(n => n.protocolRoles?.[slot]?.[role] === undefined));
  if (!nodes.size) return [];
  if (id !== undefined) {
    return alternatives(p.protocols, slot, role, id).map(next =>
      ({ next, edit: roleChange(p.protocols, slot, role, next) }));
  }
  const options = [];
  for (const node of nodes) {
    const bound = byId(p.programs, node.bindings?.[slot]);
    if (!bound) continue;
    for (const next of p.programs) {
      if (next.slot !== slot || next.id === bound.id) continue;
      const edit = change(node.id + ' · ' + roleTitle(slot, role), version(bound), version(next),
        (q, undo) => { byId(q.nodes, node.id).bindings[slot] = undo ? bound.id : next.id; }, true);
      options.push({ next, edit });
    }
  }
  return options;
}

function deviceChanges(p) {
  return p.nodes.flatMap(n => roleEntries(n.protocolRoles).filter(r => inScope(p, r.protocol)).flatMap(({ protocol, role, id }) => {
    const inherited = sourceFor(p, n, protocol, role, true);
    const name = value => value === null ? '已关闭' : value === undefined ?
      '继承 · ' + (inherited.id ?? inherited.origin) : version(program(p.protocols, value));
    const targets = alternatives(p.protocols, protocol, role, id).map(v => v.id);
    if (id !== null) targets.push(null);
    if (inherited.origin !== '设备绑定' || inherited.id) targets.push(undefined);
    return targets.map(value => change(n.id + ' · ' + roleTitle(protocol, role), name(id), name(value),
      (q, undo) => setRole(byId(q.nodes, n.id), protocol, role, undo ? id : value), true));
  }));
}

function actionsFor(p) {
  const { traffic, switches, gateways, exits, ppp, switched } = network(p);
  const groups = [], missing = [];
  const add = (key, icon, title, options) => {
    if (options.length) groups.push({ key, icon, title, options });
  };
  add('device-role', 'Layers3', '更改本机角色', deviceChanges(p));
  if (!traffic.length) return { groups, missing, connected: false };
  const reply = enabled => enabled ? '应答' : '静默';
  add('echo-reply', 'ArrowLeftRight', '切换 Echo 应答', traffic.filter(t => t.flow.traffic?.kind === 'echo')
    .map(({ flow }) => change(flowName(flow), reply(flow.traffic.reply), reply(!flow.traffic.reply),
      (q, undo) => { byId(q.flows, flow.id).traffic.reply = undo ? flow.traffic.reply : !flow.traffic.reply; })));
  const lib = p.protocols;
  add('dns-answer', 'Server', '切换 DNS 应答记录', traffic.filter(t => t.flow.traffic?.kind === 'dns').map(({ flow }) => {
    const ip = flow.traffic.answerIp, next = ip ? null : '192.0.2.7';
    return change(flowName(flow), ip ?? '名称不存在', next ?? '名称不存在', (q, undo) => {
      byId(q.flows, flow.id).traffic.answerIp = undo ? ip : next;
    });
  }));
  const routed = traffic.filter(t => t.routed);
  const opened = new Set();
  function strategies(key, icon, title, protocol, choices) {
    const first = choices.filter(c => c.next.source === examples[protocol]);
    const rest = choices.filter(c => c.next.source !== examples[protocol]);
    const label = { arp: '切换 ARP 应答', bridge: '切换交换策略', rip: '切换 RIP 接收' };
    add(key, icon, rest.length ? label[protocol] : title,
      [...first, ...rest].map(c => c.edit));
  }

  if (inScope(p, 'arp') && selectedId(lib, 'arp', 'initiator')) {
    const id = selectedId(lib, 'arp', 'responder');
    const choices = alternatives(lib, 'arp', 'responder', id);
    strategies('arp-quiet', 'Ban', '静默应答', 'arp', choices.map(next =>
      ({ next, edit: roleChange(lib, 'arp', 'responder', next) })));
    if (id !== null) add('arp-off', 'Unplug', '关闭 ARP 应答', [roleChange(lib, 'arp', 'responder', null)]);
    if (!routed.length && !switches.size && !choices.length) missing.push('ARP 应答版本');
    opened.add('arp.responder');
  } else if (inScope(p, 'arp') && !routed.length && !switches.size) missing.push('ARP 示例库');

  for (const [nodes, slot, key, icon, label, requirement] of [
    [switches, 'bridge', 'bridge-flood', 'Network', '始终泛洪', '泛洪程序'],
    [gateways, 'rip', 'rip-reject', 'Ban', '拒收备用通告', 'RIP 备选程序'],
  ]) {
    if (!nodes.size || !inScope(p, slot)) continue;
    const choices = strategyChanges(p, nodes, slot);
    strategies(key, icon, label, slot, choices);
    if (!choices.length && (slot === 'bridge' || globalId(p, slot) === undefined)) missing.push(requirement);
    opened.add(slot + '.' + slotRole[slot]);
  }

  add('mtu-1500', 'Ruler', 'MTU 改为 1500', [...exits.values()]
    .map(({ node, port, peer }) => change(`${node.id} · ${port.id} → ${endpoint(peer)}`, port.mtu + ' B', '1500 B',
      (q, undo) => { byId(byId(q.nodes, node.id).ports, port.id).mtu = undo ? port.mtu : 1500; })));
  add('df', 'Lock', '启用 DF 标志', traffic.filter(t => t.narrow && !t.flow.df).map(({ flow }) =>
    change(flowName(flow), '允许分片', '禁止分片', (q, undo) => { byId(q.flows, flow.id).df = !undo; })));
  add('ttl-one', 'Clock3', 'TTL 改为 1', routed.filter(t => t.flow.ttl !== 1).map(({ flow }) =>
    change(flowName(flow), String(flow.ttl), '1', (q, undo) => { byId(q.flows, flow.id).ttl = undo ? flow.ttl : 1; })));
  const sources = [...new Set(routed.map(t => t.source))];

  const roles = roleEntries(lib?.roles).filter(({ protocol, role }) =>
    inScope(p, protocol) && !opened.has(protocol + '.' + role) && (protocol !== 'ppp' || ppp) &&
    (protocol !== 'rip' || ppp) && (protocol !== 'bridge' || switched) &&
    (protocol !== 'ipv4' || role !== 'forward' || routed.length));
  add('role-version', 'Code2', '切换角色版本', roles.flatMap(({ protocol, role, id }) =>
    alternatives(lib, protocol, role, id).map(next => roleChange(lib, protocol, role, next))));
  if (roles.length && !groups.some(g => g.key === 'role-version') && routed.length && !missing.length) {
    missing.push('角色备选版本');
  }
  return { groups, missing, sources, connected: true };
}

// Cache the topology scan per input revision. Visible split events still
// follow the cursor, including a backwards step within the same millisecond.
const drafts = new WeakMap();
const splits = new WeakMap();

function fragmentChoices(run) {
  if (!splits.has(run)) splits.set(run, run.events.filter(e => e.kind === 'SPLIT' && e.data.headersOut.length > 1)
    .map(event => ({ event })));
  const choices = [];
  for (const entry of splits.get(run)) {
    if (entry.event.seq > run.state.seq) break;
    if (!entry.option) {
      const spec = dropCondition(run, entry.event, 1);
      const link = linkAt(run.project, spec);
      const peer = link && ends(link).find(e => !same(e, spec));
      const direction = endpoint(spec) + (peer ? ' → ' + endpoint(peer) : '');
      const target = `${spec.flowId} · 原报 #${spec.ordinal} · ${direction}`;
      entry.option = change(target, '不丢片', '丢弃第 2 片', (q, undo) => {
        if (undo) delete q.settings.dropOnce;
        else q.settings.dropOnce = { ...spec };
      });
    }
    choices.push(entry.option);
  }
  return choices;
}

export function contrasts(p, run = null, key = keyOf(p), plan = null) {
  if (drafts.get(p)?.key !== key) drafts.set(p, { key, ...actionsFor(p) });
  const result = drafts.get(p);
  if (!result.connected) return result;
  if (p.lab && !p.flows.some(f => flowScope(p, f.traffic).network)) {
    return { ...result, missing: [], groups: result.groups.filter(g =>
      ['device-role', 'echo-reply', 'dns-answer', 'role-version'].includes(g.key)) };
  }
  const groups = [...result.groups];
  const current = run?.key === key && !run.unverified ? run : null;
  const nodes = current?.result.initial.nodes ?? plan?.nodes;
  const prefixes = result.sources.flatMap(n => {
    const port = n.ports[0];
    if ((port.bits ?? nodes?.[n.id]?.ports[port.id]?.bits) !== 24) return [];
    return [change(n.id + ' · ' + port.id, port.bits === null ? '自动 /24' : '/24', '/16',
      (q, undo) => { byId(q.nodes, n.id).ports[0].bits = undo ? port.bits : 16; })];
  });
  if (prefixes.length) groups.push({ key: 'prefix-16', icon: 'Waypoints', title: '源主机前缀 /16', options: prefixes });
  if (current && !p.settings.dropOnce) {
    const options = fragmentChoices(current);
    if (options.length) groups.push({ key: 'drop-second', icon: 'BetweenHorizontalEnd', title: '丢弃第 2 片', options });
  }
  return { ...result, groups };
}
