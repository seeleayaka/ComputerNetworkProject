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
  if (typeof str !== 'string') return JSON.stringify(str);
  const count = str.length / 2;
  return html`<details class="octets"><summary>${label}${count} B
    <code>${str.slice(0, 16).replace(/(.{2})/g, '$1 ')}${count > 8 ? '…' : ''}</code></summary>
    <pre>${str.replace(/(.{2})/g, '$1 ').trim() || '空字节串'}</pre></details>`;
}

function display(field, value) {
  if (value === undefined) return '未记录';
  if (field === 'address' && value === null) return '无地址 (None)';
  if (value === null) return '无 (None)';
  if (value === '' && fieldInfo[field]?.view !== 'hex-dump') return '空字符串';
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

const fieldNames = {
  name: '域名', answer_ip: '应答地址', txid: '事务 ID', local_ip: '本机地址', sender_ip: '发送方地址', sender_mac: '发送方 MAC', target_ip: '查询目标',
  src_ip: '源 IP', dst_ip: '目的 IP', ingress: '入端口', egress: '出端口', ports: '可用端口',
  mtu: '出口 MTU', now_ms: '调用时刻', original: '原报字节', raw: '输入字节', payload: '载荷',
  frame: '帧信息', header: 'IPv4 首部', pieces: '已收分片', fdb: 'MAC 地址表', route: '选定路由',
  routes: '可通告路由', entry: '通告条目', current: '当前路由', neighbor_ip: '邻居地址',
  type: '类型', code: '代码', prefix: '前缀', port: '端口', direct: '直连', via: '下一跳',
  len: '总长', ident: '标识', protocol: '协议号', offset: '偏移', checksum: '校验和', ttl: 'TTL', mf: 'MF', df: 'DF',
};
export function inputLabel(name, parent) {
  // The same keys describe Ethernet addresses on a frame and IPs in a
  // datagram header (also inside a reassembly snapshot).
  if (parent === 'header' && name === 'src') return '源 IP';
  if (parent === 'header' && name === 'dst') return '目的 IP';
  return fieldNames[name] || fieldInfo[name]?.label || name;
}

function inputValue(key, value, depth = 0) {
  if (value === null || value === undefined || typeof value === 'boolean') return display(key, value);
  if (typeof value === 'string' && ['payload', 'raw', 'original'].includes(key)) return octets(value, '');
  if (Array.isArray(value)) {
    if (!value.length) return '空列表';
    if (key === 'ports') return value.join('、');
    return html`<details><summary>${value.length} 项</summary>${value.map((item, i) =>
      html`<div class="call-item"><b>#${i}</b>${inputValue('', item, depth + 1)}</div>`)}</details>`;
  }
  if (typeof value === 'object') {
    if (depth >= 3) return JSON.stringify(value);
    return html`<div class="call-struct">${Object.entries(value).map(([name, val]) =>
      html`<span><small>${inputLabel(name, key)}</small> ${inputValue(name, val, depth + 1)}</span>`)}</div>`;
  }
  if (key === 'ether_type' && Number.isInteger(value)) return display(key, value);
  if (key === 'mtu') return value + ' B';
  if (key === 'now_ms') return value + ' ms';
  return value === '' ? '空字符串' : value;
}

export function inputRows(inputs) {
  if (!inputs) return html`<p class="muted">未采集输入。请在“实验编排”的“时序与故障”开启记录后重新运行。</p>`;
  return html`<div class="call-fields">${Object.entries(inputs).map(([k, value]) =>
    kv(inputLabel(k), html`<span data-input=${k}>${inputValue(k, value)}</span>`))}</div>`;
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
