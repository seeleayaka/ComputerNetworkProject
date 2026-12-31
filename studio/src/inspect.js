import { controlSummary } from './runtime-model.js';
import { renameWorkspace } from './workspace-model.js';
import { preview, clearPreview } from './topology-select.js';
import { html, icon, toast, button, field, toggle, select, optionGroups, kv, deviceIcon, nothing, detail, showDialog } from './ui.js';
import { types, slots, bound, localBound, bind, users, byId, portAt, addPort, endpoint, linkAt, ends, same, renameNode, templates } from './project.js';
import { editCode, versionName } from './editor.js';
import { slotRole } from './library.js';
import { deviceScope, portScope } from './scope.js';
import { inScope, names, layerNames, lowerOnly } from './lab-model.js';
import { actionEditor, deviceActions, linkActions } from './quick.js';
import { stateTables } from './device-tables.js';
import { roleButton } from './role-view.js';
import { attach } from './canvas.js';
import { labels, summary } from './report.js';

function pendingSlot(ui, node) {
  const pending = ui.savedSlot;
  if (ui.old || pending?.draft !== ui.draft.data || pending.nodeId !== node.id) return nothing;
  const v = byId(ui.data.programs, pending.id);
  const apply = () => ui.edit(p => {
    for (const id of pending.targets) bind(p, id, v.id);
  }, () => { ui.savedSlot = null; });
  return html`<div class="staged-version">
    <p>已保存 ${v.id}，尚未应用。</p>
    <small>${v.slot} · ${pending.targets.join('、')}</small>
    <div class="row wrap">
      <button ?disabled=${!!ui.session.active} @click=${() => ui.testRole(node,
        { protocol: v.slot, role: slotRole[v.slot], v, effective: { id: v.id } })}>测试新版本</button>
      <button ?disabled=${!!ui.session.active} @click=${apply}>应用到所选设备</button>
    </div>
  </div>`;
}

function program(ui, node) {
  const p = ui.data, slot = slots[node.type], v = localBound(p, node);
  if (node.protocolRoles?.[slot]?.[slotRole[slot]] !== undefined) return nothing;
  const active = bound(p, node);
  if (active?.protocol) return html`<section>
    <div class="section-title"><h3>${icon('Code2')}全局程序</h3><code>${slot}.${slotRole[slot]}</code></div>
    <strong>${versionName(active)}</strong>
    <p class="muted">${v ? '单机版本 ' + v.id + ' 已保留，撤回全局选择后恢复。' : '此设备使用协议库中的版本。'}</p>
    ${ui.old ? nothing : html`<button @click=${() => ui.openLibrary(slot, slotRole[slot])}>${icon('BookOpen')}打开协议库</button>`}
    <details class="source"><summary>查看源码 · ${active.id}</summary><pre>${active.source}</pre></details>
  </section>`;
  const options = (p.programs || []).filter(item => item.slot === slot).map(item =>
    [item.id, versionName(item) + ' · ' + item.id]);
  if (!v || v.slot !== slot) options.unshift(['', '请选择兼容版本']);
  const builtins = templates.filter(t => t.slot === slot && !p.programs?.some(a => a.slot === slot && a.source === t.source));
  const templatesList = builtins.map(t => ['@' + t.id, '内置 · ' + t.name]);
  const refs = v ? users(p, v.id) : [];
  return html`<section>
    <div class="section-title"><h3>${icon('Code2')}Python 程序</h3><code class="tag">${slot}</code></div>
    ${pendingSlot(ui, node)}
    ${select('绑定版本', v?.slot === slot ? v.id : '', optionGroups(options, templatesList), id => {
      if (id) ui.edit(q => bind(q, node.id, id.startsWith('@') ? byId(templates, id.slice(1)) : id));
    }, 'wide-input', ui.old)}
    <p class="muted">引用设备 · ${refs.map(n => n.id).join('、') || '无'}</p>
    ${!ui.old ? html`<div class="row wrap code-actions">
      <button class="soft" @click=${() => editCode(ui, node.id)}>${icon('PencilLine', 14)}仅修改本设备</button>
      <button ?disabled=${!v} @click=${() => editCode(ui, node.id, true)}>更新共享模板</button>
    </div>` : nothing}
    ${v ? html`<details class="source"><summary>查看源码 · ${v.id}</summary><pre>${v.source}</pre></details>` : nothing}
  </section>`;
}

function portFields(ui, node, port, names = '') {
  const resolved = ui.live?.state.nodes[node.id].ports[port.id] ?? ui.plan?.nodes[node.id]?.ports[port.id];
  const change = key => value => ui.edit(p => {
    portAt(p, { nodeId: node.id, portId: port.id })[key] = value;
  });
  const input = (label, key, opts = {}) => field(names + label, port[key], change(key),
    { placeholder: key === 'mac' ? String(resolved?.mac ?? '自动') : '未设置', ...opts });
  const scope = portScope(ui.data, node, port);
  if (!Object.values(scope).some(Boolean)) return nothing;
  if (ui.old) return html`${scope.mtu ? kv('出口 MTU', port.mtu + ' B') : nothing}
    ${['ip', 'bits', 'mac', 'gateway'].map(k => scope[k === 'bits' ? 'ip' : k] && resolved?.[k] != null ? kv(k.toUpperCase(), resolved[k]) : nothing)}`;
  return html`<div class="fields">
    ${scope.mtu ? input('出口 MTU', 'mtu', { min: 68, max: 1500, unit: 'B', required: true }) : nothing}
    ${scope.ip ? input('前缀长度', 'bits', { min: 0, max: 32 }) : nothing}
    ${scope.ip ? html`<div class="span">${input('IPv4 地址', 'ip')}</div>` : nothing}
    ${scope.gateway ? html`<div class="span">${input('默认网关', 'gateway')}</div>` : nothing}
    ${scope.mac ? html`<div class="span">${input('MAC 地址', 'mac')}</div>` : nothing}
  </div>`;
}

function ports(ui, n) {
  const p = ui.data;
  const active = byId(n.ports, ui.port) || n.ports[0];
  const end = active && { nodeId: n.id, portId: active.id };
  const cable = active && linkAt(p, end);
  const add = medium => {
    ui.edit(q => { ui.port = addPort(byId(q.nodes, n.id), medium, q.settings.dropOnce); });
  };
  return html`<section><div class="section-title"><h3>端口 · ${n.ports.length}</h3>
    ${n.type !== 'host' && !ui.old ? html`<div class="row">
      <button class="text" @click=${() => add('ethernet')}>+ ETH</button>
      ${n.type === 'router' ? html`<button class="text" @click=${() => add('ppp')}>+ PPP</button>` : nothing}</div>` : nothing}
  </div><div class="port-list">${n.ports.map(port => {
    const address = { nodeId: n.id, portId: port.id };
    const link = linkAt(p, address);
    const status = ui.live?.state.nodes[n.id].ports[port.id]?.up ?? ui.plan?.nodes[n.id]?.ports[port.id]?.up ?? link?.up;
    const show = e => preview(e.currentTarget, link ? ends(link).map(end => end.nodeId) : [n.id], link?.id);
    const state = !link ? '空闲' : status ? '接通' : '断开';
    return html`<button class="port ${active === port ? 'active' : ''}" title="${port.medium} · ${state}" aria-pressed=${active === port}
      @pointerenter=${show} @pointerleave=${clearPreview} @focus=${show} @blur=${clearPreview}
      @click=${() => { ui.port = port.id; ui.draw(); }}>
      <i class="dot ${!link ? '' : status ? 'ok' : 'bad'}"></i>${port.id}</button>`;
  })}</div>
  ${active ? html`<div class="row port-meta">
    <small>${active.medium.toUpperCase()}</small>
    ${cable ? html`<button class="text" @click=${() => ui.selectLink(cable.id)}>
      → ${endpoint(ends(cable).find(e => !same(e, end)) || cable.a)}</button>` :
      !ui.old ? html`<button class="text" @click=${() => attach(ui, end)}>连接此口</button>` : '空闲'}
    ${n.type !== 'host' && !ui.old ? button('Trash2', '删除端口 ' + active.id, () => ui.remove({ port: end }), 'right') : nothing}
  </div>${portFields(ui, n, active)}` : html`<small>尚无端口</small>`}
  </section>`;
}

function currentEvent(ui) {
  const event = ui.live?.current;
  if (!event) return nothing;
  return html`<section class="current-event">
    <div class="section-title"><h3>#${event.seq} · ${labels[event.kind]}</h3>
      <button class="text" @click=${() => ui.setView('protocol')}>详情 ${icon('ArrowRight', 14)}</button></div>
    <p>${summary(event)}</p><small>${event.nodeId || event.data.linkId} ${event.portId} · ${event.traceId}</small>
  </section>`;
}

function nodePanel(ui, node) {
  if (!ui.old && ui.quick?.from === node.id) return actionEditor(ui, node);
  const state = ui.live?.state.nodes[node.id];
  const p = ui.data;
  const active = ui.live?.project ?? p;
  const protocols = active.lab ? deviceScope(active, node).ids.map(id => names[id]) : [];
  const tables = state ? stateTables(state, node.type, ui.live.project) : [];
  return html`<section class="selection">
    <div class="row">${deviceIcon(node.type, 43)}<div class="grow">
      <h2>${node.id}</h2><small>${types[node.type]} · ${node.ports.length} 个端口</small></div>
      ${!ui.old ? button('PencilLine', '修改设备编号', async () => {
        const id = await showDialog('修改设备编号', html`<p class="muted">以字母开头，支持字母、数字、下划线和连字符，最多 32 个字符。</p>
          ${field('设备编号', node.id)}`, done => html`<button class="primary" @click=${() => done(document.querySelector('#modal input').value)}>确定</button>`);
        if (id !== null) {
          try {
            const workspace = renameWorkspace(ui.draft.workspace, node.id, id, renameNode);
            ui.edit(p => renameNode(p, node.id, id), () => { ui.selected = [id]; }, workspace);
          } catch (error) { toast(error.message, true); }
        }
      }) : nothing}
      ${button('X', '取消选择', () => ui.clear())}
    </div>
    ${ui.live ? Array.from(ui.live.state.controls.values()).filter(e => e.nodeId === node.id).map(e =>
      html`<button class="text bad" @click=${() => ui.seek(e.seq)}>#${e.seq} · ${controlSummary(e.data.command)}</button>`) : nothing}
    ${deviceActions(ui, node)}
    ${protocols?.length ? html`<small>${protocols.join(' / ')}</small>` : nothing}
    ${roleButton(ui, node)}
    ${node.vlan && inScope(p, 'vlan') ? html`<div>${node.ports.map(p => {
      const config = node.vlan.ports[p.id];
      return kv(p.id + (config.mode === 'trunk' ? ' 中继' : ' 接入'), 'VLAN ' + config.vlans.join(', '));
    })}</div>` : nothing}
  </section>
  ${tables.length ? html`<section><div class="section-title"><h3>当前状态</h3>
    ${node.type === 'router' && inScope(active, 'ipv4') && active.nodes.some(n => n.type === 'router' && n.id !== node.id)
      ? html`<button class="text" @click=${() => {
        ui.pause();
        const other = active.nodes.find(n => n.type === 'router' && n.id !== node.id);
        const devices = [node.id, other.id];
        ui.meter = { ...ui.meter, multi: true, devices, tables: new Map(devices.map(id => [id, 'routes'])),
          prefix: '', page: 0, focusId: '' };
        ui.setView('layers');
      }}>对比路由表</button>` : nothing}
    <button class="text" @click=${() => detail(node.id + ' · #' + ui.live.state.seq, tables, 'wide')}>展开</button>
    </div>${tables}</section>` : nothing}
  ${ports(ui, node)}
  ${slots[node.type] && inScope(p, slots[node.type]) ? html`<details class="legacy-binding" ?open=${!bound(p, node) || !ui.old && ui.savedSlot?.draft === p && ui.savedSlot.nodeId === node.id}>
    <summary>设备程序绑定</summary>${program(ui, node)}</details>` : nothing}
  ${currentEvent(ui)}`;
}

function linkPanel(ui, link) {
  const p = ui.data, current = ui.live?.state.links[link.id];
  const set = k => v => ui.edit(q => { byId(q.links, link.id)[k] = v; });
  return html`<section>
    <div class="section-title"><h2>${icon('Cable')}${link.id}</h2>${button('X', '取消选择', () => ui.clear())}</div>
    <p>${endpoint(link.a)} ↔ ${endpoint(link.b)}</p>
    ${current ? kv('游标处', (current.up ? '接通' : '断开') + ' · 代际 ' + current.epoch) : nothing}
    ${ui.old ? kv('速率 / 时延', link.rateKbps + ' kbit/s · ' + link.delayMs + ' ms') : html`
      <div class="fields">
        ${field('速率 (kbit/s)', link.rateKbps, set('rateKbps'), { min: 1, max: 100000, required: true })}
        ${field('时延 (ms)', link.delayMs, set('delayMs'), { min: 0, max: 1000, required: true })}
      </div>
      ${toggle('初始接通', link.up, set('up'))}
      <div class="row wrap">
        ${linkActions(ui, link)}
        <button @click=${() => ui.remove({ linkId: link.id })}>${icon('Unplug')}移除链路</button>
      </div>`}
  </section>${currentEvent(ui)}
  ${ends(link).map((end, i) => {
    const port = portAt(p, end);
    if (!port) return html`<section class="bad">${endpoint(end)} 不存在</section>`;
    return html`<section>
      <h3>${endpoint(end)} → ${ends(link)[1 - i].nodeId}</h3>
      ${!portScope(p, byId(p.nodes, end.nodeId), port).mtu ? nothing : ui.old ? kv('出口 MTU', port.mtu + ' B') : field(end.nodeId + ' 出口 MTU', port.mtu,
        v => ui.edit(q => { portAt(q, end).mtu = v; }), { min: 68, max: 1500, required: true, unit: 'B' })}
      <button class="text" @click=${() => { ui.select(end.nodeId); ui.port = end.portId; ui.draw(); }}>查看设备 ${icon('ArrowRight', 14)}</button>
    </section>`;
  })}`;
}

function overview(ui) {
  const p = ui.data;
  return html`<section>
    <h3>工程概览</h3>
    <div class="stats">${[['设备', p.nodes.length], ['链路', p.links.length], ['实验输入', [...p.flows, ...(p.lab?.inputs || [])].reduce((n, f) => n + f.count, 0)]].map(([name, count]) =>
      html`<div><b>${count}</b><small>${name}</small></div>`)}</div>
    ${p.lab ? kv(layerNames[p.lab.layer], names[p.lab.goal] || '自选协议') : nothing}
    ${inScope(p, 'rip') ? kv('RIP 周期', p.settings.periodMs + ' ms') : nothing}
    ${lowerOnly(p) ? nothing : kv('预热时长', p.settings.warmupMs + ' ms')}
    ${inScope(p, 'arp') ? kv('ARP', p.settings.coldArp ? '冷启动' : '预热') : nothing}
  </section>
  ${currentEvent(ui)}
  ${p.nodes.length ? html`<section>
    <h3>设备列表</h3>${p.nodes.map(n => html`<button class="row-link" @click=${() => ui.select(n.id)}>
      ${deviceIcon(n.type, 26)}${n.id}<small>${types[n.type]}</small>${icon('ChevronRight', 14)}</button>`)}
  </section>` : html`<section class="guide"><h3>实验步骤</h3>
    ${[['搭建拓扑', '放置设备，连接端口。'], ['安排实验', '点主机发送数据，或进入实验编排。'], ['运行与回放', '审阅源码后运行，逐条查看事件。']].map(([name, text], i) =>
      html`<div class="guide-item"><b>${i + 1}</b><div><strong>${name}</strong><p>${text}</p></div></div>`)}
  </section>`}`;
}

export function inspector(ui) {
  const p = ui.data, node = byId(p.nodes, ui.selected[0]), link = byId(p.links, ui.link);
  const many = ui.selected.length > 1;
  return html`<aside class="inspector ${ui.panel === 'right' ? 'visible' : ''}">
    <div class="side-heading"><h3>${icon('Settings2')}${node || link ? '属性检查' : '实验信息'}</h3>
      ${!ui.old && !ui.draft.trusted ? html`<button class="text" @click=${() => ui.trust()}>${icon('ShieldQuestion', 14)}审阅源码</button>` : nothing}
      ${button('X', '收起属性栏', () => ui.setPanel(''))}</div>
    <div class="scroll" id="inspector">
      ${many ? html`<section><h3>已选 ${ui.selected.length} 台设备</h3>
        <p>${ui.selected.join('、')}</p>
        <button @click=${() => ui.clear()}>取消选择</button>
        ${!ui.old ? html`<button @click=${() => ui.deleteSelection()}>删除所选</button>` : nothing}</section>` :
        node ? nodePanel(ui, node) : link ? linkPanel(ui, link) : overview(ui)}
    </div>
  </aside>`;
}
