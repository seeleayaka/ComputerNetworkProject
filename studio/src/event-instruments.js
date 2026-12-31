// Event instruments consume recorded rows only. A cursor or pinned sample
// is a hard upper bound, including for related output and state changes.
import { html, nothing, svg } from './ui.js';
import { signalBits } from './layers.js';
import { labels } from './report.js';
import { lineSample, sampleStart } from './readings.js';
import { fragmentRanges } from './series.js';
import { waveform } from './waveform.js';

const tableNames = { fdb: 'MAC 转发表', arp: 'ARP 缓存', routes: '路由表', reassembly: '重组队列' };
const headings = { mac: 'MAC', portId: '端口', ip: '地址', vlan: 'VLAN', prefix: '前缀', learnedMs: '学习时间',
  updatedMs: '更新时间', metric: '度量', via: '下一跳', direct: '直连', ident: '标识', ranges: '片段' };
const text = v => typeof v === 'object' ? JSON.stringify(v) : String(v);
const source = e => '#' + e.seq + ' · ' + e.tMs + ' ms · ' + (e.nodeId ?? e.data.linkId ?? '系统');

function byteSource({ data: d }) {
  const raw = d.frameHex ?? d.headerHex ?? d.payloadHex ?? d.raw ?? d.body?.raw ?? d.body?.payload ??
    d.outputs?.raw ?? d.inputs?.raw ?? d.outputs?.payload ?? d.inputs?.payload ?? d.outputs?.hex ?? d.inputs?.hex ?? d.payload;
  return typeof raw === 'string' && /^(?:[a-f0-9]{2})+$/i.test(raw) ? raw : null;
}

function binary(e, data, mini) {
  const cols = Math.min(data.length / 2, mini ? 4 : 16);
  return html`<figure class="bit-instrument">
    <figcaption>${source(e)} · 前 ${cols} / ${data.length / 2} 字节</figcaption>
    <div>${Array.from({ length: cols }, (_, i) => html`<code>
      <small>${i * 8}–${i * 8 + 7} · 0x${data.slice(2 * i, 2 * i + 2).toUpperCase()}</small>
      <span>${signalBits(data, i * 8, 8)}</span></code>`)}</div></figure>`;
}

function sequence(rows, mini) {
  const events = rows.slice(mini ? -4 : -15);
  const actors = [...new Set(events.flatMap(e => [e.nodeId, e.data.peer?.nodeId, e.data.to?.nodeId,
    e.data.from?.nodeId]).filter(Boolean))];
  if (!actors.length) return null;
  const width = Math.max(500, actors.length * 80 + 270), h = 32 + events.length * 25;
  const x = actor => 100 + (actors.indexOf(actor) + .5) * (width - 260) / actors.length;
  return html`<figure class="sequence-instrument">
    <figcaption>交互时序 · 同一任务最近 ${events.length} 条记录</figcaption>
    <svg viewBox=${`0 0 ${width} ${h}`} role="img" aria-label="交互时序图">
      ${actors.map(id => svg`<text x=${x(id)} y="14" text-anchor="middle">${id}</text>
        <path stroke="#aaa" stroke-dasharray="3 4" d=${`M${x(id)} 21V${h}`}/>`)}
      ${events.map((e, i) => {
        const d = e.data, y = 35 + i * 25;
        const origin = d.from?.nodeId || (d.phase === 'receive' ? d.peer?.nodeId : e.nodeId);
        const peer = d.to?.nodeId || (d.phase === 'receive' ? e.nodeId : d.peer?.nodeId);
        const a = x(origin), b = x(peer), dir = a < b ? 1 : -1;
        return svg`<g><title>${source(e)} · 前因 ${e.parentSeq ?? '起点'}</title>
          <text x="0" y=${y + 4}>#${e.seq} ${e.tMs}ms</text>
          ${!origin ? nothing : peer && origin !== peer ?
            svg`<path stroke="currentColor" fill="none" d=${`M${a} ${y}H${b}l${-6 * dir} -4m0 8l${6 * dir} -4`}/>` :
            svg`<circle cx=${a} cy=${y} r="3"/>`}
          <text x=${width - 155} y=${y + 4}>${d.protocol || labels[e.kind]} · ${e.parentSeq ? '#' + e.parentSeq : '起点'}</text>
        </g>`;
      })}
    </svg></figure>`;
}

function state(e, patch, mini) {
  const id = patch.path.split('/').at(-1), rows = patch.value;
  const keys = [...new Set(rows.flatMap(r => Object.keys(r)))];
  return html`<figure class="state-instrument">
    <figcaption>${tableNames[id]} · ${source(e)} · ${rows.length} 项</figcaption>
    ${!rows.length ? html`<small>表已清空</small>` : html`<table>
      <thead><tr>${keys.map(k => html`<th>${headings[k] || k}</th>`)}</tr></thead>
      <tbody>${rows.slice(0, mini ? 2 : rows.length).map(r =>
        html`<tr>${keys.map(k => html`<td>${r[k] == null ? '—' : text(r[k])}</td>`)}</tr>`)}</tbody></table>`}
  </figure>`;
}

export function eventInstrument(ui, scope, kind, mini, fragments) {
  const run = ui.live, current = scope.event;
  const rows = scope.rows.slice(0, scope.position + 1).filter(e => e.seq <= current.seq);
  const task = rows.filter(e => e.traceId === current.traceId);
  if (kind === 'sequence') {
    const history = run.history(current.traceId).filter(e => e.seq <= current.seq);
    return sequence(history, mini);
  }
  const candidates = kind === 'state' ? rows : task;
  for (let i = candidates.length - 1; i >= 0; --i) {
    const e = candidates[i];
    if (kind === 'bits') {
      const raw = byteSource(e);
      if (raw) return binary(e, raw, mini);
    } else if (kind === 'ranges') {
      const ranges = fragmentRanges(e);
      if (ranges?.length) return fragments(e, ranges);
    } else if (kind === 'wave') {
      const s = lineSample(run, e);
      if (s) return waveform(s, s.inputs, s.result, s.event.seq,
        ui.meter.selected ? 0 : sampleStart(e, s, run.state.tMs));
    } else if (kind === 'state') {
      const patch = e.data.patch?.find(p => Array.isArray(p.value) && Object.hasOwn(tableNames, p.path.split('/').at(-1)));
      if (patch) return state(e, patch, mini);
    }
  }
  return null;
}
