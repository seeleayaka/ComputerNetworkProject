import { html, nothing, icon, select, table } from './ui.js';
import { differences, firstDifference, pairPackets, statuses, summary } from './report.js';
import { Replay } from './replay.js';
import { compareTimeline, metricNames } from './timeline.js';
import { byId } from './project.js';
import { sentHeader, switchInput } from './trace.js';

function show(value) {
  if (value === undefined) return '—';
  if (value?.fragmentIndex && value.flowId) {
    return `${value.flowId} #${value.ordinal} · ${value.nodeId} / ${value.portId} · 丢弃第 ${value.fragmentIndex} 片`;
  }
  if (value?.linkId && value.tMs != null && typeof value.up === 'boolean') {
    return `${value.linkId} · ${value.tMs} ms ${value.up ? '接通' : '断开'}`;
  }
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (text.length < 70) return text;
  return html`<details><summary>展开内容</summary><pre>${text}</pre></details>`;
}

const headline = (run, name) => html`<div class="comparison-head"><h3>${name}
  <span class="tag">${run.result.build}</span></h3><small>${run.runId}</small></div>`;

function summaryRows(a, b) {
  const stats = Object.entries(metricNames);
  return table(['实验', ...stats.map(([, name]) => name)], [a, b].map((run, i) => [
    headline(run, i ? '本轮' : '基线'),
    ...stats.map(([key]) => {
      const amount = run.result.metrics[key];
      const change = amount - a.result.metrics[key];
      return html`<b>${amount}</b>${change ? html`<small>（${change > 0 ? '+' : ''}${change}）</small>` : nothing}`;
    }),
  ]));
}

function route(path, other) {
  return html`<div class="route-path" aria-label="路径 ${path.join(' → ')}">
    ${path.map((node, i) => html`${i ? icon('ArrowRight', 14) : nothing}
      <span class=${other && !other.path.includes(node) ? 'distinct' : ''}>${node}</span>`)}
  </div>`;
}

function comparePacket(run, packet, other) {
  if (!packet) return '本轮无对应原报';
  const history = run.traces.get(packet.traceId);
  const switches = history.filter(e => {
    if (e.kind !== 'SWITCH') return false;
    const tx = switchInput(run.events, e);
    return tx?.data.medium === 'ethernet' && sentHeader(tx)?.protocol === 17;
  });
  const groups = new Map();
  for (const e of switches) {
    const key = `${e.nodeId} · ${summary(e)}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(e);
  }
  const drops = history.filter(e => e.kind === 'DROP' || e.kind === 'WIRE_DROP');
  const answers = history.filter(e => e.kind === 'PROTOCOL' && e.data.callback === 'on_request');
  return html`<div class="packet-detail">
    <div class="section-title">
      <strong class=${packet.status === 'lost' ? 'bad' : ''}>${statuses[packet.status]}</strong>
      <small>${packet.fragments ? '生成 ' + packet.fragments + ' 片' : '未分片'}</small>
    </div>
    ${route(packet.path, other)}
    <p>发送 ${packet.sentMs} ms · ${packet.status === 'lost' ? '判失' : '交付'} ${packet.doneMs} ms</p>
    ${answers.map(e => html`<p>#${e.seq} · ${e.nodeId} · ${e.data.programId ?? '关闭应答'} · ${e.data.action} · ${e.data.reason}</p>`)}
    ${[...groups].map(([key, entries]) => entries.length > 1 ?
      html`<details><summary>UDP · ${key}（${entries.length} 帧）</summary>
        ${entries.map(e => html`<p>#${e.seq} · ${e.tMs} ms · ${summary(e)}</p>`)}</details>` :
      html`<p>UDP · ${key}</p>`)}
    ${drops.map(e => html`<p class="bad">#${e.seq} ${e.tMs} ms · ${e.nodeId} · ${e.data.reason}</p>`)}
  </div>`;
}

function routeChanges(run) {
  return run.events.filter(e => e.seq <= run.state.seq && e.kind === 'ROUTE' &&
    (e.data.before?.metric !== e.data.after?.metric || e.data.before?.via !== e.data.after?.via ||
      e.data.before?.portId !== e.data.after?.portId));
}

function compact(run, packet, draw) {
  const events = routeChanges(run);
  return html`<div>
    ${compareTimeline(run, draw)}
    ${packet ? html`<div class="row wrap">
      ${run.traces.get(packet.traceId).filter(e => ['SEND', 'SPLIT', 'REASSEMBLED', 'DELIVER', 'LOST', 'WIRE_DROP'].includes(e.kind))
        .map(e => html`<button class="seq-link" @click=${() => { run.seek(e.seq); draw(); }}>#${e.seq} ${e.kind}</button>`)}
    </div>` : nothing}
    <details><summary>游标前的选路变化 · ${events.length}</summary>
      ${events.map(e => html`<button class="change" @click=${() => { run.seek(e.seq); draw(); }}>
        ${e.tMs} ms · ${e.nodeId} · ${e.data.prefix} · ${e.data.after?.via || '—'} / ${e.data.after?.metric ?? '—'}</button>`)}
    </details>
  </div>`;
}

export function compare(ui) {
  const a = ui.baseline, current = ui.run;
  if (!a || !current || current === ui.pinnedRun) {
    return html`<div class="empty-center">${icon('GitCompareArrows', 36)}
      <h2>${a ? '已固定基线' : '比较两次实验'}</h2>
      <p>${a ? '返回拓扑，修改一个变量并重新运行。' : '先将一次成功运行固定为基线，再做对照实验。'}</p>
      ${!a && current ? html`<button @click=${() => ui.pin()}>${icon('Pin')}固定当前轮</button>` :
        html`<button @click=${() => ui.setView('topology')}>返回拓扑</button>`}
      ${a ? headline(a, '基线') : nothing}
    </div>`;
  }
  if (ui.comparison?.current !== current || ui.comparison?.a !== a) {
    const b = new Replay(current.project, current.message);
    const packets = pairPackets(a, b);
    const changed = packets.find(({ pair: [l, r] }) => !l || !r || l.status !== r.status || l.fragments !== r.fragments ||
      l.reason !== r.reason || l.path.join('/') !== r.path.join('/'));
    ui.comparison = { current, a, b, packets, delta: differences(a.project, b.project),
      first: firstDifference(a, b), key: (changed || packets[0])?.key };
  }
  const data = ui.comparison;
  const { b, packets, delta, first } = data;
  const pair = packets.find(row => row.key === data.key)?.pair ?? [];
  const flows = [a, b].map((run, i) => byId(run.project.flows, pair[i]?.flowId));
  return html`<div class="scroll details comparison">
    <section>
      <div class="section-title"><h2>整轮对比</h2><span class="tag">${first}</span></div>
      <div class="run-totals">${summaryRows(a, b)}</div>
    </section>
    <section><h3>输入差异 · ${delta.length} 项</h3>
      ${delta.length ? table(['字段', '基线', '本轮'], delta.map(([path, l, r]) => [path, show(l), show(r)])) :
        html`<p class="muted">仿真配置相同，已忽略画布坐标。</p>`}
    </section>
    ${packets.length ? html`<section><div class="section-title"><h3>逐包对比</h3>
      ${select('比较原报', data.key, packets.map(row => [row.key, row.key]),
        key => { data.key = key; ui.draw(); })}</div>
      ${JSON.stringify(flows[0]) !== JSON.stringify(flows[1]) ?
        html`<p class="warning">两轮的发包设置不同，请结合上方输入差异解读。</p>` : nothing}
      <div class="pair">${[a, b].map((r, i) => html`<div><h4>${i ? '本轮' : '基线'}</h4>
        ${comparePacket(r, pair[i], pair[1 - i])}</div>`)}</div>
    </section>` : nothing}
    <section><h3>独立回放 · 基线与本轮</h3>
      <div class="pair cursors">${[a, b].map((r, i) => compact(r, pair[i], () => ui.draw()))}</div>
    </section>
    <section><h3>逐包结果</h3>
      ${table(['流 · 序号', '基线', '本轮'], packets.map(({ key, pair }) => [
        html`<button class="text" @click=${() => { data.key = key; ui.draw(); }}>${key}</button>`,
        ...pair.map(p => p ? `${statuses[p.status]} · ${p.fragments} 片 · ${p.reason || p.doneMs + ' ms'}` : '—'),
      ]))}
    </section>
  </div>`;
}
