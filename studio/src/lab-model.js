// A scene stores a schedule and role choices. Topology and program sources
// remain in the project; activating a scene never replaces a source file.
import release from '../../contracts/v1/lab-catalog.json' with { type: 'json' };
import templates from '../build/extensions.json' with { type: 'json' };
import { Issue } from './contract.js';

const { layers: catalog, requires: required, carriers } = release;
export { required, carriers };
export const layerNames = { physical: '物理层', link: '数据链路层', network: '网络层',
  transport: '传输层', application: '应用层' };
export const entries = release.entries;
export const isExtension = id => release.extensions.includes(id);
const labels = key => Object.fromEntries(Object.entries(entries).map(([id, entry]) => [id, entry[key]]));
export const names = labels('name'), purposes = labels('purpose');
export const layerOf = id => catalog[id];
export const trafficId = t => t?.kind === 'extension' ? t.protocol : t?.kind === 'echo' ? 'icmp' : t?.kind ?? 'udp';
export const hasPlan = p => !!(p.lab?.goal || (p.runtime && p.lab?.layer));
export const inScope = (p, id) => !p.lab || p.lab.enabled.includes(id);
export const lowerOnly = p => ['physical', 'link'].includes(p.lab?.layer);
export const protocolsAt = layer => Object.keys(catalog).filter(id => catalog[id] === layer);
export const participates = (lab, id) => !lab || lab.enabled.includes(id) ||
  lab.enabled.some(k => carriers[k]?.includes(id));

function cabledSwitch(p, sender = () => true) {
  const types = new Map(p.nodes.map(n => [n.id, n.type]));
  for (const { a, b } of p.links) for (const [end, peer] of [[a, b], [b, a]]) {
    if (types.get(peer.nodeId) === 'switch' && types.get(end.nodeId) !== 'switch' && sender(end)) return peer.nodeId;
  }
}

export function dependencies(p, ids) {
  const all = expand(ids);
  if (all.includes('ethernet') && cabledSwitch(p)) return expand([...all, 'bridge']);
  return all;
}

export function expand(ids) {
  const selected = new Set(ids);
  for (const id of selected) for (const dep of required[id] || []) selected.add(dep);
  return Object.keys(catalog).filter(id => selected.has(id));
}

function hasSerialLink(p) {
  return p.links.some(link => [link.a, link.b].every(e =>
    p.nodes.find(n => n.id === e.nodeId)?.ports.some(port => port.id === e.portId && port.medium === 'ppp')));
}

export function choices(p, goal) {
  const ids = [goal], layer = layerOf(goal);
  if (layer === 'application') ids.push(templates[goal]?.lower ?? entries[goal].lower);
  if (['transport', 'application'].includes(layer)) ids.push('ipv4');
  if (['network', 'transport', 'application'].includes(layer) && goal !== 'rip') {
    ids.push('ethernet', 'arp');
    if (goal !== 'arp' && hasSerialLink(p)) ids.push('rip');
  }
  return dependencies(p, ids);
}

// Suggest the highest service already in the file without changing the draft.
// A suggestion is never permission to display input editors or to add traffic.
export function priorPlan(p) {
  if (p.lab) {
    const goal = p.lab.goal || p.lab.enabled.find(id => layerOf(id) === p.lab.layer);
    return goal ? { ...p.lab, goal } : null;
  }
  const levels = Object.keys(layerNames);
  const ids = [...new Set(p.flows.map(f => trafficId(f.traffic)))].filter(id => layerOf(id));
  const timers = !ids.length && hasSerialLink(p);
  const goal = ids.sort((a, b) => levels.indexOf(layerOf(b)) - levels.indexOf(layerOf(a)))[0]
    ?? (timers ? 'rip' : p.actions.length ? 'line' : null);
  if (!goal) return null;
  const enabled = ids.length ? dependencies(p, [...ids.flatMap(id => choices(p, id)), 'icmp', 'line',
    ...(p.nodes.some(n => n.vlan) ? ['vlan'] : [])]) : dependencies(p, [goal]);
  const last = Math.max(0, ...p.actions.map(a => a.tMs),
    ...p.flows.map(f => f.startMs + (f.count - 1) * f.intervalMs));
  const endMs = Math.min(90000, Math.max(timers ? 10000 : 3000, last + Math.max(2500, (p.settings.periodMs || 2000) + 500)));
  return { goal, layer: layerOf(goal), enabled, endMs, inputs: [] };
}

export function snapshot(p, name) {
  const devices = p.nodes.map(({ id, bindings, protocolRoles, extensionRoles, vlan }) =>
    [id, { bindings, ...(protocolRoles && { protocolRoles }), ...(extensionRoles && { extensionRoles }),
      ...(vlan && { vlan }) }]);
  return structuredClone({ name, settings: p.settings, lab: p.lab ?? null, flows: p.flows, actions: p.actions,
    ...(p.objective && { objective: p.objective }),
    devices: Object.fromEntries(devices), roles: p.protocols?.roles || {},
    versions: Object.fromEntries((p.extensions || []).map(x => [x.id, { send: x.send, receive: x.receive }])) });
}

export function saveScene(p, name) {
  const label = name?.trim();
  if (!label || label.length > 64) throw new Issue('编排名称需为 1 至 64 个字');
  if ((p.scenes || []).some(s => s.name === label)) throw new Issue('请使用不同的编排名称');
  if ((p.scenes?.length || 0) >= 24) throw new Issue('最多保留 24 份编排。可先保存网络快照，再删除不用的编排');
  (p.scenes ??= []).push(snapshot(p, label));
}

export function recall(p, index) {
  const s = structuredClone(p.scenes[index]);
  p.settings = s.settings;
  p.flows = s.flows;
  p.actions = s.actions;
  if (s.objective) p.objective = s.objective;
  else delete p.objective;
  if (s.lab) p.lab = s.lab;
  else delete p.lab;
  if (p.protocols) p.protocols.roles = s.roles ?? {};
  for (const x of p.extensions || []) Object.assign(x, s.versions?.[x.id] || {});
  for (const n of p.nodes) {
    if (!Object.hasOwn(s.devices, n.id)) continue;
    for (const key of ['bindings', 'protocolRoles', 'extensionRoles', 'vlan']) {
      if (s.devices[n.id][key] == null) delete n[key];
      else n[key] = s.devices[n.id][key];
    }
  }
}

export function installReference(p, id) {
  const item = templates[id];
  if (!item || (p.extensions || []).some(x => x.id === id)) return;
  if (templates[item.lower]) installReference(p, item.lower);
  const next = structuredClone(item);
  const taken = new Set([...(p.programs || []), ...(p.protocols?.programs || []),
    ...(p.extensions || []).flatMap(x => x.programs)].map(v => v.id));
  for (const version of next.programs) {
    const original = version.id;
    let serial = 1;
    while (taken.has(version.id)) version.id = id + '-ref' + serial++;
    for (const role of ['send', 'receive']) if (next[role] === original) next[role] = version.id;
    taken.add(version.id);
  }
  (p.extensions ??= []).push(next);
}

// A change to optional services preserves all compatible inputs. The view
// snapshots the entire scene first when the edit would remove any setting.
export function adjustedPlan(p, enabled) {
  const selected = new Set(enabled);
  const flows = p.flows.filter(f => selected.has(trafficId(f.traffic)));
  const valid = item => item.when?.event !== 'reply' || flows.some(f => f.id === item.when.flowId);
  while (flows.some(f => !valid(f))) flows.splice(flows.findIndex(f => !valid(f)), 1);
  const inputs = (p.lab?.inputs ?? []).filter(t => {
    const kind = t.body.kind === 'bits' ? 'line' : t.body.kind === 'raw'
      ? p.nodes.find(n => n.id === t.nodeId)?.ports.find(port => port.id === t.portId)?.medium : t.body.kind;
    return valid(t) && selected.has(kind);
  });
  const actions = p.actions.filter(valid);
  const drop = p.settings.dropOnce;
  const clearDrop = !!drop && (!selected.has('ipv4') || !flows.some(f => f.id === drop.flowId));
  const clearTcp = !selected.has('tcp') && flows.some(f => f.traffic?.fault);
  const changed = clearDrop || clearTcp || flows.length !== p.flows.length ||
    inputs.length !== (p.lab?.inputs?.length ?? 0) || actions.length !== p.actions.length;
  return { inputs, flows, actions, clearDrop, clearTcp, changed };
}

export function setGoal(p, goal, enabled, endMs) {
  const layer = layerOf(goal);
  if (!layer) throw new Issue('请选择本次要测试的协议');
  const active = dependencies(p, [goal, ...enabled]);
  const retaining = p.lab?.goal ? p.lab.goal === goal :
    p.lab ? p.lab.layer === layer : p.flows.some(f => trafficId(f.traffic) === goal) || !p.flows.length;
  if (!retaining) {
    delete p.objective;
    p.lab = { layer, goal, inputs: [] };
    p.actions = [];
    p.flows = [];
    delete p.settings.dropOnce;
  } else {
    const plan = adjustedPlan(p, active);
    p.lab ??= {};
    p.lab.inputs = plan.inputs;
    p.flows = plan.flows;
    p.actions = plan.actions;
    if (plan.clearDrop) delete p.settings.dropOnce;
    if (plan.clearTcp) for (const f of p.flows) if (f.traffic) delete f.traffic.fault;
  }
  Object.assign(p.lab, { layer, goal, enabled: active, endMs });
  if (!inScope(p, 'arp')) p.settings.coldArp = true;
  if (lowerOnly(p)) Object.assign(p.settings, { coldArp: true, warmupMs: 0 });
  for (const id of p.lab.enabled) installReference(p, id);
}

// Matches the runner's deterministic unicast allocation. Never write an
// automatic IP address or require L3 configuration for a native frame.
export function endpoints(p) {
  const result = [], used = new Set(p.nodes.flatMap(n => n.ports.map(port => port.mac?.toLowerCase())));
  const ordered = rows => [...rows].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  let serial = 0;
  for (const node of ordered(p.nodes)) for (const port of ordered(node.ports)) {
    let mac = port.mac;
    if (!mac && node.type !== 'switch' && port.medium === 'ethernet') {
      do { mac = '02:' + (++serial).toString(16).padStart(10, '0').match(/../g).join(':'); } while (used.has(mac));
    }
    result.push({ nodeId: node.id, portId: port.id, medium: port.medium, mac, type: node.type, ip: port.ip });
  }
  return result;
}

export const sources = (p, kind) => endpoints(p).filter(end => kind === 'bits' ||
  (end.type !== 'switch' && (kind === 'raw' ? inScope(p, end.medium) :
    end.medium === (kind === 'ppp' ? 'ppp' : 'ethernet'))));
export const broadcast = 'ff:ff:ff:ff:ff:ff';

export function addNative(p, kind, src, dst) {
  const ends = sources(p, kind);
  const wired = e => p.links.some(l => [l.a, l.b].some(t => t.nodeId === e.nodeId && t.portId === e.portId));
  const from = src || ends.find(wired) || ends[0];
  if (!from) throw new Issue(kind === 'ppp' ? '请先添加带 PPP 端口的路由器' : '请先添加可用的发送端口');
  const to = dst || ends.find(e => e.nodeId !== from.nodeId && wired(e)) || ends.find(e => e.nodeId !== from.nodeId);
  const ids = new Set([...p.lab.inputs, ...p.flows].map(t => t.id));
  let i = 1;
  while (ids.has('I' + i)) i++;
  const bodies = {
    bits: { kind, payload: 'a5' },
    ethernet: { kind, dst: to?.mac ?? broadcast, etherType: 0x88b5, payload: '00'.repeat(46) },
    ppp: { kind, payload: '017e7d02' },
    raw: { kind, raw: '00' },
    arp: { kind, targetIp: to?.ip || '192.168.1.2' },
  };
  const task = { id: 'I' + i, nodeId: from.nodeId, portId: from.portId, body: bodies[kind],
    startMs: Math.min(p.lab.endMs, 100 * (p.lab.inputs.length + 1)), intervalMs: 100, count: 1 };
  p.lab.inputs.push(task);
  return task;
}

export function labProblems(p, issue) {
  for (const [layer, m] of Object.entries(p.instruments ?? {})) {
    const special = ['wave', 'bits', 'ranges', 'sequence', 'state'].includes(m.kind);
    if (!Object.hasOwn(release.meters, m.kind) || special !== (m.signal === 'event') ||
        m.kind === 'wave' && layer !== 'physical' || m.kind === 'ranges' && layer !== 'network' ||
        m.overlay && (m.signal === m.overlay || m.overlay === 'event')) {
      issue('仪表与选定层次或测量项不符', '/instruments/' + layer);
    }
  }
  const lab = p.lab, condition = (item, path) => {
    const rule = item.when;
    if (!rule) return;
    if (!lab) return issue('条件触发需要先设置实验目标', path);
    if (rule.event === 'reply') {
      if (!p.flows.some(f => f.id === rule.flowId && f.id !== item.id) ||
          Object.keys(rule).some(k => !['event', 'nth', 'flowId'].includes(k))) issue('请选择另一条业务作为响应来源', path);
    } else if (rule.flowId) issue('来源业务仅适用于收到响应', path);
    if (rule.nodeId && !p.nodes.some(n => n.id === rule.nodeId)) issue('找不到触发设备', path);
    if (rule.portId && !p.nodes.find(n => n.id === rule.nodeId)?.ports.some(x => x.id === rule.portId)) issue('触发端口已失效', path);
    if (rule.event === 'LINK' && rule.nodeId) issue('通断事件按链路选择', path);
    if (rule.linkId && (!['LINK', 'RX'].includes(rule.event) || !p.links.some(l => l.id === rule.linkId))) issue('触发链路无效', path);
    if (rule.mac && rule.event !== 'learn') issue('MAC 条件仅用于交换机学习', path);
  };
  p.actions.forEach((a, i) => {
    condition(a, '/actions/' + i);
    if (lab && (a.tMs > lab.endMs || a.when && a.tMs < 0)) issue('请检查通断时刻或触发延时', '/actions/' + i);
  });
  p.flows.forEach((flow, i) => condition(flow, '/flows/' + i));
  for (const [index, c] of (p.runtime?.controls || []).entries()) {
    const path = '/runtime/controls/' + index;
    condition(c, path);
    if (!lab || c.tMs > lab.endMs) issue('请核对动态操作的执行时刻或触发延时', path);
    const node = p.nodes.find(n => n.id === c.nodeId);
    if (!node || c.portId && !node.ports.some(e => e.id === c.portId)) {
      issue('动态操作引用了不存在的设备或端口', path);
    } else if (['port','direction'].includes(c.kind) && !p.links.some(l =>
      (!c.linkId || l.id === c.linkId) && [l.a,l.b].some(e => e.nodeId === c.nodeId && e.portId === c.portId))) {
      issue('动态操作的端口已断开接线，请重新选择操作对象', path);
    }
  }
  if (!lab) return;
  const layers = Object.keys(layerNames), ids = new Set();
  const need = id => {
    if (!lab.enabled.includes(id)) issue('本次实验需选配 ' + (names[id] || id), '/lab/enabled');
  };
  if (lab.goal) need(lab.goal);
  if (lab.goal === 'vlan' && !p.nodes.some(n => n.type === 'switch' && n.vlan)) {
    issue('请先在交换机端口配置 VLAN，再运行隔离实验', '/lab/goal');
  }
  p.flows.forEach(({ traffic }, i) => {
    if (traffic?.fault && !lab.enabled.includes('tcp')) {
      issue('请选配 TCP 或取消数据段和确认丢失故障', '/flows/' + i + '/traffic/fault');
    }
  });
  if (!lab.enabled.some(id => layerOf(id) === lab.layer)) issue('请至少选择一个本层协议', '/lab/enabled');
  if (lab.enabled.includes('ethernet') && !lab.enabled.includes('bridge')) {
    const network = lab.enabled.includes('ipv4') && p.flows.length || lab.enabled.includes('arp') && !p.settings.coldArp;
    const node = cabledSwitch(p, e => network || lab.inputs.some(t => t.nodeId === e.nodeId && t.portId === e.portId &&
      ['ethernet', 'raw', 'arp'].includes(t.body.kind)));
    if (node) issue('帧经过交换机 ' + node + '，请选配交换转发', '/lab/enabled', node);
  }
  if (new Set(lab.enabled).size !== lab.enabled.length || lab.enabled.some(id =>
    layers.indexOf(catalog[id]) > layers.indexOf(lab.layer)) || lab.goal && layerOf(lab.goal) !== lab.layer) {
    issue('协议选配与本次最高层不符', '/lab/enabled');
  }
  expand(lab.enabled).forEach(need);
  if (lowerOnly(p) && p.settings.warmupMs) issue('物理层和链路层实验无需预热', '/settings/warmupMs');
  for (const [i, t] of lab.inputs.entries()) {
    const path = '/lab/inputs/' + i, b = t.body;
    const from = sources(p, b.kind).find(e => e.nodeId === t.nodeId && e.portId === t.portId);
    if (!from) issue(t.id + ' · 请检查设备和端口介质', path, t.nodeId);
    need(({ raw: from?.medium, bits: 'line' })[b.kind] || b.kind);
    if (b.levels && ![b.payload.length, 2 * b.payload.length].includes(b.levels.length)) issue('每位需要一个或两个样值', path);
    if (b.kind === 'ethernet' && b.etherType < 1536 && b.etherType * 2 !== b.payload.length) {
      issue('802.3 长度应等于载荷字节数，以太网 II 类型应从 0600 开始', path + '/body/etherType');
    }
    if (b.src && parseInt(b.src, 16) % 2) issue('源 MAC 必须为单播地址', path);
    condition(t, path);
  }
  for (const f of p.flows) need(trafficId(f.traffic));
  const all = [...lab.inputs, ...p.flows];
  if (all.reduce((sum, t) => sum + t.count, 0) > 60) issue('本层输入和业务总计最多 60 次', '/lab/inputs');
  for (const t of all) {
    if (ids.has(t.id)) issue('输入标识重复', '/lab/inputs');
    ids.add(t.id);
    if (t.startMs + (t.count - 1) * t.intervalMs > lab.endMs) issue(t.id + ' · 末次输入晚于截止时间', '/lab');
  }
}
