import { html, icon, nothing, select, showDialog, toast } from './ui.js';
import { byId } from './project.js';
import { roleEntries, roleNames, roleTitle, titles, templatesFor, useTemplate, program, selectedId } from './library.js';
import { capabilities, setRole, sourceFor } from './roles.js';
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

export async function configureRoles(ui, original, initial) {
  ui.pause();
  const project = ui.data, node = structuredClone(original);
  const localLibrary = { programs: project.programs, protocols: structuredClone(project.protocols) };
  const { groups, keys, custom, ids } = deviceScope(project, node);
  if (!ids.length) return toast('此设备没有本次选配的协议');
  const count = () => [...roleEntries(node.protocolRoles), ...roleEntries(node.extensionRoles)]
    .filter(v => ids.includes(v.protocol)).length;
  let protocol = [initial, project.lab?.goal, ...ids.filter(k => node.protocolRoles?.[k]), ...ids]
    .find(k => ids.includes(k));
  const readonly = ui.old || !!ui.session.active;
  const result = await showDialog(node.id + ' · 本机协议', (done, refresh) => {
    const programs = (localLibrary.protocols?.programs ?? []).filter(v => v.protocol === protocol);
    const versions = programs.map(v => [v.id, v.name + ' · v' + v.revision + ' · ' + v.id]);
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
        ${roles.map(role => {
          const local = node.protocolRoles?.[protocol]?.[role];
          const inherited = sourceFor(project, node, protocol, role, true);
          const effective = sourceFor(project, node, protocol, role);
          const template = templatesFor(protocol);
          const example = program(template, selectedId(template, protocol, role));
          const copy = example && !programs.some(v => v.source === example.source) ?
            [['@copy', '复制模板到本机 · ' + example.id]] : [];
          const v = byId(programs, effective.id) || byId(project.programs, effective.id);
          return html`<div class="role-row" data-role=${role}>
            <div class="role-label"><strong>${roleNames[role]}</strong><small>${role}</small></div>
            <div>
              ${select(roleTitle(protocol, role), asValue(local),
                [[inherit, '继承 · ' + sourceText(inherited)], [off, '关闭 · 不执行'], ...versions, ...copy],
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
      <button class="text push" @click=${() => { clearVisibleRoles(node, ids); refresh(); }}>${project.lab ? '本次选配全部继承' : '本机全部继承'}</button>
      <small role="status">${count()} 项本机选择</small>`}
    <button @click=${back}>${readonly ? '返回' : '取消'}</button>
    ${readonly ? nothing : html`<button class="primary" @click=${() => done(true)}>应用到本机</button>`}`, 'wide role-dialog');
  if (!result || readonly || ui.data !== project || ui.session.active) return;
  if (result !== true) return ui.testRole(node, result);
  ui.edit(q => {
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
  }, () => toast('已更新 ' + node.id + ' 的协议选择，可用 Ctrl Z 撤销'));
}

export function roleButton(ui, node) {
  const { ids } = deviceScope(ui.data, node);
  if (!ids.length) return nothing;
  const local = [...roleEntries(node.protocolRoles), ...roleEntries(node.extensionRoles)].filter(v => ids.includes(v.protocol));
  return html`<button class="full role-open" aria-label="本机协议" @click=${() => configureRoles(ui, node)}>
    ${icon('Layers3')}本机协议<small class="right">${local.length ? local.length + ' 项自定' : '全部继承'}</small>
    ${icon('ChevronRight', 14)}</button>
    ${ui.live ? html`<button class="full" @click=${() => ui.openMeter(node.id)}>
      ${icon('Activity')}本机分层仪表</button>` : nothing}`;
}
