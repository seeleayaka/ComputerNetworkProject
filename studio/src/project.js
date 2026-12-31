import blank from '../../contracts/v1/examples/blank.project.json' with { type: 'json' };
import lan3 from '../../contracts/v1/examples/lan3.project.json' with { type: 'json' };
import direct from '../examples/direct.project.json' with { type: 'json' };
import campus from '../examples/campus.project.json' with { type: 'json' };
import flood from '../examples/flood.json' with { type: 'json' };
import { Issue, checkDraft, limits } from './contract.js';
import { globalId, program, effectiveId } from './library.js';
import { overrides } from './roles.js';
import { extPrograms } from './extension-model.js';

export const presets = { lan3, direct, campus };
export const types = { host: '主机', switch: '交换机', router: '路由器' };
export const slots = { switch: 'bridge', router: 'rip' };
export const templates = [...campus.programs, flood];
export const byId = (list, id) => list?.find(item => item.id === id);
export const endpoint = end => `${end.nodeId} · ${end.portId}`;
export const ends = link => [link.a, link.b];
export const same = (a, b) => a.nodeId === b.nodeId && a.portId === b.portId;
export const portAt = (p, end) => byId(byId(p.nodes, end.nodeId)?.ports ?? [], end.portId);
export const linkAt = (p, end) => p.links.find(link => ends(link).some(e => same(e, end)));
export const users = (p, id) => p.nodes.filter(n => id && Object.values(n.bindings || {}).includes(id));
export const localBound = (p, node) => byId(p.programs, node.bindings?.[slots[node.type]]);
import { inScope, lowerOnly, labProblems, dependencies, names } from './lab-model.js';

export function bound(p, node) {
  const id = effectiveId(p, node, slots[node.type]);
  return program(p.protocols, id) || byId(p.programs, id);
}
export const keyOf = p => JSON.stringify({ ...p, instruments: undefined, scenes: undefined, objective: undefined, nodes: p.nodes.map(({ x, y, ...rest }) => rest) });
export const sourceKey = p => JSON.stringify([p.programs || [], p.protocols, overrides(p),
  p.extensions, p.nodes.filter(n => n.extensionRoles || n.vlan).map(n => [n.id, n.extensionRoles, n.vlan]),
  p.nodes.filter(n => Object.keys(n.bindings || {}).length).map(n => [n.id, n.bindings])]);
const allVersions = p => [...(p.programs || []), ...(p.protocols?.programs || []), ...extPrograms(p)];

// Apply defaults to new work only. Imports and replay evidence keep the
// original settings, including the absence of fields in older files.
export function workspaceProject(project) {
  const { settings } = project;
  if (settings.captureBuiltins !== undefined || settings.captureInputs === false) return project;
  return { ...project, settings: { ...settings, captureInputs: true, captureBuiltins: true } };
}

export class Draft {
  constructor(data = workspaceProject(blank)) {
    this.undoStack = [];
    this.redoStack = [];
    this.reset(data);
  }

  reset(data, name = '未命名工程', customName = false) {
    this.name = this.savedName = name;
    this.customName = customName;
    this.workspace = this.savedSnapshot = null;
    this.data = structuredClone(checkDraft(data));
    this.saved = JSON.stringify(data);
    this.undoStack.length = this.redoStack.length = 0;
    this.trusted = false;
    this.update();
  }

  // Share immutable workspace metadata between undo entries. Large libraries and
  // inactive plans do not need a copy on every small topology edit.
  markSaved(type = 'snapshot') {
    this.savedName = this.name;
    if (type === 'wiring') return;
    this.saved = JSON.stringify(this.data);
    this.savedSnapshot = this.workspace?.request.snapshot ?? null;
    this.update();
  }

  entry() {
    const { data, workspace, name, customName } = this;
    return { data, workspace, name, customName };
  }

  get dirty() { return this.name !== this.savedName || this.contentDirty; }

  update() {
    this.key = keyOf(this.data);
    this.contentDirty = (this.workspace?.request.snapshot ?? null) !== this.savedSnapshot || JSON.stringify(this.data) !== this.saved;
  }

  replace(data) {
    if (sourceKey(this.data) !== sourceKey(data)) this.trusted = false;
    this.data = data;
    this.update();
  }

  checkpoint() {
    this.undoStack.push(this.entry());
    if (this.undoStack.length > 60) this.undoStack.shift();
    this.redoStack.length = 0;
  }

  // A title belongs to the file. Renaming must not change the simulator input.
  rename(name) {
    if (name === this.name) return;
    this.checkpoint();
    this.name = name;
    this.customName = true;
  }

  edit(fn, workspace = this.workspace) {
    const next = structuredClone(this.data);
    fn(next);
    checkDraft(next);
    if (workspace === this.workspace && JSON.stringify(next) === JSON.stringify(this.data)) return;
    this.checkpoint();
    this.workspace = workspace;
    this.replace(next);
  }

  undo(redo = false) {
    const [from, to] = redo ? [this.redoStack, this.undoStack] : [this.undoStack, this.redoStack];
    if (!from.length) return;
    to.push(this.entry());
    const { data, workspace, name, customName } = from.pop();
    this.name = name;
    this.customName = customName;
    this.workspace = workspace;
    this.replace(data);
  }
}

export function nextId(list, prefix, reserved = []) {
  const taken = new Set([...list.map(item => item.id), ...reserved]);
  let i = 1;
  while (taken.has(prefix + i)) i++;
  return prefix + i;
}

// A missing object can still be referenced by an imported or saved draft.
const referencedNodes = p => [p, ...(p.scenes || [])].flatMap(scene => [
  ...Object.keys(scene.runtime?.devices || {}), ...(scene.runtime?.controls || []).flatMap(c => [c.nodeId, c.when?.nodeId]),
  ...scene.flows.flatMap(f => [f.source, f.target]), scene.settings.dropOnce?.nodeId,
  ...(scene.lab?.inputs || []).map(t => t.nodeId), ...Object.keys(scene.devices || {}),
  ...[...scene.flows, ...scene.actions, ...(scene.lab?.inputs || [])].map(t => t.when?.nodeId),
]);
export const nextFlowId = p => nextId(p.flows, 'F', [p.settings.dropOnce?.flowId, ...(p.lab?.inputs || []).map(t => t.id),
  ...[...p.actions, ...p.flows, ...(p.lab?.inputs || []), ...(p.runtime?.controls || [])].map(t => t.when?.flowId)]);

export function setFlow(p, index, key, value) {
  const flow = p.flows[index];
  if ((key === 'source' || key === 'target') && value !== flow[key] && p.settings.dropOnce?.flowId === flow.id) {
    throw new Issue('此流已有丢片条件，请先在“实验编排”的“时序与故障”中清除，再更换主机', '/settings/dropOnce');
  }
  if (key === 'traffic' && value === undefined) delete flow.traffic;
  else flow[key] = value;
  if (key === 'traffic' && Number.isFinite(flow.ipBytes) && flow.ipBytes < 32) flow.ipBytes = 32;
  if (key === 'traffic' && value?.kind === 'ipv4' && value.payload) flow.ipBytes = value.payload.length / 2 + 20;
  if (key === 'traffic' && p.lab && value?.kind === 'udp' && value.payload) flow.ipBytes = value.payload.length / 2 + 28;
  if (key === 'traffic' && value?.kind === 'dns') flow.ipBytes = 46 + value.name.length;
  if (key === 'traffic' && value?.kind === 'extension') flow.ipBytes = null;
  else if (key === 'traffic' && flow.ipBytes === null) flow.ipBytes = 128;
}

function install(p, template) {
  p.programs ??= [];
  const sameProgram = p.programs.find(v => v.source === template.source && v.slot === template.slot);
  if (sameProgram) return sameProgram.id;
  const versions = allVersions(p);
  const id = byId(versions, template.id) ? nextId(versions, template.slot + '-') : template.id;
  p.programs.push({ ...template, id });
  return id;
}

export function bind(p, id, target) {
  const node = byId(p.nodes, id);
  const slot = slots[node.type];
  const version = typeof target === 'string' ? byId(p.programs, target) : target;
  if (!slot || version?.slot !== slot) throw new Issue(`${id} 的程序槽不兼容`);
  node.bindings = { [slot]: typeof target === 'string' ? target : install(p, version) };
}

// Wiring carries no program choices. Offer the same implementation as a new
// device only when the user selects its service and explicitly opts in.
function vacantSlot(p, node) {
  const slot = slots[node.type];
  if (slot && !Object.keys(node.bindings || {}).length && effectiveId(p, node, slot) === undefined) return slot;
}

export function unboundServices(p, enabled) {
  const groups = new Map();
  for (const node of p.nodes) {
    const slot = vacantSlot(p, node);
    if (!slot || !enabled.includes(slot)) continue;
    if (!groups.has(slot)) groups.set(slot, []);
    groups.get(slot).push(node.id);
  }
  return groups;
}

export function bindSelectedDefaults(p, selected) {
  for (const [slot, ids] of unboundServices(p, p.lab.enabled)) {
    if (!selected.has(slot)) continue;
    const template = templates.find(v => v.slot === slot);
    for (const id of ids) bind(p, id, template);
  }
}

export function saveVersion(p, nodeId, source, references = [nodeId]) {
  const node = byId(p.nodes, nodeId);
  const slot = slots[node.type];
  const old = localBound(p, node);
  if (!slot || !references.length) throw new Issue('请选择要更新的设备');
  const allowed = new Set(old ? users(p, old.id).map(n => n.id) : [nodeId]);
  if (references.some(id => !allowed.has(id))) throw new Issue('程序绑定已变化，请重新打开编辑器');
  const id = createSlotVersion(p, nodeId, source);
  for (const ref of references) bind(p, ref, id);
  return id;
}

export function createSlotVersion(p, nodeId, source) {
  const node = byId(p.nodes, nodeId);
  const slot = slots[node?.type];
  if (!slot) throw new Issue('设备没有可编辑的程序槽');
  const old = localBound(p, node);
  p.programs ??= [];
  const id = nextId(allVersions(p), slot + '-edit-');
  const name = old?.name || slot;
  const revision = 1 + p.programs.reduce((max, item) =>
    item.slot === slot && item.name === name ? Math.max(item.revision, max) : max, 0);
  p.programs.push({ id, name, revision, slot, source: source.replace(/\r\n?/g, '\n') });
  return id;
}

export function addPort(node, medium = 'ethernet', drop = null) {
  const prefix = medium === 'ppp' ? 'ppp' : { host: 'eth', switch: 'p', router: 'lan' }[node.type];
  const reserved = drop?.nodeId === node.id ? [drop.portId] : [];
  const id = node.type === 'host' && !reserved.includes('eth0') ? 'eth0' : nextId(node.ports, prefix, reserved);
  if (node.type === 'host' && node.ports.length) throw new Issue('主机仅支持单网卡');
  if (medium === 'ppp' && node.type !== 'router') throw new Issue('PPP 仅用于路由器');
  node.ports.push({ id, medium, mtu: 1500, mac: null, ip: null, bits: null, gateway: null });
  if (node.vlan) node.vlan.ports[id] = { mode: 'access', vlans: [1] };
  return id;
}

function slotsFor(nodes, type, count, span) {
  const result = [];
  const level = { host: 0, switch: 1, router: 2 }[type];
  const peers = nodes.filter(n => n.type === type);
  const rowWidth = Math.max(3, Math.min(6, span));
  for (let i = 0; result.length < count; i++) {
    const row = Math.floor(i / rowWidth);
    const columns = Math.min(rowWidth, count + peers.length) || 1;
    const cell = (i % rowWidth) % columns;
    const x = Math.round(80 + 160 * rowWidth * (cell + 0.5) / columns);
    const y = 80 + (level + 3 * row) * 155;
    if (![...nodes, ...result].some(n => Math.abs(n.x - x) < 108 && Math.abs(n.y - y) < 94)) {
      result.push({ x, y });
    }
  }
  return result;
}

export function addNodes(p, counts, at, budget = limits) {
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  if (!total || Object.values(counts).some(n => !Number.isInteger(n) || n < 0)) throw new Issue('请输入要添加的设备数量');
  if (total + p.nodes.length > budget.maxNodes) throw new Issue(`设备上限 ${budget.maxNodes} 台，还可添加 ${budget.maxNodes - p.nodes.length} 台`);
  const added = [];
  const span = Math.max(...Object.keys(types).map(type =>
    (counts[type] || 0) + p.nodes.filter(n => n.type === type).length));
  for (const type of Object.keys(types)) {
    const positions = at ? [] : slotsFor(p.nodes, type, counts[type] ?? 0, span);
    for (let i = 0; i < (counts[type] || 0); i++) {
      const id = nextId(p.nodes, { host: 'H', switch: 'S', router: 'R' }[type], referencedNodes(p));
      const node = { id, type, ...(at ?? positions[i]), ports: [], bindings: {} };
      const media = { host: ['ethernet'], switch: Array(4).fill('ethernet'), router: ['ethernet', 'ethernet', 'ppp', 'ppp'] };
      media[type].forEach(medium => addPort(node, medium));
      p.nodes.push(node);
      if (slots[type] && globalId(p, slots[type]) === undefined) {
        bind(p, id, templates.find(v => v.slot === slots[type]));
      }
      added.push(id);
    }
  }
  return added;
}

export function renameNode(p, id, next) {
  if (id !== next && referencedNodes(p).includes(next) && !byId(p.nodes, next)) {
    throw new Issue('该编号仍被实验输入或丢片设置引用，请先修复引用或换用其他编号');
  }
  byId(p.nodes, id).id = next;
  for (const end of p.links.flatMap(ends)) if (end.nodeId === id) end.nodeId = next;
  const runtime = p.runtime;
  if (id !== next && runtime?.devices?.[id]) {
    runtime.devices[next] = runtime.devices[id];
    delete runtime.devices[id];
  }
  for (const control of runtime?.controls || []) {
    if (control.nodeId === id) control.nodeId = next;
    if (control.when?.nodeId === id) control.when.nodeId = next;
  }
  for (const scene of [p, ...(p.scenes || [])]) {
    const inputs = scene.lab?.inputs || [];
    for (const flow of scene.flows) {
      if (flow.source === id) flow.source = next;
      if (flow.target === id) flow.target = next;
    }
    if (scene.settings.dropOnce?.nodeId === id) scene.settings.dropOnce.nodeId = next;
    for (const task of inputs) if (task.nodeId === id) task.nodeId = next;
    for (const item of [...inputs, ...scene.actions, ...scene.flows]) if (item.when?.nodeId === id) item.when.nodeId = next;
    if (id !== next && scene.devices?.[id]) {
      scene.devices[next] = scene.devices[id];
      delete scene.devices[id];
    }
  }
}

function cableErrors(p) {
  const problems = [];
  const pairs = new Set();
  const occupied = new Set();
  const parent = new Map();
  const root = key => {
    while (parent.has(key)) key = parent.get(key);
    return key;
  };
  const domain = e => root(byId(p.nodes, e.nodeId).type === 'switch' ? e.nodeId : endpoint(e));
  p.links.forEach((link, i) => {
    const { a, b } = link;
    const path = '/links/' + i;
    const err = (text, suffix = '', node = null) => problems.push(new Issue(`${link.id} · ${text}`, path + suffix, node));
    for (const [key, e] of [['a', a], ['b', b]]) {
      if (!portAt(p, e)) return err(`找不到端口 ${endpoint(e)}`, `/${key}/portId`, e.nodeId);
      if (occupied.has(endpoint(e))) return err(`${endpoint(e)} 已被占用`, `/${key}/portId`, e.nodeId);
      occupied.add(endpoint(e));
    }
    if (a.nodeId === b.nodeId) return err('禁止连接同一台设备');
    const pair = [a.nodeId, b.nodeId].sort().join('/');
    if (pairs.has(pair)) return err('两台设备之间只能有一条链路');
    pairs.add(pair);
    if (portAt(p, a).medium !== portAt(p, b).medium) return err('两端介质不兼容');
    const left = domain(a), right = domain(b);
    if (left === right) return err('连线形成二层环路');
    parent.set(left, right);
  });
  if (lowerOnly(p)) return problems;
  const gateways = new Set();
  for (const n of p.nodes.filter(n => n.type === 'router')) {
    for (const port of n.ports.filter(e => e.medium === 'ethernet')) {
      const key = domain({ nodeId: n.id, portId: port.id });
      if (gateways.has(key)) problems.push(new Issue(`${n.id} · 同一广播域只能有一个网关端口`, '/links', n.id));
      gateways.add(key);
    }
  }
  return problems;
}

export function connect(p, a, b, budget = limits) {
  if (p.links.length >= budget.maxLinks) throw new Issue(`链路上限 ${budget.maxLinks} 条，还可添加 0 条`);
  const drop = p.settings.dropOnce;
  if (drop && [a, b].some(end => same(drop, end)) && !linkAt(p, drop)) {
    throw new Issue('此端口仍有旧丢片条件，请先在“实验编排”的“时序与故障”中清除，再重新连线', '/settings/dropOnce');
  }
  const id = nextId(p.links, 'L', p.actions.map(action => action.linkId));
  p.links.push({ id, a, b, rateKbps: portAt(p, a)?.medium === 'ppp' ? 256 : 1000, delayMs: 10, up: true });
  const errors = cableErrors(p);
  if (errors.length) {
    p.links.pop();
    throw errors[0];
  }
  if (p.lab?.enabled.includes('ethernet')) p.lab.enabled = dependencies(p, p.lab.enabled);
  return id;
}

export function affected(p, { nodes = [], port, linkId }) {
  return p.links.filter(link => link.id === linkId ||
    ends(link).some(e => nodes.includes(e.nodeId) || (port && same(e, port))));
}

export function remove(p, target) {
  const lost = new Set(affected(p, target));
  p.links = p.links.filter(link => !lost.has(link));
  p.nodes = p.nodes.filter(n => !target.nodes?.includes(n.id));
  if (p.runtime?.devices) for (const key of target.nodes || []) delete p.runtime.devices[key];
  if (target.port) {
    const { nodeId, portId } = target.port;
    const ports = p.runtime?.devices?.[nodeId]?.rip?.interfaces;
    if (ports) delete ports[portId];
    const node = byId(p.nodes, nodeId);
    node.ports = node.ports.filter(item => item.id !== portId);
    if (node.vlan) delete node.vlan.ports[portId];
  }
  // Preserve dangling plans for explicit repair or one-step undo.
}

export function problems(p, budget = limits) {
  const list = [];
  const issue = (text, path, node) => list.push(new Issue(text, path, node));
  if (!p.nodes.length) issue('请先添加设备', '/nodes');
  if (p.nodes.length > budget.maxNodes) issue(`设备上限 ${budget.maxNodes} 台`, '/nodes');
  if (p.links.length > budget.maxLinks) issue(`链路上限 ${budget.maxLinks} 条`, '/links');
  const mac = new Set(), ip = new Set();
  p.nodes.forEach((n, i) => {
    const slot = slots[n.type];
    const path = '/nodes/' + i;
    const legacy = n.bindings?.[slot];
    if ((slot && inScope(p, slot) && (legacy || effectiveId(p, n, slot) === undefined) && localBound(p, n)?.slot !== slot) ||
        Object.keys(n.bindings || {}).some(k => k !== slot)) {
      if (vacantSlot(p, n)) {
        const missing = new Issue(`${n.id} 未选${names[slot]}程序，请在实验目标或设备程序绑定中选择`, path + '/bindings', n.id);
        missing.awaitingGoal = !p.lab && !p.flows.length;
        list.push(missing);
      } else issue(`${n.id} · ${names[slot] || '主机'} 程序未绑定或不兼容`, path + '/bindings', n.id);
    }
    if (n.type === 'host' && n.ports.length !== 1) issue(`${n.id} · 主机需要一张网卡`, path + '/ports', n.id);
    n.ports.forEach((port, j) => {
      const err = (msg, key) => issue(`${n.id} · ${port.id} · ${msg}`, `${path}/ports/${j}/${key}`, n.id);
      if (port.medium === 'ppp' && n.type !== 'router') err('PPP 仅用于路由器', 'medium');
      if (n.type !== 'host' && port.gateway !== null) err('仅主机可设置网关', 'gateway');
      if (n.type === 'switch' && (port.ip !== null || port.bits !== null)) err('交换机不配置 IP', 'ip');
      const address = port.mac?.toLowerCase();
      if (address && (port.medium !== 'ethernet' || mac.has(address) || parseInt(address.slice(0, 2), 16) % 2)) {
        err('需唯一的以太网单播 MAC', 'mac');
      }
      if (address) mac.add(address);
      if (port.ip && ip.has(port.ip)) err('IP 地址重复', 'ip');
      if (port.ip) ip.add(port.ip);
    });
  });
  list.push(...cableErrors(p));
  labProblems(p, issue);
  if (p.flows.reduce((n, f) => n + f.count, 0) > budget.maxPackets) issue(`原报上限 ${budget.maxPackets} 份`, '/flows');
  p.flows.forEach((f, i) => {
    if ([f.source, f.target].some(id => byId(p.nodes, id)?.type !== 'host') || f.source === f.target) {
      issue(`${f.id} · 请选择两台不同的现有主机`, '/flows/' + i);
    }
    if (f.startMs + f.intervalMs * (f.count - 1) > 90000) issue(`${f.id} · 末次发送不得晚于 90000 ms`, '/flows/' + i);
  });
  const { warmupMs, coldArp, dropOnce } = p.settings;
  if (!coldArp && warmupMs < 1650) issue('ARP 预热至少需要 1650 ms', '/settings/warmupMs');
  p.actions.forEach((a, i) => {
    if (!byId(p.links, a.linkId)) issue(`定时动作 · 链路 ${a.linkId} 已失效`, '/actions/' + i);
    if (a.tMs < 0 && (!a.up || a.tMs < -warmupMs)) issue('负时间只允许在预热窗内接通', '/actions/' + i);
  });
  if (dropOnce && (!portAt(p, dropOnce) || !linkAt(p, dropOnce) ||
    (byId(p.flows, dropOnce.flowId)?.count ?? 0) < dropOnce.ordinal)) issue('丢片条件已失效，请清除或重设', '/settings/dropOnce');
  return list;
}
