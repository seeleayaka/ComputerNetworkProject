import { html, icon, nothing, select, optionGroups, showDialog, toast, field, toggle } from './ui.js';
import { deviceParameters, countParameters } from './device-parameters.js';
import { byId } from './project.js';
import { roleEntries, roleNames, roleTitle, titles, templatesFor, useTemplate, program, selectedId } from './library.js';
import { capabilities, setRole, sourceFor, supportsRole } from './roles.js';
import { deviceScope, clearVisibleRoles } from './scope.js';
import { roleSettings } from './extension-setup.js';

const inherit = '@inherit', off = '@off';
const asId = value => value === inherit ? undefined : value === off ? null : value;
const asValue = id => id === undefined ? inherit : id === null ? off : id;
const descriptions = {
  line: '按实际打包的电平样值编解码。内置直通。使用曼彻斯特编码时，应在对端选择匹配的解码器。',
  dns: '本机仿真的 A 记录查询与应答。发起端还负责核对返回的域名和事务 ID。',
  ethernet: '封装与接收以太网帧。', ppp: '处理路由器间的点到点帧。',
  bridge: '学习源 MAC 地址并选择交换出口。', arp: '查询下一跳地址或应答邻居。',
  ipv4: '处理数据报、分片和重组。', udp: '编码或接收 UDP 数据报。',
  icmp: '主机可改写回显请求与应答，流上关闭应答后不会调用应答程序。差错报文使用发送和接收角色。', rip: '控制路由通告与逐项选路。',
};

export function sourceText({ origin, id }) {
  if (origin === '内置') return '内置处理';
  if (id === null) return origin === '本机' ? '本机已关闭' : '全局静默';
  return origin + ' · ' + (id || '未绑定');
}

function state(node, protocol) {
  const ids = Object.values(node.protocolRoles?.[protocol] ?? {});
  if (!ids.length) return '继承';
  const count = ids.filter(v => v === null).length;
  if (count === capabilities[node.type][protocol].length) return '已关闭';
  return count ? count + ' 项关闭' : ids.length + ' 项指定';
}

function advanced(protocol, node, settings, refresh, readonly) {
  if (protocol !== 'rip' && protocol !== 'arp') return nothing;
  const rip = protocol === 'rip';
  const ports = node.ports.filter(p => p.medium === (rip ? 'ppp' : 'ethernet')).map(p => p.id);
  const changed = rip ? settings.periodMs !== 2000 : !settings.coldArp;
  const apply = v => { Object.assign(settings, v); refresh(); };
  return html`<div class="protocol-settings">
    <small>${rip ? 'PPP 接口' : '以太网接口'} · ${ports.join('、') || '暂无'}</small>
    <details>
      <summary>高级配置${changed ? ' · 已修改 1 项' : ''}</summary>
      <p class="muted">${rip ? '更新周期作用于本次实验的全部路由器。' :
        '设置本次实验的初始 ARP 缓存。重新运行时作用于全网。'}</p>
      ${readonly ? html`<span>${rip ? settings.periodMs + ' ms' : settings.coldArp ? '从空缓存开始' : '运行前预热'}</span>` :
        html`${rip ? field('RIP 更新周期', settings.periodMs, periodMs => apply({ periodMs }),
          { min: 1000, max: 4000, required: true, unit: 'ms' }) :
          toggle('从空缓存开始', settings.coldArp, coldArp => apply({ coldArp }))}
        ${!rip && !settings.coldArp ? html`<small>请在编排的实验准备中设置至少 1650 ms 的预热时长。</small>` : nothing}
        <button class="text" ?disabled=${!changed}
          @click=${() => apply(rip ? { periodMs: 2000 } : { coldArp: true })}>${icon('RotateCcw', 14)}恢复本项默认值</button>`}
    </details>
  </div>`;
}

// Stage the entire batch locally. Cancel has no side effects, Apply is one undo step.
export async function configureGroup(ui, protocol, nodes) {
  const project = ui.draft.data;
  if (ui.old || ui.session.active) return;
  ui.pause();
  const possible = [...new Set(nodes.flatMap(n => capabilities[n.type][protocol] ?? []))];
  if (!possible.length) return;
  const versions = project.protocols?.programs.filter(v => v.protocol === protocol) ?? [];
  const selected = new Set();
  let role = possible[0], value = inherit;
  const ok = await showDialog(titles[protocol] + ' · 批量配置', (done, refresh) => {
    const eligible = nodes.filter(n => supportsRole(n, protocol, role));
    return html`<div class="stack">
      <label class="field">角色${select('批量角色', role, possible.map(key => [key, roleNames[key]]), key => {
        role = key;
        selected.clear();
        refresh();
      })}</label>
      <label class="field">应用设置${select('批量设置', value, optionGroups([[inherit, '继承'], [off, '模拟停用']],
        versions.map(v => [v.id, v.name + ' · ' + v.id])), key => { value = key; refresh(); })}</label>
      <div class="section-title"><h3>选择设备</h3>
        <button class="text" @click=${() => {
          if (selected.size === eligible.length) selected.clear();
          else for (const n of eligible) selected.add(n.id);
          refresh();
        }}>${selected.size === eligible.length ? '取消全选' : '全选'}</button></div>
      ${eligible.map(n => html`<div class="row">
        ${toggle(n.id, selected.has(n.id), yes => {
          if (yes) selected.add(n.id); else selected.delete(n.id);
          refresh();
        })}
        <small class="right">${sourceText(sourceFor(project, n, protocol, role))}</small>
      </div>`)}
      <small>只更改勾选设备的这个角色。可一次撤销。</small>
    </div>`;
  }, (done, back) => html`<button @click=${back}>取消</button>
    <button class="primary" ?disabled=${!selected.size} @click=${() => done(true)}>应用到 ${selected.size} 台设备</button>`);
  if (!ok || project !== ui.draft.data || ui.session.active || ui.old) return;
  ui.edit(p => {
    for (const id of selected) setRole(byId(p.nodes, id), protocol, role, asId(value));
  }, () => toast('已更新 ' + selected.size + ' 台设备的' + roleTitle(protocol, role) + '设置'));
}

export async function configureRoles(ui, original, initial) {
  ui.pause();
  const project = ui.data, node = structuredClone(original);
  const settings = { ...project.settings };
  const globalChange = () => settings.periodMs !== project.settings.periodMs || settings.coldArp !== project.settings.coldArp;
  const localLibrary = { programs: project.programs, protocols: structuredClone(project.protocols) };
  const { groups, keys, custom, ids } = deviceScope(project, node);
  if (!ids.length) return toast('此设备没有本次选配的协议');
  const count = () => [...roleEntries(node.protocolRoles), ...roleEntries(node.extensionRoles)]
    .filter(v => ids.includes(v.protocol)).length;
  let protocol = [initial, project.lab?.goal, ...ids.filter(k => node.protocolRoles?.[k]), ...ids]
    .find(k => ids.includes(k));
  const readonly = ui.old || !!ui.session.active;
  const parameters = deviceParameters(project, node, ui.session.workspace, readonly);
  const result = await showDialog(node.id + ' · 本机协议', (done, refresh) => {
    const programs = (localLibrary.protocols?.programs ?? []).filter(v => v.protocol === protocol);
    const versions = programs.map(v => [v.id, v.name, 'v' + v.revision + ' · ' + v.id]);
    const roles = groups[protocol];
    const current = byId(custom, protocol);
    const set = (targets, value) => {
      for (const role of targets) {
        const id = value === '@copy' ? useTemplate(localLibrary, templatesFor(protocol), protocol, role, false) : asId(value);
        setRole(node, protocol, role, id);
      }
      refresh();
    };
    return html`<div class="role-layout">
      <nav aria-label="适用协议">${keys.map(key => html`<button data-group=${key}
        aria-pressed=${key === protocol} @click=${() => { protocol = key; refresh(); }}>
        <span>${titles[key]}</span><small>${state(node, key)}</small></button>`)}
        ${custom.map(x => html`<button data-group=${x.id} aria-pressed=${protocol === x.id}
          @click=${() => { protocol = x.id; refresh(); }}>
          <span>${x.name}</span><small>${node.extensionRoles?.[x.id] ? '已指定' :
            node.vlan?.protocol === x.id ? '已启用' : x.lower === 'bridge' ? '未启用' : '继承'}</small></button>`)}
      </nav>
      ${current ? roleSettings(current, node, readonly, refresh) : html`<section class="role-settings">
        <div class="section-title wrap"><h3>${titles[protocol]}</h3>
          <div class="row">
            <button ?disabled=${readonly} @click=${() => set(roles, inherit)}>整组继承</button>
            <button ?disabled=${readonly} @click=${() => set(roles, off)}>整组关闭</button>
          </div></div>
        <p class="muted">${descriptions[protocol]}</p>
        ${parameters.render(protocol, settings, refresh) ?? advanced(protocol, node, settings, refresh, readonly)}
        ${roles.map(role => {
          const local = node.protocolRoles?.[protocol]?.[role];
          const inherited = sourceFor(project, node, protocol, role, true);
          const effective = sourceFor(project, node, protocol, role);
          const template = templatesFor(protocol);
          const example = program(template, selectedId(template, protocol, role));
          const copy = example && !programs.some(v => v.source === example.source) ?
            [['@copy', '复制模板到本机', example.id]] : [];
          const v = byId(programs, effective.id) || byId(project.programs, effective.id);
          return html`<div class="role-row" data-role=${role}>
            <div class="role-label"><strong>${roleNames[role]}</strong><small>${role}</small></div>
            <div>
              ${select(roleTitle(protocol, role), asValue(local),
                optionGroups([[inherit, '继承', sourceText(inherited)], [off, '关闭', '本机不执行此角色']], versions, copy),
                value => set([role], value), 'wide-input', readonly)}
              <small class=${local === null ? 'bad' : ''}>${sourceText(effective)}
                ${local !== undefined ? '　继承时使用' + sourceText(inherited) : ''}</small>
              ${v ? html`<details class="source"><summary>查看源码 · ${v.id}</summary><pre>${v.source}</pre></details>` : nothing}
            </div>
            ${!readonly && (v || effective.origin === '内置') ? html`<button class="test-role"
              aria-label=${roleTitle(protocol, role) + ' 独立测试'} @click=${() => done({ protocol, role, v, effective })}>
              ${icon('FlaskConical', 14)}${v ? '独立测试' : '试验标准模板'}</button>` : nothing}
          </div>`;
        })}
        <p class="muted">${versions.length ? '各角色独立选择。继承优先使用全局版本，保留旧设备绑定。' :
          '选择“复制模板到本机”可查看源码并按角色启用，不改变全局选择。'}</p>
        ${readonly ? nothing : html`<small>独立测试只带走所选版本，未应用的设置不写入工程。</small>`}
      </section>`}
    </div>`;
  }, (done, back, refresh) => html`
    ${readonly ? html`<span class="muted push">只读查看</span>` : html`
      <button class="text push" @click=${() => { clearVisibleRoles(node, ids); refresh(); }}>${project.lab ? '本次选配角色全部继承' : '本机角色全部继承'}</button>
      <small role="status">${count()} 项角色 · ${parameters.count()} 项本机参数</small>`}
    <button @click=${back}>${readonly ? '返回' : '取消'}</button>
    ${readonly ? nothing : html`<button class="primary" @click=${() => done(true)}>${globalChange() ? '应用本机与全网设置' : '应用到本机'}</button>`}`, 'wide role-dialog');
  if (!result || readonly || ui.data !== project || ui.session.active) return;
  if (result !== true) return ui.testRole(node, result);
  ui.edit(q => {
    if (globalChange()) q.settings = settings;
    parameters.apply(q);
    const target = byId(q.nodes, node.id);
    const selected = new Set(roleEntries(node.protocolRoles).map(v => v.id));
    const added = localLibrary.protocols?.programs.filter(v => selected.has(v.id) && !program(q.protocols, v.id)) || [];
    if (added.length) {
      if (q.protocols) q.protocols.programs.push(...added);
      else q.protocols = { ...localLibrary.protocols, programs: added };
    }
    if (node.protocolRoles) target.protocolRoles = node.protocolRoles;
    else delete target.protocolRoles;
    for (const key of ['extensionRoles', 'vlan']) {
      if (node[key]) target[key] = node[key];
      else delete target[key];
    }
  }, () => toast(globalChange() ? '本机与全网设置已应用，可用 Ctrl Z 撤销' : '已更新 ' + node.id + ' 的协议选择，可用 Ctrl Z 撤销'));
}

export function roleButton(ui, node) {
  const { ids } = deviceScope(ui.data, node);
  if (!ids.length) return nothing;
  const local = [...roleEntries(node.protocolRoles), ...roleEntries(node.extensionRoles)].filter(v => ids.includes(v.protocol));
  const params = countParameters(ui.data.runtime?.devices?.[node.id]);
  return html`<button class="full role-open" aria-label="本机协议" @click=${() => configureRoles(ui, node)}>
    ${icon('Layers3')}本机协议<small class="right">${local.length + params ? local.length + params + ' 项自定' : '全部继承'}</small>
    ${icon('ChevronRight', 14)}</button>`;
}
