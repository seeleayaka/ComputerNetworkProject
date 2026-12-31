import { html, table, nothing } from './ui.js';
import { inScope } from './lab-model.js';

const observedTime = ms => ms < 0 ? html`<span title="相对实验起点，负数表示预热阶段">${ms} <small>预热</small></span>` : ms;
const tables = [
  ['fdb', 'MAC 地址表', ['MAC 地址', '端口', '学习 ms'], r => [r.mac, r.vlan ? r.portId + ' · VLAN ' + r.vlan : r.portId, observedTime(r.learnedMs)]],
  ['arp', 'ARP 缓存', ['IPv4', 'MAC', '端口', '到期 ms'], r => [r.ip, r.mac, r.portId, r.expiresMs]],
  ['routes', '路由表', ['前缀', '度量', '下一跳', '端口', '更新 ms'],
    r => [r.prefix, r.metric, r.direct ? '直连' : r.via, r.portId, observedTime(r.updatedMs)]],
  ['reassembly', '重组表', ['标识', '源 → 目的', '协议', '载荷区间', '到期 ms'],
    r => [r.ident, r.src + ' → ' + r.dst, r.protocol, JSON.stringify(r.ranges), r.expiresMs]],
];
const visible = { host: ['arp', 'reassembly'], router: ['routes', 'arp'], switch: ['fdb'] };
const owners = { arp: 'arp', reassembly: 'ipv4', routes: 'ipv4', fdb: 'bridge' };

export function currentTables(state, type, project) {
  if (!state) return [];
  return tables.filter(([key]) => (!project || inScope(project, owners[key])) &&
    (visible[type].includes(key) || state[key].length));
}

export function stateTables(state, type, project, only = '', prefix = '') {
  if (!state) return nothing;
  const selected = currentTables(state, type, project).filter(([key]) => !only || key === only);
  if (only && !selected.length) return html`<p>当前游标下暂无该表记录。</p>`;
  return selected.map(([key, name, headings, row]) => {
    const filtered = key === 'routes' && prefix;
    const rows = filtered ? state[key].filter(r => r.prefix === prefix) : state[key];
    return html`<div class="state-table" data-table=${key}><h4>${name}<small>${rows.length}</small></h4>
      ${rows.length ? table(headings, rows.map(row)) :
        html`<small>${filtered ? '当前无此前缀的路由' : '当前无记录'}</small>`}
    </div>`;
  });
}
