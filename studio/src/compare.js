import { html, nothing, icon, select, table } from './ui.js';
import { differences, firstDifference, pairPackets, statuses, summary } from './report.js';
import { Replay } from './replay.js';
import { compareTimeline, metrics } from './timeline.js';
import { byId } from './project.js';

function show(value) {
  if (value === undefined) return '—';
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (text.length < 70) return text;
  return html`<details><summary>展开内容</summary><pre>${text}</pre></details>`;
}

const headline = (run, name) => html`<div class="comparison-head"><h3>${name}
  <span class="tag">${run.result.build}</span></h3><small>${run.runId}</small></div>`;

function comparePacket(run, packet) {
  if (!packet) return '本轮无对应原报';
  const history = run.traces.get(packet.traceId);
  const switches = history.filter(e => {
    if (e.kind !== 'SWITCH') return false;
    const rx = run.events[e.parentSeq - 1];
    const tx = run.events[rx?.parentSeq - 1];
    return tx?.kind === 'TX' && tx.data.medium === 'ethernet' && tx.data.frameHex.slice(24, 28) === '0800' &&
      tx.data.frameHex.slice(46, 48) === '11';
  });
  const drops = history.filter(e => e.kind === 'DROP' || e.kind === 'WIRE_DROP');
  return html`<div class="packet-detail">
    <strong>${statuses[packet.status]} · ${packet.fragments} 片</strong>
    <div class="mono">${packet.path.join(' → ')}</div>
    <p>发送 ${packet.sentMs} ms · ${packet.status === 'lost' ? '判失' : '交付'} ${packet.doneMs} ms</p>
    ${switches.map(e => html`<p>UDP · ${e.nodeId} · ${summary(e)}</p>`)}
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
    ui.comparison = { current, a, b, packets, delta: differences(a.project, b.project),
      first: firstDifference(a, b), key: packets[0]?.key };
  }
  const data = ui.comparison;
  const { b, packets, delta, first } = data;
  const pair = packets.find(row => row.key === data.key)?.pair ?? [];
  const flows = [a, b].map((run, i) => byId(run.project.flows, pair[i]?.flowId));
  return html`<div class="scroll details comparison">
    <section>
      <div class="section-title"><h2>整轮对比</h2><span class="tag">${first}</span></div>
      <div class="pair">${[a, b].map((r, i) => html`<div>${headline(r, i ? '本轮' : '基线')}
        ${metrics(r.result.metrics)}</div>`)}</div>
    </section>
    <section><h3>输入差异 · ${delta.length} 项</h3>
      ${delta.length ? table(['字段', '基线', '本轮'], delta.map(([path, l, r]) => [path, show(l), show(r)])) :
        html`<p class="muted">仿真配置相同，已忽略画布坐标。</p>`}
    </section>
    ${packets.length ? html`<section><div class="section-title"><h3>按流和原报序号对齐</h3>
      ${select('比较原报', data.key, packets.map(row => [row.key, row.key]),
        key => { data.key = key; ui.draw(); })}</div>
      ${JSON.stringify(flows[0]) !== JSON.stringify(flows[1]) ?
        html`<p class="warning">两轮的发包设置不同，请结合上方输入差异解读。</p>` : nothing}
      <div class="pair">${[a, b].map((r, i) => html`<div>${comparePacket(r, pair[i])}</div>`)}</div>
    </section>` : nothing}
    <section><h3>独立回放 · 基线与本轮</h3>
      <div class="pair">${[a, b].map((r, i) => compact(r, pair[i], () => ui.draw()))}</div>
    </section>
    <section><h3>逐包结果</h3>
      ${table(['流 · 序号', '基线', '本轮'], packets.map(({ key, pair }) => [
        html`<button class="text" @click=${() => { data.key = key; ui.draw(); }}>${key}</button>`,
        ...pair.map(p => p ? `${statuses[p.status]} · ${p.fragments} 片 · ${p.reason || p.doneMs + ' ms'}` : '—'),
      ]))}
    </section>
  </div>`;
}
