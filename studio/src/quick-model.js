import { Issue, checkDraft } from './contract.js';
import { addNative, broadcast, dependencies, endpoints, priorPlan, setGoal, sources } from './lab-model.js';
import { activeFlows, inputKinds } from './scope.js';
import { byId, keyOf, nextFlowId, portAt, problems, same, setFlow } from './project.js';
import { serviceReceipts } from './task.js';

// The transient sequence belongs to the run. It must never leak into a named
// plan, a snapshot, or a different draft unless the author explicitly adds it.
export function actionBase(draft, transient) {
  if (!transient || transient.baseKey !== keyOf(draft)) return draft;
  const { lab, flows, actions, settings } = transient.run.project;
  return { ...draft, lab, flows, actions, settings };
}

export const actionNames = { ethernet: '以太网帧', udp: 'UDP', arp: 'ARP 查询', bits: '比特' };
export const endId = e => e ? e.nodeId + '/' + e.portId : '';
export function sendTypes(p, node) {
  const lab = p.lab || (p.flows.length ? priorPlan(p) : null);
  const test = lab ? { ...p, lab } : null;
  const active = test && inputKinds(test).kinds;
  return Object.keys(actionNames).filter(kind => {
    if (kind === 'udp') return node.type === 'host' && (!test || activeFlows(test).includes(kind));
    return (!test || active.includes(kind)) && sources(p, kind).some(e => e.nodeId === node.id);
  });
}

export function targets(p, from, kind) {
  if (kind === 'bits') return [];
  return endpoints(p).filter(e => e.nodeId !== from && (kind === 'udp' ?
    e.type === 'host' : e.type !== 'switch' && e.medium === 'ethernet'));
}

export function actionForm(p, node, port, kind = sendTypes(p, node)[0]) {
  const own = sources(p, kind).filter(e => e.nodeId === node.id);
  const source = own.find(e => e.portId === port) || own[0];
  return { kind, from: node.id, portId: source?.portId, to: '', dst: '', targetIp: '',
    encoding: kind === 'bits' ? 'hex' : 'text', content: kind === 'bits' ? 'a5' : 'NetLab',
    etherType: '88B5', srcPort: 40000, dstPort: 9000, ttl: 64, df: false };
}

export function chooseTarget(form, end) {
  form.to = endId(end);
  form.dst = end?.mac || '';
  form.targetIp = end?.ip || '';
  form.picking = false;
  form.error = '';
}

export function payloadOf(form) {
  if (form.encoding === 'hex') {
    const value = form.content.replace(/\s/g, '');
    if (!/^(?:[0-9a-f]{2})+$/i.test(value)) throw new Issue('每个字节需要两位十六进制数字');
    return value.toLowerCase();
  }
  if (!form.content) throw new Issue('请填写发送内容');
  return Array.from(new TextEncoder().encode(form.content), b => b.toString(16).padStart(2, '0')).join('');
}

export function lastTime(p) {
  const tasks = [...(p.lab?.inputs ?? []), ...p.flows];
  return Math.max(0, ...tasks.filter(t => !t.when).map(t => t.startMs + (t.count - 1) * t.intervalMs),
    ...p.actions.filter(a => !a.when).map(a => a.tMs));
}

function requireAddress(p, e) {
  const port = portAt(p, e);
  if (!port?.ip || port.bits == null) throw new Issue(e.nodeId + ' · ' + e.portId + ' 请先配置 IPv4 地址与前缀', '', e.nodeId);
  return port;
}

function localAddress(port, target) {
  const value = ip => ip.split('.').reduce((a, b) => (a << 8) + Number(b), 0);
  return port.bits === 0 || (value(port.ip) ^ value(target)) >>> (32 - port.bits) === 0;
}

export function appendLinkChange(base, linkId, up, tMs, budget) {
  const p = structuredClone(base);
  if (!byId(p.links, linkId)) throw new Issue('链路已变化，请重新选择');
  if (!Number.isInteger(tMs) || tMs < 0 || tMs > 90000) throw new Issue('通断时刻应为 0 至 90000 毫秒');
  if (!p.lab && (p.flows.length || p.actions.length)) throw new Issue('请先在实验编排中确认原有任务，再追加通断');
  prepare(p, 'bits', tMs);
  p.actions.push({ linkId, tMs, up });
  checkDraft(p);
  const [issue] = problems(p, budget);
  if (issue) throw issue;
  return { project: p, linkId, kind: 'link', up, startMs: tMs, index: p.actions.length - 1 };
}

function prepare(p, kind, startMs) {
  if (startMs > 90000) throw new Issue('已超出 90 秒，请在实验编排中调整时间');
  if (!p.lab) {
    const old = p.flows.length ? priorPlan(p) : null;
    // Never infer RIP, fill IPs, or add a route to make an ordinary UDP send work.
    const ids = kind === 'udp' ? ['udp', 'ipv4', 'arp', 'ethernet', 'line'] : [kind === 'bits' ? 'line' : kind, 'line'];
    const active = old?.enabled || dependencies(p, ids);
    const goal = old?.goal ?? (kind === 'bits' ? 'line' : kind);
    const before = [p.flows.length, p.actions.length];
    setGoal(p, goal, active, old?.endMs || 3000);
    if (p.flows.length !== before[0] || p.actions.length !== before[1]) throw new Issue('请先在实验编排中确认旧工程的实验目标');
  }
  p.lab.endMs = Math.min(90000, Math.max(p.lab.endMs, startMs + 1000));
}

export function appendAction(base, form, budget) {
  const p = structuredClone(base), kind = form.kind;
  const node = byId(p.nodes, form.from);
  if (!node || !sendTypes(p, node).includes(kind)) throw new Issue('当前设备和实验目标不支持此输入');
  const from = sources(p, kind).find(e => same(e, { nodeId: form.from, portId: form.portId }));
  if (!from) throw new Issue('请重新选择发送端口');
  const to = targets(p, form.from, kind).find(e => endId(e) === form.to);
  if (form.to && !to) throw new Issue('目标端口已变化，请重新选择');
  const startMs = lastTime(p) + 100;
  prepare(p, kind, startMs);
  const payload = kind === 'arp' ? null : payloadOf(form);
  let task;
  if (kind === 'udp') {
    if (!to) throw new Issue('请选择接收主机');
    if (p.lab.enabled.includes('ipv4')) {
      const source = requireAddress(p, from), dest = requireAddress(p, to);
      if (!source.gateway && !localAddress(source, dest.ip)) {
        throw new Issue(from.nodeId + ' · ' + from.portId + ' 跨网段发送需要先设置默认网关', '', from.nodeId);
      }
    }
    if (payload.length < 8 || payload.length > 2944) throw new Issue('UDP 需要 4 至 1472 字节内容');
    task = { id: nextFlowId(p), source: from.nodeId, target: to.nodeId,
      startMs, intervalMs: 500, count: 1, ipBytes: 28 + payload.length / 2, ttl: form.ttl, df: form.df };
    p.flows.push(task);
    setFlow(p, p.flows.length - 1, 'traffic', { kind, srcPort: form.srcPort, dstPort: form.dstPort, payload });
  } else {
    task = addNative(p, kind, from, to);
    task.startMs = startMs;
    if (kind === 'ethernet') {
      const dst = form.dst.trim().toLowerCase();
      if (!/^(?:[\da-f]{2}:){5}[\da-f]{2}$/.test(dst)) throw new Issue('请选择目标设备或填写目的 MAC');
      if (to && dst !== to.mac.toLowerCase()) throw new Issue('目标 MAC 已变化，请重新选择');
      if (!/^[0-9a-f]{4}$/i.test(form.etherType)) throw new Issue('EtherType 需要四位十六进制数字');
      if (payload.length > 3000) throw new Issue('以太网载荷不能超过 1500 字节');
      task.body = { kind, dst, etherType: parseInt(form.etherType, 16), payload };
    } else if (kind === 'arp') {
      requireAddress(p, from);
      if (!form.targetIp?.trim()) throw new Issue('请填写查询的 IPv4 地址');
      task.body.targetIp = form.targetIp.trim();
    } else task.body.payload = payload;
  }
  checkDraft(p);
  const [issue] = problems(p, budget);
  if (issue) throw issue;
  return { project: p, taskId: task.id, from: from.nodeId, portId: from.portId,
    kind, startMs, to: to?.nodeId, broadcast: task.body?.dst === broadcast };
}

// A send, local forwarding, or delivery on another branch is not proof that
// the requested endpoint received this frame. Keep future events invisible.
export function actionEvidence(run, task) {
  const root = run.events.find(e => e.seq <= run.state.seq &&
    (e.kind === 'LAB_INPUT' && e.data.inputId === task.taskId || e.kind === 'SEND' && e.data.flowId === task.taskId));
  if (!root) return { status: '尚未执行', receipts: [], switches: [] };
  const history = run.history(root.traceId);
  const receipts = serviceReceipts(root, history);
  const matches = receipts.filter(e => !task.to || task.kind === 'arp' || e.nodeId === task.to);
  const switches = history.filter(e => e.kind === 'SWITCH');
  const drops = history.filter(e => e.kind === 'DROP' || e.kind === 'WIRE_DROP');
  const status = matches.length ? task.kind === 'arp' ? '已解析' : '已交付' :
    run.atEnd ? '未观察到交付' : '等待交付';
  return { status, root, receipts, switches, drops };
}
