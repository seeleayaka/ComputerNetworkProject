import { html, kv, table, nothing } from './ui.js';
import { instruments } from './library.js';
import { equalJSON } from './report.js';

const fieldInfo = instruments.callbackFields;

export const unitFor = key => key === 'now_ms' ? 'ms' : key === 'mtu' || key === 'original' ? 'B' :
  fieldInfo[key]?.unit === 'hop' ? '跳' : fieldInfo[key]?.unit;

export function namedField(key) {
  const unit = unitFor(key);
  return key + (unit ? ' (' + unit + ')' : '');
}

function octets(str, label) {
  const count = str.length / 2;
  return html`<details class="octets"><summary>${label}${count} B</summary>
    <pre>${str.replace(/(.{2})/g, '$1 ').trim() || '空字节串'}</pre></details>`;
}

function display(field, value) {
  if (value === undefined) return '未记录';
  if (value === null) return '无 (None)';
  if (typeof value === 'boolean') return value ? '是' : '否';
  if (Array.isArray(value) && !value.length) return '空列表';
  const info = fieldInfo[field];
  switch (info?.view) {
    case 'hex16': return '0x' + value.toString(16).padStart(4, '0');
    case 'hex-dump': return octets(value, '');
    case 'packet-list': return value.map((p, i) => octets(p, (i + 1) + ' · '));
    case 'port-lights': return value.map(port => html`<code class="port-on">${port}</code>`);
    case 'route-table': return table(['前缀', '度量 (跳)'], value.map(r => [r.prefix, r.metric]));
    case 'step-chart': return value === info.unreachable ? '16 跳 · 不可达' : value + ' 跳';
    default: return typeof value === 'object' ? JSON.stringify(value) : value;
  }
}

export function outputRows(fields, result) {
  if (result === null) return html`<p class="muted">未实现可选回调，返回 null。</p>`;
  return html`<div class="output-rows">${fields.map(key =>
    kv(fieldInfo[key]?.label || key, html`<span data-output=${key}>${display(key, result[key])}</span>`))}</div>`;
}

export function signature(spec) {
  return html`<div class="signature">
    <span>返回值</span><code>${spec.outputs.map(namedField).join(', ')}</code>
    ${spec.actions ? html`<span>可选动作</span><code>${spec.actions.join(' / ')}</code>` : nothing}
    ${spec.optional ? html`<span>可选回调</span><span>未实现时沿用标准处理</span>` : nothing}
  </div>`;
}

export function fieldComparison(expected, result, reference = '原返回') {
  const show = value => {
    if (value === undefined) return '—';
    const raw = JSON.stringify(value);
    return raw.length < 52 ? raw : html`<details><summary>展开 ${raw.length} 字符</summary>
      <pre>${JSON.stringify(value, null, 2)}</pre></details>`;
  };
  return html`<div class="field-diff">${table(['字段', reference, '本次返回'],
    [...new Set([...Object.keys(expected ?? {}), ...Object.keys(result ?? {})])].map(key => {
      const compare = result && Object.hasOwn(expected ?? {}, key);
      const changed = compare && !equalJSON(expected[key], result[key]);
      return [html`<strong class=${changed ? 'bad' : ''}>${key}</strong>
        ${compare ? html`<small>${changed ? '不同' : '一致'}</small>` : nothing}`,
        show(expected?.[key]), show(result?.[key])];
    }))}</div>`;
}
