import { html, svg, icon, table, showDialog, nothing } from './ui.js';
import { statuses, labels } from './report.js';
import { trafficRows } from './datagrams.js';
import { nativeRun, taskCounts, taskMetrics, arpReceipt } from './task.js';
import { metrics } from './timeline.js';
import { echoStatus, dnsStatus, service } from './traffic.js';

// Keep the first stroke visible underneath the two interrupted strokes.
const series = [
  ['sent', '发送', '#878787', 4, 'none'],
  ['delivered', '交付', '#161616', 2.8, '10 6'],
  ['lost', '判失', '#393939', 3, '1 6'],
];

export function packetRows(run) {
  return [...run.state.packets.values()].map(p => {
    const events = run.history(p.traceId);
    const current = events.at(-1);
    const terminal = events.find(e => e.kind === 'DELIVER' || e.kind === 'LOST');
    const split = events.find(e => e.kind === 'SPLIT');
    const drop = events.find(e => e.kind === 'WIRE_DROP' || e.kind === 'DROP');
    const merged = events.find(e => e.kind === 'REASSEMBLED');
    const end = run.atEnd && run.result.metrics.packets.find(row => row.traceId === p.traceId);
    return { ...p, current, terminal, split, drop, merged, path: end ? end.path : null,
      traffic: run.events[p.seq - 1].data.traffic, echo: echoStatus(events, run.atEnd), dns: dnsStatus(events, run.atEnd),
      latency: terminal?.kind === 'DELIVER' ? terminal.tMs - p.sentMs : null };
  });
}

function chart(rows, now) {
  const mx = t => 20 + (t / Math.max(1, now)) * 740;
  const my = count => 116 - count * 102 / Math.max(1, rows.length);
  function line(key) {
    const points = key === 'sent' ? rows.map(p => p.sentMs) :
      rows.filter(p => p.status === key).map(p => p.doneMs).sort((a, b) => a - b);
    return 'M20,116' + points.map((t, i) => `H${mx(t)}V${my(i + 1)}`).join('') + 'H760';
  }
  return html`<div class="trend">
    <div class="row"><strong>累计原报</strong>${series.map(([, name, color, width, dash]) =>
      html`<span><svg class="sample" viewBox="0 0 32 10" aria-hidden="true">
        <path d="M2 5H30" stroke=${color} stroke-width=${width} stroke-dasharray=${dash} stroke-linecap="round"/>
      </svg>${name}</span>`)}</div>
    <svg viewBox="0 0 790 142" role="img" aria-label="截至游标的发送、交付与判失累计曲线">
      <path d="M20 14H760M20 65H760M20 116H760" fill="none" stroke="#dedede" stroke-dasharray="4 4"/>
      ${series.map(([key, name, color, width, dash]) => svg`<path data-series=${key} d=${line(key)}
        stroke=${color} stroke-width=${width} stroke-dasharray=${dash} stroke-linecap="round" fill="none">
        <title>${name}</title></path>`)}
      <g font-size="12" fill="#5a5a5a">
        <text x="0" y="18">${rows.length}</text><text x="10" y="135">0 ms</text>
        <text x="760" y="135" text-anchor="end">${now} ms</text>
      </g>
    </svg>
  </div>`;
}

function latencyChart(rows, now) {
  const completed = rows.filter(row => row.latency !== null);
  if (!completed.length) return nothing;
  const max = Math.max(...completed.map(row => row.latency));
  const last = new Map();
  const x = row => 42 + row.sentMs * 710 / Math.max(1, now);
  const y = row => 116 - row.latency * 102 / Math.max(1, max);
  const segments = [];
  for (const p of completed) {
    const prior = last.get(p.flowId);
    if (prior && prior.ordinal + 1 === p.ordinal) segments.push([prior, p]);
    last.set(p.flowId, p);
  }
  return html`<div class="trend">
    <div class="row"><strong>交付时延 (ms)</strong><span>按原报发送时刻排列</span></div>
    <svg viewBox="0 0 790 142" role="img" aria-label="截至游标的原报交付时延">
      <path d="M42 14H752M42 65H752M42 116H752" fill="none" stroke="#dedede" stroke-dasharray="4 4"/>
      ${segments.map(([a, b]) => svg`<line x1=${x(a)} x2=${x(b)} y1=${y(a)} y2=${y(b)} stroke="#787878" stroke-width="2"/>`)}
      ${completed.map(p => svg`<circle data-latency=${p.latency} cx=${x(p)} cy=${y(p)} r="4" fill="#242424">
        <title>${p.flowId} #${p.ordinal} · ${p.latency} ms</title></circle>`)}
      <g font-size="12" fill="#5a5a5a">
        <text x="37" y="18" text-anchor="end">${max}</text><text x="33" y="135">0 ms</text>
        <text x="752" y="135" text-anchor="end">${now} ms</text>
      </g>
    </svg>
  </div>`;
}

function taskTable(run, jump) {
  const inputs = run.events.slice(0, run.state.seq).filter(e => e.kind === 'LAB_INPUT');
  if (!inputs.length) return nothing;
  return html`<h3>端口输入与结果</h3>
    ${table(['输入', '开始 ms', '发送端口', '发出', '接收', '交付端口', '局部丢弃'], inputs.map(e => {
      const events = run.history(e.traceId);
      const rows = kind => events.filter(v => v.kind === kind);
      const drops = events.filter(v => ['DROP', 'WIRE_DROP'].includes(v.kind));
      const results = e.data.body.kind === 'arp' ?
        rows('ARP').filter(v => arpReceipt(e, v)) : rows('LAB_OUTPUT');
      const item = e.data.inputId + ' · ' + e.data.ordinal;
      return [jump(e, item), e.tMs, e.nodeId + ' / ' + e.portId, rows('TX').length, rows('RX').length,
        results.length ? results.map(v => jump(v, v.nodeId + ' / ' + v.portId)) : '—',
        drops.length ? jump(drops[0], drops.length + ' · ' + drops[0].data.reason) : '—'];
    }))}`;
}

function ipv4Table(rows, jump) {
  return html`
    <small>截至当前游标。每跳分别计数，每个分片计一次，字节数包含 IP 首部。透明交接未经过物理链路。</small>
    ${table(['出口', '承载', '数据报', '其中分片', '总计 B', '首条 ms', '最近 ms'], rows.map(r =>
      [r.port, r.transparent ? '透明交接' : '线路', r.count, r.fragments, r.bytes,
        jump(r.first, r.first.tMs), jump(r.last, r.last.tMs)]))}`;
}

export async function packets(ui) {
  const run = ui.run;
  if (!run) return;
  ui.pause();
  ui.draw();
  const rows = packetRows(run);
  const native = nativeRun(run.project);
  const traffic = trafficRows(run);
  let expanded = false;
  const choice = await showDialog((native ? '任务统计' : '逐包记录') + ' · #' + run.state.seq + ' · ' + run.state.tMs + ' ms', (done, refresh) => {
    const jump = (e, label) => e ? html`<button class="seq-link" title="#${e.seq} · ${labels[e.kind]}"
      @click=${() => done(e)}>${label ?? '#' + e.seq}</button>` : '—';
    return html`<small class="mono">${run.result.build} · ${run.runId}</small>
      ${native ? metrics(taskCounts(run), taskMetrics(run.project)) : metrics(run.state.counts)}
      ${taskTable(run, jump)}
      ${traffic.length ? html`<button class="text" aria-expanded=${expanded}
        @click=${() => { expanded = !expanded; refresh(); }}>
        ${icon(expanded ? 'ChevronDown' : 'ChevronRight')}IPv4 出口流量 · ${traffic.length} 个出口</button>` : nothing}
      ${expanded ? ipv4Table(traffic, jump) : nothing}
      ${!run.project.flows.length ? nothing : html`
      ${rows.length ? html`<div class="packet-trends">${chart(rows, run.state.tMs)}
        ${latencyChart(rows, run.state.tMs)}</div>` : html`<p class="muted">游标前尚未发出原报。</p>`}
      <p class="muted">${run.atEnd ? '路径来自本轮逐包统计。' : '仅列出已发生的记录，完整路径在终点显示。'}
        局部丢弃不代表原报判失。点击序号查看对应事件。</p>
      ${rows.length ? table(['流 · 序号', '发送 ms', '当前状态', '终态 ms', '时延 ms', '分片', '重组', '首次局部丢弃 ms', '最终原因', '终点路径', '业务', '回显 / DNS', 'RTT ms'],
        rows.map(p => [
          jump(p.current, p.flowId + ' · ' + p.ordinal), jump(run.events[p.seq - 1], p.sentMs), statuses[p.status],
          jump(p.terminal, p.doneMs), p.latency, p.split ? jump(p.split, p.fragments + ' 片') : '—',
          jump(p.merged), jump(p.drop, p.drop?.tMs), p.reason, p.path?.join(' → '),
          service(p.traffic), p.echo?.label ?? p.dns?.label, p.echo?.rttMs ?? p.dns?.rttMs,
        ])) : nothing}`}
      <h3>在途帧 · ${run.state.flights.size}</h3>
      <div class="tags">${[...run.state.flights.values()].map(e => jump(e,
        `#${e.seq} · ${e.data.from.nodeId} → ${e.data.to.nodeId} · ${e.data.frameBytes} B`))}</div>`;
  }, done => html`<button @click=${() => done(null)}>${icon('X')}关闭窗口</button>`, 'packet-dialog');
  if (!choice || ui.run !== run) return;
  ui.setView('protocol');
  ui.focusTrace(choice.traceId);
  ui.seek(choice.seq);
}
