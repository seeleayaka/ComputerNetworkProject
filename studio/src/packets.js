import { html, svg, icon, table, showDialog, nothing } from './ui.js';
import { statuses, labels } from './report.js';
import { metrics } from './timeline.js';

const series = [['sent', '发送', '#242426'], ['delivered', '交付', '#626367'], ['lost', '判失', '#ba3021']];

export function packetRows(run) {
  return [...run.state.packets.values()].map(p => {
    const events = run.history(p.traceId);
    const current = events.at(-1);
    const terminal = events.find(e => e.kind === 'DELIVER' || e.kind === 'LOST');
    const split = events.find(e => e.kind === 'SPLIT');
    const drop = events.find(e => e.kind === 'WIRE_DROP' || e.kind === 'DROP');
    const merged = events.find(e => e.kind === 'REASSEMBLED');
    const end = run.atEnd && run.result.metrics.packets.find(row => row.traceId === p.traceId);
    return { ...p, current, terminal, split, drop, merged, path: end ? end.path : null };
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
    <div class="row"><strong>累计原报</strong>${series.map(([, name, color]) =>
      html`<span style="color:${color}"><i></i>${name}</span>`)}</div>
    <svg viewBox="0 0 790 142" role="img" aria-label="截至游标的发送、交付与判失累计曲线">
      <path d="M20 14H760M20 65H760M20 116H760" fill="none" stroke="#dedee1" stroke-dasharray="4 4"/>
      ${series.map(([key, , color]) => svg`<path d=${line(key)} stroke=${color} stroke-width="2" fill="none"/>`)}
      <g font-size="12" fill="#585a60">
        <text x="0" y="18">${rows.length}</text><text x="10" y="135">0 ms</text>
        <text x="760" y="135" text-anchor="end">${now} ms</text>
      </g>
    </svg>
  </div>`;
}

export async function packets(ui) {
  const run = ui.run;
  if (!run) return;
  ui.pause();
  ui.draw();
  const rows = packetRows(run);
  const choice = await showDialog('逐包记录 · #' + run.state.seq + ' · ' + run.state.tMs + ' ms', done => {
    const jump = (e, label) => e ? html`<button class="seq-link" title="#${e.seq} · ${labels[e.kind]}"
      @click=${() => done(e)}>${label ?? '#' + e.seq}</button>` : '—';
    return html`<small class="mono">${run.result.build} · ${run.runId}</small>
      ${metrics(run.state.counts)}
      ${rows.length ? chart(rows, run.state.tMs) : html`<p class="muted">游标前尚未发出原报。</p>`}
      <p class="muted">${run.atEnd ? '路径来自本轮逐包统计。' : '仅列出已发生的记录，完整路径在终点显示。'}
        局部丢弃不代表原报判失。点击序号查看对应事件。</p>
      ${rows.length ? table(['流 · 序号', '发送 ms', '当前状态', '终态 ms', '分片', '重组', '首次局部丢弃 ms', '最终原因', '终点路径'],
        rows.map(p => [
          jump(p.current, p.flowId + ' · ' + p.ordinal), jump(run.events[p.seq - 1], p.sentMs), statuses[p.status],
          jump(p.terminal, p.doneMs), p.split ? jump(p.split, p.fragments + ' 片') : '—',
          jump(p.merged), jump(p.drop, p.drop?.tMs), p.reason, p.path?.join(' → '),
        ])) : nothing}
      <h3>在途帧 · ${run.state.flights.size}</h3>
      <div class="tags">${[...run.state.flights.values()].map(e => jump(e,
        `#${e.seq} · ${e.data.from.nodeId} → ${e.data.to.nodeId} · ${e.data.frameBytes} B`))}</div>`;
  }, done => html`<button @click=${() => done(null)}>${icon('X')}关闭窗口</button>`, 'packet-dialog');
  if (!choice || ui.run !== run) return;
  ui.setView('protocol');
  ui.focusTrace(choice.traceId);
  ui.seek(choice.seq);
}
