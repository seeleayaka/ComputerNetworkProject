import { deploymentBar, effect } from './version-preview.js';
import templates from '../build/extensions.json' with { type: 'json' };
import { html, icon, button, field, select, nothing, toast, showDialog, confirmAction, toggle } from './ui.js';
import { byId, nextId } from './project.js';
import { editSource, versionName, review } from './editor.js';
import { Issue } from './contract.js';
import { checkVersion } from './release.js';
import { installReference } from './lab-model.js';
import { chooseGoal } from './lab-view.js';
import { api, byKey, layers, lowerChoices, extPrograms, services, stack, display, actionTitle, hexView,
  trafficFor, declaration } from './extension-model.js';
import { addExample, servicePorts, valuesForm } from './extension-setup.js';
import { trialMeter } from './signal-view.js';

const info = {
  water: '传送液位样值，按网络字节序编码并读取实际高度。',
  temperature: '发一条温度读数，再切换收发版本验证兼容性。',
  tcp: '观察握手、序号与确认号、超时重传和连接释放。',
  http: '通过 TCP 请求网页。试试改成不存在的路径。',
  mail: '在虚拟邮箱投递一封邮件，再用另一个连接取信。',
  vlan: '交换机给中继帧加标签，按 VLAN 隔离端口。',
};

const available = (p, id) => !byKey(p, id);
const versionPool = p => [...extPrograms(p), ...p.programs || [], ...p.protocols?.programs || []];
export const current = ui => {
  const s = ui.extension;
  return s?.preview && s.preview.source === ui.data.extensions ? s.preview.version : byKey(ui.data, s?.id);
};
export const extState = x => ({ id: x.id, tab: 'test', role: 'send', sendVersion: x.send, input: trafficFor(x), steps: null });
export function openDefinition(ui, x, tab = 'test', fromExperiment = false) {
  if (ui.old) ui.showDraft();
  ui.extension = { ...extState(x), tab, fromExperiment };
  ui.chainOpen = false;
  ui.setView('library');
}

export async function createDefinition(ui, initial, fromExperiment = false) {
  ui.pause();
  const p = ui.draft.data;
  const options = Object.keys(templates).filter(id => available(p, id));
  if (!options.length) return toast('本版已收录的协议均已加入，选择协议可重写实现');
  let id = initial && options.includes(initial) ? initial : options[0];
  const answer = await showDialog('从目录添加协议', (done, refresh) => html`<div class="stack ext-new">
    <label class="field">已收录协议${select('已收录协议', id, options.map(k => [k, templates[k].name]),
      v => { id = v; refresh(); })}</label>
    <small>${info[id]}${templates[templates[id].lower] ? ' 会一并加入所需的下层参考程序。' : ''}</small>
    <div>${layers[templates[id].layer]} · ${templates[id].lower} · ${id}</div>
  </div>`, (done, back) => html`<button @click=${back}>取消</button>
    <button class="primary" @click=${() => done(true)}>添加到协议库</button>`);
  if (!answer || p !== ui.draft.data) return;
  ui.edit(q => installReference(q, id), () => openDefinition(ui, byKey(ui.draft.data, id), 'test', fromExperiment));
}

export function extensionList(ui) {
  const busy = !!ui.session.active;
  return html`<section class="devices ext-list">
    <button class="row-link" ?disabled=${busy} @click=${() => createDefinition(ui)}>${icon('Plus')}<strong>从目录添加协议</strong></button>
    ${(ui.data.extensions || []).map(x => html`<button class="row-link node-row" ?disabled=${busy}
      aria-pressed=${!ui.chainOpen && ui.extension?.id === x.id} aria-label=${x.name}
      @click=${() => openDefinition(ui, x)}>${icon('Code2')}<span>${x.name}</span><small>${layers[x.layer]}</small></button>`)}
  </section>`;
}

export function testRequest(ui) {
  const { input: t, id } = ui.extension;
  const version = current(ui);
  const extensions = ui.data.extensions.map(item => item.id === id ? version : item);
  return { protocol: id, extensions, values: t.values, body: t.body || '',
    srcPort: t.srcPort, dstPort: t.dstPort };
}

async function trial(ui) {
  const { preview } = ui.extension;
  if (preview && !preview.reviewed) {
    const project = { ...ui.data, extensions: testRequest(ui).extensions };
    if (await review(project, ui.data) === 'trust' && ui.extension?.preview === preview) {
      preview.reviewed = true;
      ui.draw();
    }
    return;
  }
  if (!preview && !ui.draft.trusted) return ui.trust();
  ui.failure = ui.extension.steps = null;
  try { ui.session.extension(testRequest(ui), true); } catch (e) { ui.error(e); }
}

async function useNetwork(ui, x) {
  const t = structuredClone(ui.extension.input);
  if (!ui.data.lab?.goal || ui.data.lab.layer !== x.layer || !ui.data.lab.enabled.includes(x.id)) {
    const selected = await chooseGoal(ui, { inputs: true, suggested: x.id });
    if (selected !== x.id) return;
  }
  const p = ui.data;
  const nodes = p.nodes.filter(n => n.type === 'host').map(n => [n.id, n.id]);
  let source = nodes[0]?.[0], target = nodes.at(-1)?.[0];
  if (p.nodes.length) {
    if (x.lower === 'bridge') {
      const sw = p.nodes.find(n => n.type === 'switch');
      if (!sw) return toast('请先在画布中放置交换机，再打开它的本机协议', true);
      ui.setView('topology');
      ui.select(sw.id);
      return toast('打开“本机协议”，选择 ' + x.name + ' 配置端口');
    }
    if (nodes.length < 2) return toast('请先在现有拓扑添加第二台主机', true);
    const ok = await showDialog('添加实验输入', html`<div class="fields">
      <label class="field">源主机${select('源主机', source, nodes, id => { source = id; })}</label>
      <label class="field">目标主机${select('目标主机', target, nodes, id => { target = id; })}</label>
      </div><p>保留当前工程，在“实验输入”中增加 ${x.name}。${pairHint(x, t)}</p>`,
      (done, back) => html`<button @click=${back}>取消</button><button class="primary" @click=${() => done(true)}>添加实验输入</button>`);
    if (!ok || ui.data !== p) return;
  }
  ui.edit(q => addExample(q, x, t, source, target), () => {
    ui.left = 'devices';
    if (!p.nodes.length) ui.name = x.name;
    ui.setView('topology');
    ui.fit();
    if (x.lower !== 'bridge') ui.openPlan();
    document.querySelector('[data-flow]:last-child')?.scrollIntoView({ block: 'nearest' });
    toast('已配置网络，审阅后点击“运行”。结果在分层仪表中查看。');
  });
}
const pairHint = (x, t) => {
  const { ports } = api(x);
  const a = ports.find(p => p.port === t.dstPort);
  const b = ports.find(p => p.port === a?.nextPort);
  return b ? '搭网时依次安排' + a.name + '和' + b.name + '。' : '';
};

export function outputDetail(x, d, compact = false) {
  const spec = api(x, d.programId || x[d.role]);
  const list = (spec, values) => Object.entries(values || {}).map(([k, v]) => {
    const f = spec.find(f => f.key === k);
    return html`<div class="kv"><span>${f?.name || k}</span><strong>${display(f, v)}</strong></div>`;
  });
  return html`<div class="ext-output">
    ${!d.outputs ? html`<small>未采集调用输入和输出</small>` : html`
      ${!compact && d.observations ? list(spec.signals, d.observations) : nothing}
      ${Object.keys(d.inputs.values).length || Object.keys(d.outputs.values).length ?
        html`<details ?open=${!compact}><summary>报文字段</summary>
          ${Object.keys(d.inputs.values).length ? html`<h4>输入</h4>${list(spec.fields, d.inputs.values)}` : nothing}
          ${Object.keys(d.outputs.values).length ? html`<h4>输出</h4>${list(spec.fields, d.outputs.values)}` : nothing}
        </details>` : nothing}
      <details><summary>查看输入和输出字节</summary>
        <small>输入 · ${d.inputs.hex.length / 2} B</small><pre>${hexView(d.inputs.hex)}</pre>
        <small>输出 · ${d.outputs.hex.length / 2} B</small><pre>${hexView(d.outputs.hex)}</pre>
      </details>`}
    ${d.programId ? html`<details><summary>查看源码 · ${d.programId}</summary><pre>${byId(x.programs, d.programId)?.source}</pre></details>` : nothing}
  </div>`;
}

function outcome(ui, x) {
  const state = ui.extension, rows = state.steps;
  if (!rows) return html`<section class="ext-preview">
    <h3>对端输出</h3><p>${x.lower === 'bridge' ? '以中继口测试标签的添加和识别。' : '直接交给对端，不运行上下层。'}</p>
    <div class="ext-pipe"><span>发送端</span>${icon('ArrowRight')}<span>报文字节</span>${icon('ArrowRight')}<span>接收端</span></div>
    <p class="muted">运行后会显示实际传递的内容和接收结果。</p></section>`;
  const sent = rows.find(r => r.data.action === 'down' && r.data.outputs.hex.length);
  const received = rows.findLast(r => ['up', 'drop'].includes(r.data.action) && !r.data.opened);
  const shown = rows[state.selected] ?? received ?? rows.at(-1);
  const d = shown.data;
  const at = rows.indexOf(shown);
  const samples = rows.map((r, i) => ({ ...r, seq: i + 1, kind: 'EXTENSION',
    nodeId: r.nodeId === 'Sender' ? '本端' : '对端' }));
  const exchange = rows.slice(0, at + 1).findLast(r => r.data.action === 'down' && r.data.outputs.hex.length);
  const packet = exchange?.data.outputs.hex;
  const reverse = exchange?.nodeId === 'Receiver';
  const expected = state.expected?.trim().toLowerCase().replace(/\s/g, '');
  const verdict = expected ? (sent?.data.outputs.hex === expected ? '符合预期' : '与预期不同') : null;
  return html`<section class="ext-preview" aria-label="单项结果">
    <div class="section-title"><h3>实际传递的报文</h3>
      <div class="row">
        ${button('ChevronUp', '上一个动作', () => { state.selected = at - 1; ui.draw(); }, '', at === 0)}
        <small>${at + 1} / ${rows.length}</small>
        ${button('ChevronDown', '下一个动作', () => { state.selected = at + 1; ui.draw(); }, '', at === rows.length - 1)}
      </div></div>
    <div class="ext-pipe"><span>${reverse ? '对端' : '本端'}</span>${icon('ArrowRight')}
      <code>${packet ? hexView(packet.slice(0, 52)) + (packet.length > 52 ? ' …' : '') : '尚无报文字节'}</code>
      ${icon('ArrowRight')}<span>${reverse ? '本端' : '对端'}</span></div>
    ${verdict && (!sent || rows.indexOf(sent) <= at) ? html`<p class=${verdict === '符合预期' ? '' : 'bad'}>首个报文 · ${verdict}</p>` : nothing}
    <div class="ext-result-head">
      <small>${shown.nodeId === 'Sender' ? '本端' : '对端'} · ${shown.tMs} ms · ${actionTitle[d.action]}</small>
      <strong class=${d.action === 'drop' ? 'bad' : ''}>${d.note || d.callback}</strong>
    </div>
    ${trialMeter(ui, state, ui.data, samples, at)}
    ${outputDetail(x, d, true)}
    <details class="ext-log"><summary>收发过程 · ${rows.length} 条</summary>
      ${rows.map((r, i) => html`<button class="row-link" aria-pressed=${shown === r}
        @click=${() => { state.selected = i; ui.draw(); }}>
        <code>${r.tMs} ms</code><span>${r.nodeId === 'Sender' ? '本端' : '对端'} · ${r.data.note || actionTitle[r.data.action]}</span></button>`)}
    </details>
  </section>`;
}

function tests(ui, x) {
  const s = ui.extension, t = s.input, busy = !!ui.session.active;
  const trusted = s.preview ? s.preview.reviewed : ui.draft.trusted;
  const update = (key, val) => {
    if (val == null) delete t[key]; else t[key] = val;
    s.steps = null;
    ui.draw();
  };
  return html`<div class="ext-test">
    <section class="trial-form">
      <h3>本端输入</h3>
      ${valuesForm(x, t.values, v => update('values', v), busy)}
      ${api(x).ports.length > 1 ? servicePorts(x, t, update) : nothing}
      <details><summary>正文和预期</summary>
        ${api(x).ports.length <= 1 && x.lower !== 'bridge' ? servicePorts(x, t, update) : nothing}
        ${field('十六进制正文', t.body, v => update('body', v), { placeholder: '可留空' })}
        ${field('预期首个报文', s.expected, v => { s.expected = v || ''; ui.draw(); }, { placeholder: '十六进制，可留空' })}
      </details>
      ${x.programs.length > 1 ? versionChoices(ui, x) : nothing}
      <div class="row wrap"><button class="primary" ?disabled=${busy || !ui.session.trials} @click=${() => trial(ui)}>
        ${icon(trusted ? 'Play' : 'ShieldQuestion')}${trusted ? '运行测试' : '审阅程序'}</button>
        ${busy ? html`<button @click=${() => ui.session.cancel()}>取消</button>` : nothing}
        ${!ui.session.trials ? html`<small>连接本机服务后可试验</small>` : nothing}
      </div>
      <div class="ext-to-net">
        <button ?disabled=${busy || !!s.preview} @click=${() => useNetwork(ui, x)}>${icon('Network')}${
          x.lower === 'bridge' ? (ui.data.nodes.length ? '配置交换机' : '搭建 VLAN 实验') :
            ui.data.nodes.length ? '添加到实验输入' : '搭建双机实验'}</button>
        <small>${s.preview ? '先应用试用版本或结束试用，再设置网络实验。' : pairHint(x, t)}</small>
      </div>
    </section>
    ${outcome(ui, x)}
  </div>`;
}

export function extensionWorkspace(ui, x) {
  const s = ui.extension;
  const last = stack(ui.data, x.id).at(-1);
  return html`<div class="ext-work">
    <div class="lab-heading">
      <h2>${x.name}</h2>
      <div class="tabs">${[['test', '收发'], ['code', '编写 Python'], ['bind', '服务与版本']].map(([id, name]) =>
        html`<button aria-pressed=${s.tab === id} @click=${() => { s.tab = id; ui.draw(); }}>${name}</button>`)}</div>
      <small>${layers[x.layer]} · ${[...stack(ui.data, x.id).slice(1).map(x => x.name), services[last.lower]].join(' → ')}</small>
    </div>
    ${s.tab === 'test' ? tests(ui, x) : s.tab === 'code' ? codePanel(ui, x) : binding(ui, x)}
  </div>`;
}

export function editExtension(ui, x, program, error = null) {
  const options = html`<div class="row wrap library-save">
    <label>版本名称 <input aria-label="版本名称" name="version" .value=${program.name}></label>
    <label>保存后试用 ${select('试用新版本', 'both', [['both', '收发两端'], ['send', '仅发送'], ['receive', '仅接收'],
      ['none', '仅保存']], () => {})}</label><small>只保存代码。试用不会改变现有收发版本。</small></div>`;
  return editSource(ui, { title: x.name + ' · 编写 Python', version: program, initial: program.source, error, options,
    commit(modal, source) {
      const mode = modal.querySelector('[aria-label="试用新版本"]').value;
      const name = modal.querySelector('[name=version]').value.trim();
      if (!name) throw new Issue('请填写版本名称');
      const version = { id: nextId(versionPool(ui.data), x.id.slice(0, 25) + '-v'), name, source,
        revision: Math.max(...x.programs.map(v => v.revision)) + 1 };
      checkVersion(x.id, version);
      ui.draft.edit(p => {
        byKey(p, x.id).programs.push(version);
      });
      const next = { send: x.send, receive: x.receive };
      for (const role of ['send', 'receive']) if (mode === role || mode === 'both') next[role] = version.id;
      ui.extension.role = mode === 'receive' ? 'receive' : 'send';
      ui.extension.tab = 'test';
      stageVersions(ui, next, false);
      return true;
    } });
}

export function locateExtension(ui, error) {
  const [, , i, , j] = error.path.split('/');
  const x = ui.draft.data.extensions?.[Number(i)];
  if (!x) return;
  openDefinition(ui, x, 'code');
  const version = x.programs[Number(j)];
  if (version && error.programId) editExtension(ui, x, version, error);
}

function stageVersions(ui, roles, draw = true) {
  const s = ui.extension, saved = byKey(ui.data, s.id);
  const version = { ...saved, ...roles };
  const changed = ['send', 'receive'].filter(role => version[role] !== saved[role]);
  s.preview = changed.length ? { source: ui.data.extensions, version, changed, reviewed: false } : null;
  if (s.sendVersion !== version.send) {
    s.sendVersion = version.send;
    s.input = trafficFor(version);
    s.instrument = null;
  }
  s.steps = null;
  if (draw) ui.draw();
}

function applyVersions(ui, x, preview) {
  if (ui.old || ui.session.active || preview.source !== ui.data.extensions || preview !== ui.extension.preview) return;
  ui.edit(p => {
    const item = byKey(p, x.id);
    for (const role of preview.changed) item[role] = x[role];
  }, () => {
    ui.extension.preview = null;
    toast('已应用到全局，本机指定的版本保持不变');
  });
}

function versionChoices(ui, x) {
  const choices = x.programs.map(v => [v.id, versionName(v)]);
  const { preview } = ui.extension;
  const labels = { send: '发送程序', receive: '接收程序' };
  const type = x.lower === 'bridge' ? 'switch' : 'host';
  const inherited = role => ui.data.nodes.filter(n => n.type === type && n.extensionRoles?.[x.id]?.[role] === undefined);
  return html`<div class="fields ext-roles">${Object.entries(labels).map(([role, label]) =>
    html`<label class="field">${label}${select(label, x[role], choices, id =>
      stageVersions(ui, { send: x.send, receive: x.receive, [role]: id }), '', !!ui.session.active)}</label>`)}
  </div>
  ${!preview ? nothing : deploymentBar(ui,
    preview.changed.map(role => labels[role] + ' ' + x[role] + ' · ' + effect(inherited(role))),
    () => applyVersions(ui, x, preview), () => stageVersions(ui, {}))}`;
}

function codePanel(ui, x) {
  const state = ui.extension;
  const v = byId(x.programs, x[state.role]);
  return html`<div class="ext-code">
    <div class="role-controls">${select('查看收发源码', state.role, [['send', '发送程序'], ['receive', '接收程序']],
      r => { state.role = r; ui.draw(); })}<small>${versionName(v)}</small>
      <button class="primary" ?disabled=${!!ui.session.active} @click=${() => editExtension(ui, x, v)}>
        ${icon('PencilLine')}复制编辑</button></div>
    <details class="ext-help"><summary>输入、输出和 observe 的写法</summary>
      <p>保留已发布的 INTERFACE，改写下方的 Python 处理逻辑。observe 只能上报目录已声明的读数。</p>
      <p>发送用 on_send(fields, payload, meta)，接收用 on_receive(raw, meta)。pack_fields 和 unpack_fields
        按声明处理网络字节序，也可直接处理 bytes。返回 down 发送、up 交付、drop 拒收、wait 定时、cancel 取消或 observe 记录状态。</p>
    </details>
    <div class="lab-source" tabindex="0" aria-label="只读源码"><pre aria-hidden="true" class="line-nums">${
      v.source.split('\n').map((_, i) => i + 1).join('\n')}</pre><pre>${v.source}</pre></div>
  </div>`;
}

function binding(ui, x) {
  const deps = ui.data.extensions.filter(item => item.lower === x.id);
  const remove = async () => {
    if (ui.data.lab?.enabled.includes(x.id) || ui.data.scenes?.some(s => s.versions?.[x.id])) {
      return toast('实验选配或已保存场景仍在引用此协议', true);
    }
    if (deps.length || ui.data.flows.some(f => f.traffic?.protocol === x.id) ||
      ui.data.nodes.some(n => n.extensionRoles?.[x.id] || n.vlan?.protocol === x.id)) {
      return toast('请先移除业务、设备或上层协议中的引用', true);
    }
    if (!await confirmAction('移除 ' + x.name + '？', '当前工程会移除这个协议的所有版本。可以撤销。', '移除协议', true)) return;
    ui.edit(p => { p.extensions = p.extensions.filter(item => item.id !== x.id); }, () => { ui.extension = null; });
  };
  return html`<section class="ext-bind">
    <p>${x.name} · ${layers[x.layer]} · 下层服务 ${x.lower}${x.number ? ' · 编号 ' + x.number : ''}</p>
    <p class="muted">上层调用 · ${deps.map(d => d.name).join('、') || '尚无协议引用'}</p>
    ${versionChoices(ui, x)}
    <button class="text" @click=${remove} ?disabled=${!!ui.session.active}>${icon('Trash2', 14)}移除协议</button>
  </section>`;
}
