import { html, nothing, live, icon } from './ui.js';
import { waveform } from './waveform.js';
import { inputLabel, outputRows, fieldComparison } from './decision-fields.js';
import { hexView } from './extension-model.js';

function inputs(ui, update) {
  const { steps } = ui.chain, first = steps[0];
  const args = first.fields;
  function input(step, key, title = inputLabel(key), parent) {
    const field = step.fields[parent || key];
    const val = parent ? JSON.parse(field.text)[key] : field.text;
    const change = e => {
      const value = e.target.value;
      if (parent) {
        const detail = JSON.parse(field.text);
        detail[key] = value;
        // Store an incomplete TTL as a string until the user finishes typing.
        if (/^\d+$/.test(value)) detail[key] = Number(value);
        field.text = JSON.stringify(detail, null, 2);
      } else field.text = value;
      if (key === 'payload' && args.header && /^(?:[a-f0-9]{2})*$/i.test(value)) {
        const h = JSON.parse(args.header.text);
        h.len = value.length / 2 + 20;
        args.header.text = JSON.stringify(h, null, 2);
      }
      update(ui);
    };
    return html`<label class="field">${title}
      ${key === 'payload' ? html`<textarea aria-label=${key} rows=${val.length > 80 ? 5 : 2} spellcheck="false"
        .value=${live(val)} @input=${change}></textarea>` :
        html`<input aria-label=${key} spellcheck="false" .value=${live(String(val))} @input=${change}>`}
    </label>`;
  }
  return html`<fieldset class="trial-form" ?disabled=${!!ui.session.active}>
    <h3>本端输入</h3>
    ${args.header ? input(first, 'ttl', '生存时间 TTL', 'header') : nothing}
    ${Object.keys(args).filter(k => !['header', 'payload', 'now_ms'].includes(k)).map(k => input(first, k))}
    ${args.payload ? input(first, 'payload', '载荷（十六进制）') : nothing}
    ${steps[1].fields.answer_ip ? input(steps[1], 'answer_ip', '对端应答地址') : nothing}
    <small>只运行本层。调整输入后重新运行，预期保持不变。</small>
  </fieldset>`;
}

function packets(d) {
  const rows = d.result?.steps;
  if (!rows) return html`<p class="muted">运行后查看两端传递的字节。</p>`;
  const sent = rows.flatMap((r, i) => {
    if (r.status !== 'completed') return [];
    const blocks = r.result?.packets ?? (r.result?.raw != null ? [r.result.raw] : []);
    return blocks.map((hex, j) => ({ i, j, n: blocks.length, hex }));
  });
  if (!sent.length) return html`<p>本次没有发出报文。</p>`;
  return html`${waveform(d.steps[0], rows[0].inputs, rows[0].result)}
    ${sent.map(({ i, j, n, hex }) => html`<div class="peer-packet">
      <small>${i === 0 ? '本端发出' : d.steps[i].role === 'forward' ? '转发后' : '对端发出'}
        ${n > 1 ? ' · 第 ' + (j + 1) + ' 片' : ''} · ${hex.length / 2} B</small>
      <pre data-peer-hex>${hexView(hex)}</pre>
    </div>`)}`;
}

function received(d) {
  const rows = d.result?.steps, last = rows?.at(-1);
  if (!last) return html`<p class="muted">这里会显示接收结果和预期差异。</p>`;
  const differences = rows.flatMap((row, i) => {
    if (row.status === 'blocked') return [html`<p class="bad">第 ${i + 1} 步受阻，${row.blockedBy} 未提供 ${row.blockedField}。</p>`];
    if (row.status === 'skipped') return [html`<p>第 ${i + 1} 步没有实现对应处理。</p>`];
    if (!row.differences?.length) return [];
    return [html`<details open><summary class="bad">第 ${i + 1} 步与预期不同</summary>
      ${fieldComparison(d.result.input.steps[i].expect, row.result, '预期')}</details>`];
  });
  return html`${last.status === 'completed' ? outputRows(Object.keys(last.result), last.result) : nothing}
    ${differences.length ? differences : rows.some(r => r.differences != null) ?
      html`<p class="row">${icon('Check')}与预期一致</p>` : html`<p>未设置预期</p>`}`;
}

export function peerView(ui, update, meter) {
  const d = ui.chain;
  return html`<div class="peer-work scroll">
    ${inputs(ui, update)}
    <section><h3>实际传递的报文</h3>${packets(d)}</section>
    <section data-peer-out><h3>${d.steps.at(-1).callback === 'on_response' ? '本端收到的应答' : '对端输出'}</h3>
      ${received(d)}${meter}</section>
  </div>`;
}
