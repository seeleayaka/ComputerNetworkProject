import { html, kv, nothing } from './ui.js';
import { transmission } from './observations.js';
import { lineSample } from './readings.js';
import { endpoint } from './project.js';

// At a decoder event, walk back to that exact receive operation. A different
// flood copy or a future decode must not supply observations for this port.
function frame(run, event) {
  let e = event;
  while (e && e.traceId === event.traceId && e.seq <= run.state.seq) {
    if (['TX', 'RX', 'WIRE_DROP'].includes(e.kind)) return e;
    if (e.kind === 'PROTOCOL' && e.data.protocol === 'line' && e.data.role === 'send') {
      return run.history(e.traceId).find(x => x.parentSeq === e.seq && x.kind === 'TX');
    }
    if (!e.parentSeq || e.parentSeq >= e.seq) return;
    e = run.events[e.parentSeq - 1];
  }
}

export function physicalView(run, event) {
  const current = frame(run, event), info = current && transmission(run, current);
  if (!info) return nothing;
  const { tx, observed, rate } = info, d = tx.data;
  const sample = lineSample(run, tx);
  const levels = sample?.result?.raw;
  const now = run.state.tMs;
  const span = Math.max(1, d.arrivalMs - tx.tMs);
  const elapsed = Math.max(0, Math.min(observed?.tMs ?? now, d.arrivalMs) - tx.tMs);
  const state = observed ? (observed.kind === 'RX' ? '接收' : '中断') :
    elapsed < d.txMs ? '发送' : '传播';
  return html`<details class="physical-facts">
    <summary>物理接口四特性 · ${state}</summary>
    <div class="row wire-progress">
      <span>${endpoint(d.from)}</span>
      <progress aria-label="按仿真时钟显示传输进度" max=${span} value=${elapsed}></progress>
      <span>${endpoint(d.to)}</span>
    </div>
    ${kv('机械 · 接口', (d.medium === 'ppp' ? '点对点串行' : '以太网') + ' · ' + d.linkId)}
    ${kv('电气 · 数字电平', levels ? '0 / 1 · ' + levels.length * 4 + ' 个样值' : '未采集')}
    ${kv('功能 · 方向', d.from.nodeId + ' 发送，' + d.to.nodeId + ' 接收')}
    ${kv('规程 · 时序', '排队 ' + d.queuedMs + '、发送 ' + d.txMs + '、传播 ' + d.delayMs + ' ms')}
    <small>${rate} kbit/s。虚拟接口采用离散电平，未模拟插针尺寸或实际电压。</small>
  </details>`;
}
