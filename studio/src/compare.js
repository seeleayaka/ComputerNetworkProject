import { fieldLabel, inputSummary } from './comparison-labels.js';
import { html, nothing, icon, select, table } from './ui.js';
import { differences, equalJSON, firstDifference, firstEventDifference, singleVariable, pairPackets, sameNetwork, ripDifference, statuses, summary } from './report.js';
import { version } from './contrast.js';
import { taskCounts, taskMetrics, nativeRun } from './task.js';
import { compareTimeline, metricNames } from './timeline.js';
import { byId } from './project.js';
import { sentHeader, switchInput } from './trace.js';
import { echoStatus, dnsStatus, direction } from './traffic.js';
import { sourceFor } from './roles.js';
import { sourceText } from './role-view.js';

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

function inputValue(p, path, value) {
  if (value && typeof value === 'object') {
    const task = inputSummary(p, path);
    if (task) return html`<details><summary>${task}</summary><pre>${JSON.stringify(value, null, 2)}</pre></details>`;
  }
  if (typeof value === 'boolean') return value ? '是' : '否';
  const local = path.match(/^\/nodes\/([^/]+)\/protocolRoles\/([^/]+)\/([^/]+)$/);
  if (local) {
    const [, nodeId, protocol, role] = local;
    const actual = sourceFor(p, byId(p.nodes, nodeId), protocol, role);
    return (value === undefined ? '继承 · ' : '') + sourceText(actual);
  }
  const role = path.startsWith('/protocols/roles/');
  if (path === '/protocols/roles/arp/responder') {
    if (value === null) return '关闭应答（null）';
    if (value === undefined) return '标准处理（省略）';
  }
  const list = role ? p.protocols?.programs : path.includes('/bindings/') ? p.programs : null;
  const v = list && byId(list, value);
  return v ? version(v) : show(value);
}

function summaryRows(ui, a, b) {
  const lab = nativeRun(a.project) || nativeRun(b.project);
  const stats = Object.entries(lab ? { ...taskMetrics(a.project), ...taskMetrics(b.project) } : metricNames);
  const values = new Map([a, b].map(r => [r, lab ? taskCounts(r, r.events.length) : r.result.metrics]));
  return table(['实验', ...stats.map(([, name]) => name)], [a, b].map((run, i) => [
    headline(run, (i ? '右侧' : '左侧') + ' · ' + ui.marked[i].name),
    ...stats.map(([key]) => {
      const measure = r => lab && !Object.hasOwn(taskMetrics(r.project), key) ? null : values.get(r)[key];
      const amount = measure(run), reference = measure(a);
      if (amount == null) return html`<span title="此轮没有对应指标">—</span>`;
      const change = reference == null ? null : amount - reference;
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

function udpSwitches(run, packet) {
  return run.traces.get(packet.traceId).filter(e => {
    if (e.kind !== 'SWITCH') return false;
    const tx = switchInput(run.events, e);
    return tx?.data.medium === 'ethernet' && sentHeader(tx)?.protocol === 17;
  });
}

function comparePacket(run, packet, other, arp) {
  if (!packet) return '本轮无对应原报';
  const history = run.traces.get(packet.traceId);
  const switches = udpSwitches(run, packet);
  const groups = new Map();
  for (const e of switches) {
    const key = `${e.nodeId} · ${summary(e)}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(e);
  }
  const drops = history.filter(e => e.kind === 'DROP' || e.kind === 'WIRE_DROP');
  const answers = history.filter(e => e.kind === 'PROTOCOL' && e.data.callback === 'on_request');
  const request = arp && history.find(e => e.kind === 'ARP' && e.data.op === 'request' && e.data.outcome === 'sent');
  const send = history.find(e => e.kind === 'SEND').data;
  const echo = echoStatus(history, true), dns = dnsStatus(history, true);
  return html`<div class="packet-detail">
    <div class="section-title">
      <strong class=${packet.status === 'lost' ? 'bad' : ''}>${statuses[packet.status]}</strong>
      <small>${packet.fragments ? '生成 ' + packet.fragments + ' 片' : '未分片'}</small>
    </div>
    ${route(packet.path, other)}
    <p>发送 ${packet.sentMs} ms · ${packet.status === 'lost' ? '判失' : '交付'} ${packet.doneMs} ms</p>
    ${request ? html`<p>#${request.seq} · ${request.nodeId} · ARP 查询 ${request.data.targetIp}</p>` : nothing}
    ${dns ? html`<p>整轮 DNS · ${dns.text}</p>` : nothing}
    ${echo ? html`<p>整轮回显 · ${echo.label}</p>` : nothing}
    ${history.filter(e => e.kind === 'SPLIT').map(split => html`<p>
      ${echo || dns || send.traffic?.kind === 'extension' ?
        direction(split.data.headerIn, send, run.project) === 'reply' ? '应答' : '请求' : ''}
      #${split.seq} · ${split.nodeId} · ${summary(split)}</p>`)}
    ${answers.map(e => html`<p>#${e.seq} · ${e.nodeId} · ${e.data.builtin ? '内置' : e.data.programId ?? '关闭应答'} · ${e.data.action} · ${e.data.reason}</p>`)}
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

function compact(run, packet, draw, open) {
  const events = routeChanges(run);
  const dns = packet && dnsStatus(run.history(packet.traceId), run.atEnd);
  const echo = packet && echoStatus(run.history(packet.traceId), run.atEnd);
  return html`<div>
    <button class="text" @click=${open}>打开此处的回放 ${icon('ArrowRight', 14)}</button>
    ${compareTimeline(run, draw)}
    ${dns ? html`<p data-dns>游标 DNS · ${dns.text}</p>` : nothing}
    ${echo ? html`<p data-echo>游标回显 · ${echo.text}</p>` : nothing}
    ${packet ? html`<div class="row wrap">
      ${run.traces.get(packet.traceId).filter(e => ['SEND', 'ECHO', 'DNS', 'SPLIT', 'REASSEMBLED', 'DELIVER', 'LOST', 'WIRE_DROP'].includes(e.kind))
        .map(e => html`<button class="seq-link" @click=${() => { run.seek(e.seq); draw(); }}>#${e.seq} ${e.kind}</button>`)}
    </div>` : nothing}
    <details><summary>游标前的选路变化 · ${events.length}</summary>
      ${events.map(e => html`<button class="change" @click=${() => { run.seek(e.seq); draw(); }}>
        ${e.tMs} ms · ${e.nodeId} · ${e.data.prefix} · ${e.data.after?.via || '—'} / ${e.data.after?.metric ?? '—'}</button>`)}
    </details>
  </div>`;
}

export function compare(ui) {
  const [left, right] = ui.marked;
  if (!left || !right) return nothing;
  const a = left.run, b = right.run;
  if (ui.comparison?.b !== b || ui.comparison.a !== a) {
    const delta = differences(a.project, b.project);
    const cross = !sameNetwork(a.project, b.project);
    const data = ui.comparison = { a, b, delta, cross };
    const packets = pairPackets(a, b);
    const paths = data.delta.map(row => row[0]);
    const outputs = (run, packet) => JSON.stringify(udpSwitches(run, packet).map(e => [e.nodeId, e.data.outputs]));
    const echo = (r, p) => echoStatus(r.traces.get(p.traceId), true)?.text ?? dnsStatus(r.traces.get(p.traceId), true)?.text;
    const changed = packets.find(({ pair: [l, r] }) => !l || !r || echo(a, l) !== echo(b, r) || l.status !== r.status || l.fragments !== r.fragments ||
      l.reason !== r.reason || l.path.join('/') !== r.path.join('/')) ||
      packets.find(({ pair: [l, r] }) => outputs(a, l) !== outputs(b, r));
    const rip = !data.cross && paths.some(path => /\/(bindings\/rip$|roles\/rip\/|protocolRoles\/rip\/)/.test(path)) && ripDifference(a, b);
    const arp = paths.some(path => path.endsWith('/bits') || path.includes('/protocolRoles/arp/') || path.startsWith('/protocols/roles/arp/'));
    const seq = firstEventDifference(a, b);
    Object.assign(data, { b, packets, rip, arp, first: firstDifference(a, b, seq), seq,
      single: singleVariable(a, b, delta), key: (changed || packets[0])?.key });
  }
  const data = ui.comparison;
  const { packets, delta, first, seq } = data;
  const locate = () => {
    for (const run of [a, b]) run.seek(seq);
    ui.draw();
    document.querySelector('.cursors')?.scrollIntoView({ block: 'nearest' });
  };
  const pair = packets.find(row => row.key === data.key)?.pair ?? [];
  const flows = [a, b].map((run, i) => byId(run.project.flows, pair[i]?.flowId));
  return html`<div class="scroll details comparison">
    <section>
      <div class="section-title"><h2>整轮对比</h2><span>${first}</span>
        ${seq === null ? nothing : html`<button class="text" aria-label="定位首个不同事件"
          @click=${locate}>${icon('ArrowRight', 15)}定位 #${seq}</button>`}
      </div>
      ${data.single ? html`<p>单变量对照 · ${fieldLabel(delta[0][0])}</p>` :
        delta.length || data.cross ? html`<p class="muted">${data.cross ? '拓扑或通信端点不同。' : ''}
        ${delta.length > 1 ? '有多项输入变化，请结合下表解读。' : '无法确认其余条件一致，仅列出已知差异。'}</p>` : nothing}
    </section>
    <section><h3>输入差异 · ${delta.length} 项</h3>
      ${delta.length ? table(['字段', '左侧', '右侧'], delta.map(([path, l, r]) =>
        [fieldLabel(path) === path ? path : html`<div>${fieldLabel(path)}</div><small>${path}</small>`, inputValue(a.project, path, l), inputValue(b.project, path, r)])) :
        html`<p class="muted">仿真配置相同，已忽略画布坐标。</p>`}
    </section>
    <section class="run-totals">${summaryRows(ui, a, b)}</section>
    ${data.rip ? html`<section><h3>RIP 接收决策 · ${data.rip[0].entry.prefix}</h3>
      ${table(['轮次', '事件', '邻居', '通告度量', '候选度量', '动作与原因'], data.rip.map(({ event, entry }, i) =>
        [i ? '右侧' : '左侧', `#${event.seq} · ${event.nodeId} · ${event.tMs} ms`, event.data.neighborIp,
          entry.advertised, entry.candidate, entry.action + ' · ' + entry.reason]))}
    </section>` : nothing}
    ${packets.length ? html`<section><div class="section-title"><h3>逐包对比</h3>
      ${select('比较原报', data.key, packets.map(row => [row.key, row.key]),
        key => { data.key = key; ui.draw(); })}</div>
      ${!equalJSON(flows[0], flows[1]) ?
        html`<p class="warning">两轮的实验输入不同，请结合上方输入差异解读。</p>` : nothing}
      <div class="pair">${[a, b].map((r, i) => html`<div><h4>${i ? '右侧' : '左侧'}</h4>
        ${comparePacket(r, pair[i], pair[1 - i], data.arp)}</div>`)}</div>
    </section>` : nothing}
    <section><h3>独立回放 · 左侧与右侧</h3>
      <div class="pair cursors">${[a, b].map((r, i) => compact(r, pair[i], () => ui.draw(), () => ui.previewRecord(ui.marked[i])))}</div>
    </section>
    ${packets.length ? html`<section><h3>逐包结果</h3>
      ${table(['流 · 序号', '左侧', '右侧'], packets.map(({ key, pair }) => [
        html`<button class="text" @click=${() => { data.key = key; ui.draw(); }}>${key}</button>`,
        ...pair.map(p => p ? `${statuses[p.status]} · ${p.fragments} 片 · ${p.reason || p.doneMs + ' ms'}` : '—'),
      ]))}
    </section>` : nothing}
  </div>`;
}
