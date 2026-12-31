// Follow one observed cause chain at the replay cursor. The global five-layer
// view remains available separately and never supplies a missing task sample.
import { flowScope } from './scope.js';
import { layers, scopes, layerKey as keyFor } from './layers.js';
import { layerOf, names, trafficId } from './lab-model.js';

const rootKinds = new Set(['SEND', 'LAB_INPUT']);
export const labLayer = lab => keyFor(lab?.layer);
const cache = new WeakMap();

function index(run) {
  if (cache.has(run)) return cache.get(run);
  const roots = [], histories = new Map();
  for (const e of run.events) {
    if (!histories.has(e.traceId)) histories.set(e.traceId, []);
    const history = histories.get(e.traceId);
    if (rootKinds.has(e.kind)) roots.push(e);
    history.push(e);
  }
  const info = { histories, roots };
  cache.set(run, info);
  return info;
}

export function taskLabel(e) {
  const d = e.data;
  if (e.kind === 'LAB_INPUT') return d.inputId + ' · ' + e.nodeId + ' · 第 ' + d.ordinal + ' 次';
  if (e.kind === 'SEND') return d.flowId + ' · 第 ' + d.ordinal + ' 次';
  return e.traceId;
}

export function taskLayer(e, project) {
  if (e.kind === 'LAB_INPUT') return e.data.body.kind === 'bits' ? 'line' : e.data.body.kind === 'arp' ? 'network' : 'link';
  if (e.kind !== 'SEND') return labLayer(project.lab) ?? 'network';
  const id = trafficId(e.data.traffic);
  return keyFor(layerOf(id) ?? project.extensions?.find(x => x.id === id)?.layer) ?? 'app';
}

export function selectedLayers(project) {
  const lab = project.lab;
  if (!lab) return layers;
  const enabled = new Set(lab.enabled.map(id => keyFor(layerOf(id))));
  return layers.filter(([key]) => enabled.has(key));
}

function branch(rows) {
  const last = rows.at(-1);
  const flags = [];
  for (let i = rows.length - 1; i >= 0; --i) {
    const e = rows[i], d = e.data;
    if (e.kind === 'ARP' || d.protocol === 'arp') { flags.push('辅助服务 · ARP'); break; }
    if (e.kind === 'ICMP' || d.protocol === 'icmp') { flags.push('ICMP'); break; }
    if (e.kind === 'DNS' || e.kind === 'ECHO') {
      flags.push(['reply', 'returned'].includes(d.phase) ? '应答' : '请求');
      break;
    }
    if (e.kind === 'EXTENSION') { flags.push(d.name); break; }
    if (d.protocol === 'ethernet' && d.role === 'send') {
      const type = d.inputs?.ether_type;
      if (type === 0x806) { flags.push('辅助服务 · ARP'); break; }
      if (type === 0x800) {
        // An ARP reply may have released a queued data packet. Ignore that
        // completed side branch when classifying this data frame.
        const dns = rows.slice(0, i).findLast(r => ['DNS', 'ECHO'].includes(r.kind));
        if (dns) flags.push(['reply', 'returned'].includes(dns.data.phase) ? '应答' : '请求');
        break;
      }
    }
  }
  const frame = rows.findLast(e => e.data.frameId);
  if (frame) flags.push('帧 ' + frame.data.frameId);
  const split = rows.findLast(e => e.kind === 'SPLIT' || e.kind === 'REASSEMBLED');
  if (split) flags.push(split.kind === 'SPLIT' ? '分片 #' + split.seq : '重组 #' + split.seq);
  if (last?.portId) flags.push(last.nodeId + ' / ' + last.portId);
  return flags;
}

export function arpReceipt(root, e) {
  return root?.kind === 'LAB_INPUT' && root.data.body.kind === 'arp' && root.nodeId === e.nodeId &&
    e.kind === 'ARP' && (e.data.outcome === 'hit' || e.data.op === 'reply' && e.data.outcome === 'learned');
}

export function serviceReceipts(root, history) {
  const id = root?.data.traffic?.protocol;
  return history.filter(e => arpReceipt(root, e) || ['LAB_OUTPUT', 'DELIVER'].includes(e.kind) ||
    (['DNS', 'ECHO'].includes(e.kind) && e.data.phase === 'returned') ||
    (e.kind === 'EXTENSION' && e.data.protocol === id && e.nodeId === root?.nodeId && e.data.action === 'up'));
}

export function taskScope(run, { trace = '', nodeId = '', anchor = null } = {}) {
  const { roots, histories } = index(run), ceiling = run.state.seq;
  const visible = roots.filter(e => e.seq <= ceiling);
  const current = run.events[ceiling - 1];
  const root = trace ? visible.find(e => e.traceId === trace) :
    visible.findLast(e => e.traceId === current?.traceId) ?? visible.at(-1);
  const key = trace || root?.traceId || current?.traceId || null;
  const history = histories.get(key) ?? [];
  const events = history.filter(e => e.seq <= ceiling);
  const receipts = serviceReceipts(root, events);
  const branchTips = events.filter(e => e.kind === 'DROP' || e.kind === 'WIRE_DROP');
  const focus = events.findLast(e => !nodeId || e.nodeId === nodeId);
  const delivery = root?.kind === 'LAB_INPUT' && current?.traceId !== key && !nodeId ? receipts.at(-1) : null;
  const end = (anchor != null ? events.find(e => e.seq === anchor) : null) ?? delivery ?? focus ?? events.at(-1);
  const trail = [], branches = new Map();
  if (end) {
    let item = end;
    while (item && item.seq <= ceiling && item.traceId === end.traceId) {
      trail.push(item);
      if (item.kind === 'REASSEMBLED') {
        for (const seq of item.data.relatedSeq ?? []) {
          const sibling = run.events[seq - 1];
          if (seq < item.seq && sibling?.traceId === key) branches.set(seq, sibling);
        }
      }
      if (!item.parentSeq || item.parentSeq >= item.seq) break;
      item = run.events[item.parentSeq - 1];
    }
    trail.reverse();
  }
  const ancestors = new Set(trail.map(e => e.seq));
  const siblings = events.filter(e => !ancestors.has(e.seq) &&
    (branches.has(e.seq) || ['TX', 'WIRE_DROP', 'DROP', 'SWITCH', 'REASSEMBLED', 'LAB_OUTPUT', 'DELIVER'].includes(e.kind)));
  const active = new Map();
  const top = root ? taskLayer(root, run.project) : labLayer(run.project.lab);
  const display = selectedLayers(run.project);
  const last = trail.at(-1);
  for (const e of trail) {
    if (nodeId && e.nodeId !== nodeId && ![e.data.from?.nodeId, e.data.to?.nodeId].includes(nodeId)) continue;
    let keys = scopes(e, run.events, run.project.lab);
    if (['SEND', 'DELIVER', 'LOST'].includes(e.kind) && top) keys = [top];
    if (['TX', 'RX', 'WIRE_DROP'].includes(e.kind)) {
      if (top === 'line') keys = ['line'];
      else if (e.kind === 'WIRE_DROP' && !display.some(([k]) => k === 'line')) keys = ['link'];
      else if (active.has('link') && display.some(([k]) => k === 'line')) keys = ['line'];
    }
    if (e.kind === 'HANDOFF' && e.data.service !== 'neighbor') {
      const caller = trail.slice(0, trail.indexOf(e)).findLast(p =>
        p.kind === 'PROTOCOL' || p.kind === 'EXTENSION');
      keys = caller ? scopes(caller, run.events, run.project.lab) : [top];
    }
    for (const layer of keys) {
      if (!active.has(layer)) active.set(layer, []);
      active.get(layer).push(e);
    }
  }
  const selected = display.filter(([layer]) => active.has(layer) || layer === top);
  const meters = selected.reverse().map(([layer, label]) => {
    const rows = active.get(layer) || [];
    const e = rows.at(-1);
    return { layer, label, scope: { rows, event: e, position: rows.length - 1,
      traces: e ? [e.traceId] : [], next: null, types: [] } };
  });
  const traces = visible.map(e => e.traceId).filter(Boolean);
  if (key && events.length && !traces.includes(key)) traces.push(key);
  const titles = new Map(visible.map(e => [e.traceId, taskLabel(e)]));
  return { meters, traces, titles, root, key, end: last, events, trail, siblings,
    label: root ? taskLabel(root) : names[run.project.lab?.goal] ?? '控制事件',
    receipts, branchTips, flags: branch(trail), cursor: ceiling };
}

export const nativeRun = p => !!p.lab && (!!p.lab.inputs.length || !p.flows.length ||
  !p.lab.enabled.includes('ethernet') || p.flows.some(f => !flowScope(p, f.traffic).network));
export function taskMetrics(p) {
  if (!p.lab) return { inputs: '输入', TX: '发帧', outputs: '交付', discarded: '局部丢弃' };
  const control = !p.lab.inputs.length && !p.flows.length;
  if (control) return p.lab.enabled.includes('rip') ?
    { RIP_TX: '发出通告', RIP_RX: '收到通告', ROUTE: '更新路由', LINK: '通断' } :
    { LINK: '通断', TRIGGER: '触发', TX: '发帧', RX: '收帧' };
  if (p.lab.inputs.length && !p.flows.length && p.lab.inputs.every(i => i.body.kind === 'arp')) {
    return { LAB_INPUT: '查询', resolved: '已解析', TX: '发帧', discarded: '局部丢弃' };
  }
  const counts = { inputs: '输入' };
  if (p.lab.enabled.includes('bridge')) counts.SWITCH = '交换决策';
  if (p.lab.enabled.some(id => ['ethernet', 'ppp', 'line'].includes(id))) counts.TX = '发帧';
  else counts.HANDOFF = '边界事件';
  return { ...counts, outputs: '交付', discarded: '局部丢弃' };
}

const totals = new WeakMap();
export function taskCounts(run, seq = run.state.seq) {
  const prev = totals.get(run);
  const prior = prev && prev.seq <= seq ? prev : { seq: 0, counts: {} };
  const counts = { ...prior.counts };
  for (const k of Object.keys(taskMetrics(run.project))) counts[k] ??= 0;
  const inc = key => { counts[key] = (counts[key] ?? 0) + 1; };
  for (let i = prior.seq; i < seq; i++) {
    const event = run.events[i], { kind } = event;
    inc(kind);
    if (kind === 'ARP' && arpReceipt(index(run).histories.get(event.traceId)?.[0], event)) inc('resolved');
    if (kind === 'LAB_INPUT' || kind === 'SEND') inc('inputs');
    if (kind === 'LAB_OUTPUT' || kind === 'DELIVER') inc('outputs');
    if (kind === 'WIRE_DROP' || kind === 'DROP') inc('discarded');
  }
  totals.set(run, { seq, counts });
  return counts;
}
