// Resolve the one-shot schedule independently of the Python runner. Only
// earlier visible rows can justify a trigger. No program is loaded here.
import { carrierActions } from './runtime-evidence.js';
import { participates as uses } from './lab-model.js';
import { ethernet } from './evidence.js';
import { byte, mac, pppFrame } from './frames.js';
import { Issue } from './contract.js';
import { equalJSON } from './report.js';

function requireLab(ok, message, e) {
  if (!ok) throw new Issue(message, e ? '/payload/events/' + (e.seq - 1) : '/lab');
}

function matches(rule, e, sent) {
  if (rule.event === 'reply') {
    if (!sent || sent.data.flowId !== rule.flowId || sent.nodeId !== e.nodeId) return false;
    const t = sent.data.traffic;
    return t?.kind === 'extension'
      ? e.kind === 'EXTENSION' && e.data.protocol === t.protocol && e.data.action === 'up'
      : ['DNS', 'ECHO'].includes(e.kind) && e.kind.toLowerCase() === t?.kind && e.data.phase === 'returned';
  }
  if (rule.event === 'learn') {
    if (e.kind !== 'SWITCH' || !e.data.learn ||
        (rule.mac && rule.mac.toLowerCase() !== e.data.srcMac.toLowerCase())) return false;
  } else if (rule.event !== e.kind) return false;
  return (!rule.nodeId || rule.nodeId === e.nodeId) && (!rule.portId || rule.portId === e.portId) &&
    (!rule.linkId || rule.linkId === e.data.linkId);
}

const owners = { SWITCH: 'bridge', ARP: 'arp', RIP_RX: 'rip', RIP_TX: 'rip',
  ECHO: 'icmp', ICMP: 'icmp', DNS: 'dns', FORWARD: 'ipv4', SPLIT: 'ipv4', SUBNET: 'ipv4', REASSEMBLED: 'ipv4' };

function checkOutput(result, e, rx, input) {
  const d = e.data, port = result.initial.nodes[e.nodeId]?.ports[e.portId];
  const tx = result.events[rx?.parentSeq - 1];
  requireLab(port && tx?.kind === 'TX' && d.medium === (input.kind === 'bits' ? 'bits' : port.medium),
    '交付介质或本机接收不一致', e);
  const raw = tx.data.frameHex.toLowerCase();
  let payload = raw;
  if (d.medium === 'ethernet') {
    const frame = ethernet(raw, e);
    requireLab(!(byte(frame, 6) & 1) && d.dst === mac(frame.slice(0, 12)) && d.src === mac(frame.slice(12, 24)) &&
      d.etherType === byte(frame, 12, 2) && [port.mac?.toLowerCase(), 'ff:ff:ff:ff:ff:ff'].includes(d.dst),
    '交付地址或类型与收到的帧不符', e);
    payload = frame.slice(28);
  } else {
    requireLab(!d.src && !d.dst && d.etherType == null, '非以太网接收不应包含帧头字段', e);
    if (d.medium === 'ppp') {
      const frame = pppFrame(raw);
      requireLab(frame?.valid, 'PPP 帧头或校验不符', e);
      payload = frame.body.slice(8, -4);
    } else requireLab(raw === input.payload.toLowerCase(), '交付比特与输入不一致', e);
  }
  requireLab(payload === d.payload, '交付内容与接收字节的解码结果不符', e);
}

function localReceipt(pending, e, task) {
  if (!task || task.body.kind === 'arp') return;
  if (e.kind === 'RX') {
    pending.set(e.seq, e);
    return;
  }
  const rx = pending.get(e.parentSeq);
  if (!rx || rx.nodeId !== e.nodeId || rx.portId !== e.portId || rx.traceId !== e.traceId || rx.tMs !== e.tMs) return;
  if (['PROTOCOL', 'PROTOCOL_OFF', 'EXTENSION'].includes(e.kind)) {
    pending.delete(e.parentSeq);
    pending.set(e.seq, rx);
  } else if (['DROP', 'SWITCH', 'LAB_OUTPUT'].includes(e.kind)) {
    pending.delete(e.parentSeq);
    return rx;
  }
}

export function labSchedule(project, result) {
  const { lab } = project, { events } = result;
  requireLab(equalJSON(lab ?? null, result.lab ?? null), '选配协议或本层输入与原工程不符');
  if (!lab) {
    requireLab(!events.some(e => ['TRIGGER', 'LAB_INPUT', 'LAB_OUTPUT', 'HANDOFF', 'CONTROL', 'BLOCKED'].includes(e.kind)), '本层事件缺少实验计划');
    return project;
  }
  requireLab(lab.endMs === result.endMs, '实验截止时间与记录不符');
  const sent = new Map(events.filter(e => e.kind === 'SEND').map(e => [e.traceId, e]));
  const controls = new Map(), triggered = new Map(), inputs = new Map(), actions = [], flows = [];
  for (const e of events) {
    const id = e.data.protocol ?? owners[e.kind];
    requireLab(!id || uses(lab, id), '调用了未选配的协议', e);
    if (e.kind !== 'TRIGGER') continue;
    const key = e.data.group + '/' + e.data.index;
    requireLab(!triggered.has(key) && e.parentSeq && e.parentSeq < e.seq && !e.data.patch?.length &&
      !e.nodeId && !e.portId, '条件触发重复或来源不符', e);
    triggered.set(key, e);
  }
  for (const [group, list] of [['actions', project.actions], ['flows', project.flows], ['inputs', lab.inputs], ['controls', project.runtime?.controls || []]]) {
    for (const [index, item] of list.entries()) {
      let start = group === 'actions' || group === 'controls' ? item.tMs : item.startMs, parent = null;
      if (item.when) {
        let hits = 0;
        const cause = events.find(e => matches(item.when, e, sent.get(e.traceId)) && ++hits === item.when.nth);
        if (!cause) continue;
        const key = group + '/' + index;
        const trigger = triggered.get(key);
        triggered.delete(key);
        start += cause.tMs;
        requireLab(trigger && trigger.parentSeq === cause.seq && trigger.tMs === cause.tMs &&
          trigger.data.dueMs === start, '条件触发依据或延时不符', trigger);
        parent = trigger.seq;
      }
      if (start > lab.endMs) continue;
      if (group === 'controls') controls.set(index, { start, parent, item });
      else if (group === 'actions') actions.push({ ...item, tMs: start, parent });
      else if (group === 'flows') flows.push({ ...item, startMs: start, parent,
        count: Math.min(item.count, 1 + Math.floor((lab.endMs - start) / item.intervalMs)) });
      else for (let i = 0; i < item.count; i++) {
        const tMs = start + i * item.intervalMs;
        if (tMs <= lab.endMs) inputs.set(item.id + '/' + (i + 1), { item, tMs, parent });
      }
    }
  }
  requireLab(!triggered.size, '存在未经设置的条件触发');
  const sources = new Map(), pending = new Map(), handoffs = new Set(), drops = new Map();
  for (const e of events) {
    if (e.kind === 'HANDOFF') {
      const d = e.data, peer = d.peer, node = result.initial.nodes[peer?.nodeId];
      const port = node?.ports[peer?.portId];
      requireLab(e.nodeId && e.portId && !d.patch?.length && (!peer || port), '服务交接端口或状态无效', e);
      if (d.service === 'neighbor') {
        requireLab(d.phase === 'resolve' && !uses(lab, 'arp') && d.targetIp && !d.raw && !d.opened && !d.reason &&
          (!peer ? !d.mac : port.ip === d.targetIp && port.mac === d.mac), '邻接地址不符', e);
      } else {
        requireLab(peer && !d.mac && !!d.reason === (d.phase === 'drop') && (d.raw || d.service === 'stream' && d.opened) && d.phase !== 'resolve' &&
          (d.service !== 'network' || uses(lab, 'ipv4')) && (d.service !== 'datagram' || !uses(lab, 'ipv4')) &&
          (d.service !== 'stream' || !uses(lab, 'tcp')), '透明交接方式与选配不符', e);
        if (d.phase === 'send') {
          if (e.tMs < lab.endMs) handoffs.add(e.seq);
        } else {
          const cause = events[e.parentSeq - 1];
          requireLab(cause?.kind === 'HANDOFF' && cause.data.phase === 'send' && cause.traceId === e.traceId &&
            cause.nodeId === peer.nodeId && cause.portId === peer.portId && cause.tMs + 1 === e.tMs &&
            cause.data.peer.nodeId === e.nodeId && cause.data.peer.portId === e.portId && handoffs.delete(cause.seq) &&
            ['raw', 'service', 'targetIp', 'opened'].every(k => cause.data[k] === d[k]), '交接与发送记录不符', e);
          if (d.phase === 'drop') {
            requireLab((d.reason === 'injected' && d.service === 'network') ||
              (['tcp_first_data', 'tcp_first_ack'].includes(d.reason) && uses(lab, 'tcp')),
            '透明交接丢失原因与选配不符', e);
            drops.set(e.seq, e);
          }
        }
      }
      continue;
    }
    if (e.kind === 'DROP' && drops.has(e.parentSeq)) {
      const cause = drops.get(e.parentSeq);
      requireLab(cause.traceId === e.traceId && cause.nodeId === e.nodeId && cause.portId === e.portId &&
        cause.tMs === e.tMs && cause.data.reason === e.data.reason, '透明交接丢失与丢弃原因不一致', e);
      drops.delete(e.parentSeq);
    }
    const source = sources.get(e.traceId);
    const rx = localReceipt(pending, e, source);
    if (!['LAB_INPUT', 'LAB_OUTPUT'].includes(e.kind)) continue;
    const d = e.data, key = d.inputId + '/' + d.ordinal;
    requireLab(e.portId && e.nodeId && !d.patch?.length, '本层输入输出端口无效', e);
    if (e.kind === 'LAB_INPUT') {
      const spec = inputs.get(key);
      requireLab(spec && !sources.has(e.traceId) && spec.tMs === e.tMs && spec.parent === e.parentSeq &&
        spec.item.nodeId === e.nodeId && spec.item.portId === e.portId && equalJSON(spec.item.body, d.body),
      '本层输入、时刻或来源与实验计划不符', e);
      inputs.delete(key);
      sources.set(e.traceId, { key, body: d.body });
    } else {
      const parent = events[e.parentSeq - 1];
      requireLab(source?.key === key && parent && parent.nodeId === e.nodeId && parent.portId === e.portId &&
        parent.traceId === e.traceId && parent.tMs === e.tMs, '本层交付缺少对应接收', e);
      checkOutput(result, e, rx, source.body);
      if (parent.kind === 'PROTOCOL' && (parent.data.protocol !== 'line' || d.medium === 'bits')) {
        const call = parent.data, out = call.outputs;
        requireLab(call.protocol === (d.medium === 'bits' ? 'line' : d.medium) && call.role === 'receive' &&
          call.action === 'accept' && out.payload === d.payload && (d.medium !== 'ethernet' ||
            (out.src === d.src && out.dst === d.dst && out.ether_type === d.etherType)), '交付与解码输出不符', e);
      } else requireLab(!result.captureBuiltins && ['RX', 'PROTOCOL'].includes(parent.kind), '交付缺少本机解码记录', e);
    }
  }
  requireLab(!pending.size && !handoffs.size && !drops.size, '收帧或透明交接缺少对应处理结果');
  requireLab(!inputs.size, '回放缺少已到期的本层输入');
  return { ...project, actions: carrierActions(project, actions, controls, events), flows };
}

export function participating(project, choices = {}) {
  if (!project.lab) return choices;
  return Object.fromEntries(Object.entries(choices).filter(([id]) => uses(project.lab, id)));
}
