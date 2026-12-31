import { html, nothing, svg } from './ui.js';
import { signalBits } from './layers.js';

export function waveform(step, inputs, result, seq, start = 0) {
  if (step.protocol !== 'line') return nothing;
  const send = step.role === 'send';
  const raw = send ? result?.raw : inputs?.raw;
  const payload = send ? inputs?.payload : result?.payload;
  if (raw == null) return html`<p class="muted">本次未产生电平样值。</p>`;
  const bits = signalBits(raw, start, 32);
  if (!bits) return html`<small>无电平样值</small>`;
  const size = bits.length, stepX = 448 / size, height = b => b === '1' ? 13 : 55;
  const path = [...bits].map((b, i) => (i ? 'V' : 'M23 ') + height(b) + 'H' + (23 + (i + 1) * stepX)).join('');
  return html`<figure class="signal" data-sample=${seq ?? nothing}>
    <figcaption>数字电平 · ${step.direct ? '端口直接给定' : send ? '编码输出' : '解码输入'}${seq ? ' #' + seq : ''}
      <small>${start ? '按发送进度 ' + (start + 1) + '–' + (start + size) : '前 ' + size} / ${raw.length * 4} 个样值</small></figcaption>
    <svg viewBox="0 0 480 80" role="img" aria-label=${'电平样值 ' + bits}>
      <text x="2" y="17">1</text><text x="2" y="59">0</text>
      ${[...bits].map((b, i) => svg`<path stroke="#dfdfdf" d=${'M' + (23 + stepX * i) + ' 7v54'}/>
        <text x=${23 + stepX * (i + .5)} y="76" text-anchor="middle">${b}</text>`)}
      <path d=${path} stroke="currentColor" fill="none" stroke-width="2.2"/>
    </svg>
    <small>${send ? '输入比特' : '还原比特'}${start ? '（开头）' : ''}　<code>${payload == null ? '无' : signalBits(payload, 0, 32) || '空字节串'}${payload?.length > 8 ? '…' : ''}</code></small>
  </figure>`;
}
