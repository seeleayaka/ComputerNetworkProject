import { controlSummary } from './runtime-evidence.js';

export const tcpFaultNames = { first_data: '丢首个数据段', first_ack: '丢首个数据确认' };

// Summaries are only exposed at the end of a verified replay. An injected
// drop is evidence about that specific transmission, not the final outcome.
export function faultRows(run) {
  if (!run.atEnd || run.unverified) return [];
  const { project: p, events } = run;
  const rows = [], spec = p.settings.dropOnce;
  if (!spec && !p.runtime?.controls?.length && !run.state?.blocked?.length && !p.actions.length && !p.flows.some(f => f.traffic?.fault || f.when) &&
    !p.lab?.inputs.some(t => t.when)) return rows;
  const triggers = new Map(), sends = new Map(), drops = [], links = [];
  for (const event of events) {
    const { kind, traceId, data: d } = event;
    if (kind === 'TRIGGER') triggers.set(d.group + '/' + d.index, event);
    if (kind === 'SEND') sends.set(traceId, d);
    if (kind === 'LINK') links.push(event);
    if ((kind === 'WIRE_DROP' || kind === 'HANDOFF') && d.reason) drops.push(event);
  }
  const add = (title, status, event, cause) => rows.push({ title, status, event, cause });
  const schedule = (item, group, i, title) => {
    const trigger = triggers.get(group + '/' + i);
    if (item.when) {
      if (!trigger) add(title, '条件未触发');
      else if (trigger.data.dueMs > run.result.endMs) add(title, '已触发，执行时刻超出本轮', null, trigger);
      else if (group !== 'actions' && group !== 'controls') add(title, '条件命中，计划在 ' + trigger.data.dueMs + ' ms 执行', null, trigger);
    }
    return trigger;
  };
  for (const e of run.state?.blocked || []) {
    add(e.data.flowId + ' · ' + e.nodeId + ' / ' + e.portId, '缺少 IPv4 地址，未发送', e);
  }
  const executed = new Map(events.filter(e => e.kind === 'CONTROL').map(e => [e.data.index, e]));
  for (const [index, c] of (p.runtime?.controls || []).entries()) {
    const title = controlSummary(c);
    const cause = schedule(c, 'controls', index, title);
    if (c.when && (!cause || cause.data.dueMs > run.result.endMs)) continue;
    const event = executed.get(index);
    add(title, event ? '已执行' : '超出本轮', event, cause);
  }
  for (const [index, a] of p.actions.entries()) {
    const title = a.linkId + (a.up ? ' · 接通' : ' · 断开');
    const cause = schedule(a, 'actions', index, title);
    if (a.when && (!cause || cause.data.dueMs > run.result.endMs)) continue;
    const time = cause?.data.dueMs ?? a.tMs;
    const pos = links.findIndex(e => e.data.linkId === a.linkId && e.data.up === a.up && e.tMs === time &&
      (!p.lab || (e.parentSeq ?? null) === (cause?.seq ?? null)));
    const event = pos < 0 ? null : links.splice(pos, 1)[0];
    const state = event ? '状态已切换' : time < 0 ? '预热阶段' :
      time > run.result.endMs ? '超出本轮' : '无状态变化';
    add(title + ' · ' + time + ' ms', state, event, cause);
  }
  for (const [index, input] of (p.lab?.inputs || []).entries()) {
    if (input.when) schedule(input, 'inputs', index, input.id);
  }
  if (spec) {
    const hit = drops.find(e => e.data.reason === 'injected');
    add(spec.flowId + ' · 原报 #' + spec.ordinal + ' 第 ' + spec.fragmentIndex + ' 片 · ' +
      spec.nodeId + ' / ' + spec.portId, hit ? '该片已丢弃' : '未命中', hit);
  }
  for (const [index, f] of p.flows.entries()) {
    if (f.when) schedule(f, 'flows', index, f.id);
    const mode = f.traffic?.fault;
    if (!mode) continue;
    const direction = mode === 'first_data' ? [f.source, f.target] : [f.target, f.source];
    const title = [f.id, direction.join(' → '), tcpFaultNames[mode]].join(' · ');
    const hits = drops.filter(e => e.data.reason === 'tcp_' + mode && sends.get(e.traceId)?.flowId === f.id);
    for (const hit of hits) add(title, '原报 #' + sends.get(hit.traceId).ordinal + ' 已注入丢失', hit);
    if (!hits.length) add(title, '未命中');
  }
  return rows;
}
