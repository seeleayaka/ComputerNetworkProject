import { button, field, html, icon, nothing, select, showDialog, toast } from './ui.js';
import { controlSummary, putCommand, explicitNetwork, runtimeOf } from './runtime-model.js';
import { deviceScope } from './scope.js';
import { inScope, names } from './lab-model.js';

const labels = { port: '端口通断', direction: '单向通断', protocol: '协议停用与恢复', arpClear: '清除 ARP 缓存' };
const changeNames = { port: ['停用端口','恢复端口'], direction: ['阻断发送','恢复发送'], protocol: ['停用协议','恢复协议'] };

function optionsFor(p, kind) {
  const choices = [];
  for (const node of p.nodes) {
    const nodeId = node.id;
    if (kind === 'protocol') {
      for (const protocol of deviceScope(p, node).ids) {
        if (protocol === 'rip' && !(p.runtime?.devices?.[nodeId]?.rip?.enabled ?? p.runtime?.ripDefaultEnabled ?? true)) continue;
        const ext = p.extensions?.find(v => v.id === protocol);
        if (ext?.lower === 'bridge' && !node.vlan) continue;
        choices.push({ nodeId, protocol, label: nodeId + ' · ' + (names[protocol] ?? protocol) });
      }
      continue;
    }
    for (const port of node.ports) {
      const portId = port.id;
      const label = nodeId + ' · ' + portId;
      if (kind === 'arpClear') {
        if (node.type !== 'switch' && port.medium === 'ethernet' && inScope(p, 'arp')) choices.push({ nodeId, portId, label });
        continue;
      }
      const link = p.links.find(l => [l.a, l.b].some(e => e.nodeId === nodeId && e.portId === portId));
      if (!link) continue;
      const peer = link.a.nodeId === nodeId && link.a.portId === portId ? link.b : link.a;
      choices.push({ nodeId, portId, ...(kind === 'direction' ? { linkId: link.id } : {}),
        label: label + (kind === 'direction' ? ' → ' : ' ↔ ') + peer.nodeId + ' · ' + peer.portId });
    }
  }
  return choices;
}

async function editCommand(ui, condition, index) {
  const p = ui.data;
  const kinds = Object.keys(labels).filter(k => ui.session.workspace?.controls?.includes(k));
  const choices = Object.fromEntries(kinds.map(k => [k, optionsFor(p, k)]));
  const available = kinds.filter(k => choices[k].length);
  if (!available.length) return toast('请先连接设备或选择本次实验的协议', true);
  const saved = p.runtime?.controls?.[index];
  let cmd = structuredClone(saved || { tMs: Math.min(500, p.lab.endMs) });
  function choose(kind, position = 0) {
    const { label, ...target } = choices[kind][position];
    const state = kind === 'protocol' ? 'enabled' : 'up';
    cmd = { kind, ...target, tMs: cmd.tMs, ...(cmd.when ? { when: cmd.when } : {}),
      ...(kind === 'arpClear' ? {} : { [state]: cmd.kind === kind && !!cmd[state] }) };
  }
  if (!saved) choose(available[0]);
  const result = await showDialog(saved ? '编辑动态操作' : '添加动态操作', (done, refresh) => {
    const targets = choices[cmd.kind] || [];
    const selected = targets.findIndex(t => t.nodeId === cmd.nodeId && t.portId === cmd.portId &&
      t.protocol === cmd.protocol && t.linkId === cmd.linkId);
    const update = fn => { fn(cmd); refresh(); };
    const state = cmd.kind === 'protocol' ? 'enabled' : 'up';
    const types = available.map(k => [k, labels[k]]);
    if (!available.includes(cmd.kind)) types.unshift([cmd.kind, '需重新选择 · ' + labels[cmd.kind]]);
    const options = targets.map((t, i) => [String(i), t.label]);
    if (selected < 0) options.unshift(['-1','目标已失效，请重新选择']);
    return html`<div class="stack">
      <label class="field">操作类型${select('操作类型', cmd.kind, types, k => {
        if (available.includes(k)) { choose(k); refresh(); }
      })}</label>
      <label class="field">操作对象${select('操作对象', selected, options, i => {
        if (+i >= 0) { choose(cmd.kind, +i); refresh(); }
      })}</label>
      ${cmd.kind === 'arpClear' ? field('指定 IPv4 地址', cmd.targetIp, v => update(c => {
        if (v) c.targetIp = v.trim(); else delete c.targetIp;
      }), { placeholder: '留空清除该端口全部条目' }) :
        select('动作结果', cmd[state], changeNames[cmd.kind].map((name, i) => [String(!!i), name]),
          value => update(c => { c[state] = value === 'true'; }))}
      ${condition(ui, cmd, update)}
      ${field(cmd.when ? '命中后延时 (ms)' : '执行时刻 (ms)', cmd.tMs, v => update(c => { c.tMs = v; }),
        { min: 0, max: p.lab.endMs, required: true })}
      ${cmd.kind === 'direction' ? html`<small>只影响该端口发出的帧，反向仍可传输。</small>` : nothing}
      ${cmd.kind === 'protocol' ? html`<small>恢复后沿用原角色和版本，不会启用已手动关闭的角色。</small>` : nothing}
    </div>`;
  }, (done, back) => html`<button @click=${back}>取消</button><button class="primary"
    @click=${() => {
      const pick = document.querySelector('#modal [aria-label="操作对象"]');
      if (pick?.value === '-1') return toast('请重新选择有效的操作对象', true);
      done(cmd);
    }}>加入时序</button>`);
  if (result && ui.data === p && !ui.old && !ui.session.active) ui.edit(q => putCommand(q, result, index));
}

export function runtimeControls(ui, condition) {
  const p = ui.data, controls = p.runtime?.controls || [];
  const canEdit = p.lab && ui.session.workspace?.controls;
  if (!canEdit && !controls.length) return nothing;
  return html`<section class="stack">
    ${controls.map((c, i) => html`<div class="row" data-control=${i}>
      <button class="row-link grow" ?disabled=${!canEdit} @click=${() => editCommand(ui, condition, i)}>
        <span>${controlSummary(c)}<small>${c.when ? c.when.event + ' 后 ' : ''}${c.tMs} ms</small></span>
      </button>${button('Trash2', '删除动态操作 ' + (i + 1), () => ui.edit(q => putCommand(q, null, i)))}
    </div>`)}
    ${canEdit ? html`<button class="full" @click=${() => editCommand(ui, condition)}
      ?disabled=${controls.length >= ui.session.workspace.limits.maxControls}>${icon('Plus')}添加动态操作</button>` : nothing}
  </section>`;
}

export function addressOptions(ui) {
  const p = ui.data;
  if (!p.lab || !ui.session.workspace || !inScope(p, 'ipv4')) return nothing;
  return html`<label class="field">地址来源${select('地址来源', explicitNetwork(p) ? 'explicit' : 'legacy',
    [['legacy','沿用原工程规则'], ['explicit','只使用已配置地址']], value => ui.edit(q => {
      runtimeOf(q).addressing = value;
      if (value === 'explicit') q.settings.coldArp = true;
    }))}</label>
    ${explicitNetwork(p) ? html`<small>从空缓存开始。缺少地址的 IP 任务会受阻，其他输入独立运行。</small>` : nothing}`;
}
