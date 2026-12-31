import { html, kv, table, button, nothing } from './ui.js';
import { roleTitle, program, specFor } from './library.js';
import { outputRows } from './decision-fields.js';
import { labels, summary } from './report.js';
import { openCaptured } from './library-view.js';

const jump = (ui, e, title) => html`<button class="text jump" @click=${() => ui.seek(e.seq)}>
  #${e.seq} · ${title}</button>`;

export function decisionVersion(e) {
  if (e.kind === 'SWITCH') return { protocol: 'bridge', role: 'forward', callback: 'on_frame', programId: e.data.programId };
  if (e.kind === 'RIP_RX') return { protocol: 'rip', role: 'receive', callback: 'on_entry', programId: e.data.entries[0]?.programId };
  return e.data;
}

function versionInfo(run, e) {
  const { protocol, role, callback, programId } = decisionVersion(e);
  const v = program(run.project.protocols, programId) || run.project.programs?.find(p => p.id === programId);
  return html`<div class="decision-meta">
    ${kv('角色', protocol + '.' + role)}
    ${callback ? kv('回调', callback) : nothing}
    ${kv('程序', e.kind === 'PROTOCOL_OFF' ? '本机已关闭' : e.data.builtin ? '内置处理' : programId === null ? '全局关闭应答' : programId)}
    ${v ? html`<details><summary>本轮源码 · v${v.revision}</summary><pre>${v.source}</pre></details>` : nothing}
  </div>`;
}

function returned(e) {
  const d = e.data;
  if (e.kind === 'PROTOCOL_OFF') return html`<p class="bad">已关闭，未执行</p>`;
  if (e.kind === 'RIP_RX') return table(['前缀', '候选 (跳)', '动作', '理由'],
    d.entries.map(r => [r.prefix, r.candidate, r.action, r.reason]));
  if (e.kind === 'SWITCH') return outputRows(['learn', 'outputs', 'reason'], d);
  return outputRows(specFor(d).outputs, { ...d.outputs, action: d.action, reason: d.reason });
}

export function captureTools(ui, e, entry) {
  const run = ui.live;
  if (!run || !e || e.seq > run.state.seq) return nothing;
  if (e.kind === 'PROTOCOL_OFF') return nothing;
  if (e.data.builtin) return html`<small>内置处理没有可提取的 Python 程序。</small>`;
  if (!run.result.sourceDigests) return html`<small>在“实验编排”的“时序与故障”开启“记录协议输入”后重新运行，可复测此类调用。</small>`;
  if (run.unverified) return html`<small>请连接服务重新核验此回放。</small>`;
  const rip = e.kind === 'RIP_RX';
  const rows = rip ? e.data.entries : [e.data];
  return html`<div class="capture-tools">${rows.map((row, i) =>
    entry !== undefined && entry !== i ? nothing : row.programId && row.inputs ? html`<button ?disabled=${!!ui.session.active}
      @click=${() => openCaptured(ui, e, rip ? i : undefined)}>
      ${rip ? '#' + i + ' · ' + row.prefix + ' ' : ''}带入独立测试</button>` :
      html`<small>此项没有实际程序调用</small>`)}</div>`;
}

export function decisionDetail(ui, e) {
  const { protocol, role } = decisionVersion(e);
  return html`<h3>${roleTitle(protocol, role)}</h3>
    ${versionInfo(ui.run, e)}${returned(e)}${captureTools(ui, e)}`;
}

function observed(ui, run, e) {
  const { counts, frames, advertisements } = run.state;
  const after = e ? run.history(e.traceId).filter(item => item.seq > e.seq) : [];
  const amount = (kind, label, n, unit) =>
    kv(label + ' ' + kind, html`<span data-counter=${kind}>${n}</span> ${unit}`);
  return html`<section class="observed">
    <h3>截至当前事件 · 全网</h3>
    ${amount('TX', '发出', frames.TX, '帧')}
    ${amount('RX', '收到', frames.RX, '帧')}
    ${amount('DELIVER', '交付', counts.delivered, '份')}
    ${frames.WIRE_DROP ? amount('WIRE_DROP', '线上丢失', frames.WIRE_DROP, '帧') : nothing}
    ${advertisements.RIP_TX || advertisements.RIP_RX ? kv('RIP 通告收 / 发',
      advertisements.RIP_RX + ' / ' + advertisements.RIP_TX + ' 条') : nothing}
    ${e ? html`<div class="observed-list">
      <div class="section-title"><strong>同次通信的后续事件</strong>
        <button class="text" @click=${() => ui.focusTrace(e.traceId)}>全部</button></div>
      ${after.length ? after.slice(-10).map(item => html`<button class="event-link" title=${summary(item)}
        @click=${() => ui.seek(item.seq)}><span>#${item.seq} · ${labels[item.kind]}</span><small>${item.tMs} ms</small></button>`)
        : html`<small>游标尚未经过后续事件</small>`}
    </div>` : nothing}
  </section>`;
}

export function decisionReadout(ui) {
  const run = ui.live, e = run.decision;
  const prev = run.stepDecision(-1), next = run.stepDecision(1);
  const label = e && decisionVersion(e);
  return html`<section class="decision" data-seq=${e?.seq ?? 0}>
    <div class="readout-title"><strong>${e ? roleTitle(label.protocol, label.role) : '程序决策'}</strong>
      <div class="row">
        ${button('StepBack', '上一条决策', () => ui.seek(prev.seq), '', !prev)}
        ${button('StepForward', '下一条决策', () => ui.seek(next.seq), '', !next)}
      </div>
    </div>
    ${e ? html`<div class="decision-at">${jump(ui, e, e.nodeId + (e.portId ? ' · ' + e.portId : ''))}
      <small>${e.tMs} ms</small></div>${versionInfo(run, e)}` : html`<p class="muted">当前通信还没有决策记录。</p>`}
  </section>
  <section class="returned">
    <div class="readout-title"><strong>返回值</strong>
      ${e ? html`<small>${e.kind} · #${e.seq}</small>` : nothing}</div>
    ${e ? html`${returned(e)}${captureTools(ui, e)}` : html`<p class="muted">可单步回放或跳到下一条决策。</p>`}
  </section>
  ${observed(ui, run, e)}`;
}
