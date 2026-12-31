import { previewRole, deployment, discardPreview } from './version-preview.js';
import { html, icon, button, select, optionGroups, nothing, live, toast, download, confirmAction, showDialog } from './ui.js';
import { bytes, checkLibrary, parseJSON, Issue } from './contract.js';
import { editLibraryCode, versionName, review } from './editor.js';
import { signature, outputRows, inputRows, namedField, fieldComparison } from './decision-fields.js';
import { waveform } from './waveform.js';
import { current, extState, extensionList, extensionWorkspace } from './extension-view.js';
import { layerTitle } from './layers.js';
import { captureAt, trialLibrary, singleRole } from './capture.js';
import { chainView, fromCapture } from './chain-view.js';
import { testSidebar } from './experiments-view.js';
import { trialMeter } from './signal-view.js';
import {
  catalog, titles, standard, samples, newLibrary, selectedId, program, slotRole, choose, useTemplate,
  roleNames, roleEntries, roleTitle, specFor, exampleFor, templatesFor,
} from './library.js';

const glyphs = { arp: 'Search', bridge: 'Network', rip: 'Waypoints', ethernet: 'Cable',
  ppp: 'Link2', ipv4: 'Layers3', icmp: 'Activity', udp: 'Send', line: 'Zap', dns: 'Server' };
const standardFor = ui => ui.session.standard || standard;
const blocked = ui => !!ui.session.active;
const octets = ['original', 'payload', 'raw'];
const textValue = v => typeof v === 'string' ? v : JSON.stringify(v);

export function labState(protocol = 'arp', role, callback, captured) {
  const group = catalog.protocols[protocol];
  role ??= Object.keys(group)[0];
  callback ??= group[role][0].callback;
  const inputs = structuredClone(captured ?? exampleFor(protocol, role, callback).inputs);
  return { protocol, role, callback, inputs, fields: Object.fromEntries(
    Object.entries(inputs).map(([key, value]) => [key, textValue(value)])), result: null };
}

export function openDeviceTrial(ui, node, { protocol, role, v, effective }) {
  if (blocked(ui) || effective.id === null) return;
  const lib = templatesFor(protocol);
  const version = v || program(lib, selectedId(lib, protocol, role));
  if (!version) return ui.error(new Issue('当前角色没有可用的试验版本'));
  const origin = !v ? '内置处理 · 另用标准模板试验' : v.slot ? '旧设备绑定 · 独立试验副本' : effective.origin + '选择';
  const device = { nodeId: node.id, origin, protocols: singleRole(protocol, role, version) };
  ui.lab = { ...labState(protocol, role), device, original: true };
  openLibrary(ui);
}

// The editable draft can be different from the read-only recording being inspected.
function captureOrigin(ui) {
  const { run, recordPreview, view, meter, selected, link, port, picked, panel, selectionPanel,
    dock, filter, logScroll, fragment, logs, camera, cameraManual } = ui;
  const { seq, tMs } = run.state;
  return { run, recordPreview, seq, tMs, position: {
    view, meter, selected, link, port, picked, panel, selectionPanel,
    dock, filter, logScroll, fragment, logs, camera, cameraManual,
  } };
}

function returnToCapture(ui, origin) {
  if (blocked(ui)) return;
  const { run, recordPreview, seq, tMs, position } = origin;
  ui.pause();
  if (recordPreview?.run === run) ui.previewRecord(recordPreview);
  else if (ui.run !== run) ui.viewEvidence(run, seq);
  ui.editing = false;
  ui.old = ui.stale;
  ui.run.seek(seq, tMs);
  Object.assign(ui, position);
  ui.restoreSelection();
}

export function openCaptured(ui, event, entry) {
  if (blocked(ui)) return;
  ui.pause();
  try {
    const record = captureAt(ui.live, event, entry);
    const { protocol, role, callback, inputs } = record.case;
    ui.lab = { ...labState(protocol, role, callback, inputs), record, captureOrigin: captureOrigin(ui), original: true };
    ui.extension = null;
    openLibrary(ui);
  } catch (error) { ui.error(error); }
}

export function openLibrary(ui, protocol, role, callback) {
  if (protocol || ui.chainOpen || !current(ui)) ui.extension = null;
  if (ui.extension) ui.extension.fromExperiment = false;
  ui.chainOpen = false;
  if (ui.old) ui.showDraft();
  if (protocol) ui.lab = labState(protocol, role, callback);
  ui.setView('library');
  document.querySelector('.lab-source')?.scrollTo(0, 0);
  document.querySelector('.trial-pane')?.scrollTo(0, 0);
  document.querySelector('.lab-body')?.scrollTo(0, 0);
}

export function locateLibrary(ui, error, test) {
  const [, , group, index, child] = error.path.split('/');
  const lib = test ? trialLibrary(ui) : ui.draft.data.protocols;
  const version = program(lib, error.programId) || (group === 'programs' && lib?.programs[+index]);
  const ref = version && roleEntries(lib.roles).find(r => r.id === version.id);
  const protocol = version?.protocol || (group === 'roles' && Object.hasOwn(titles, index) ? index : ui.lab.protocol);
  const role = (test?.protocol === protocol && test.role) || (group === 'roles' && child) || ref?.role;
  if (ui.lab.protocol !== protocol || (role && ui.lab.role !== role)) {
    openLibrary(ui, protocol, Object.hasOwn(catalog.protocols[protocol], role) ? role : undefined);
  } else openLibrary(ui);
  if (version) editLibraryCode(ui, protocol, ui.lab.role, version, error);
}

export async function replaceLibrary(ui, lib, extensions) {
  if (blocked(ui)) throw new Issue('请等待本轮结束或先取消');
  const p = ui.draft.data;
  checkLibrary(lib, p.programs);
  if ((p.protocols?.programs.length || extensions && p.extensions?.length) && !await confirmAction('替换当前协议库？',
    extensions ? '替换内置角色选择和自定义协议，保留网络配置。可用 Ctrl Z 撤销。' :
      '替换内置协议版本和角色选择，保留自定义协议及网络配置。可用 Ctrl Z 撤销。', '替换协议库')) return;
  if (ui.old) ui.showDraft();
  const first = Object.keys(lib.roles)[0] || lib.programs[0]?.protocol || 'arp';
  ui.edit(q => {
    q.protocols = structuredClone(lib);
    if (extensions) q.extensions = structuredClone(extensions);
  }, () => {
    ui.draft.trusted = false;
    ui.lab = labState(first);
    ui.extension = extensions?.length ? extState(extensions[0]) : null;
    ui.chainOpen = false;
    ui.panel = '';
    ui.view = 'library';
    toast('已载入 ' + (lib.programs.length + (extensions || []).flatMap(x => x.programs).length) + ' 个版本，未执行 Python');
  });
}

function exportLibrary(ui) {
  try {
    const lib = checkLibrary(ui.data.protocols || newLibrary(), ui.data.programs);
    download(ui.name + '.library.json', ui.data.extensions?.length ?
      { format: 'python-lab-library', version: 1, protocols: lib, extensions: ui.data.extensions } : lib);
    toast('已导出协议库，不含设备和连线');
  } catch (e) { ui.error(e); }
}

export function libraryPanel(ui, brand, commands) {
  if (ui.chainOpen || current(ui) && ui.extension.fromExperiment) return testSidebar(ui, brand);
  const busy = blocked(ui), lib = ui.data.protocols;
  const install = source => replaceLibrary(ui, source).catch(e => ui.error(e));
  const link = (glyph, title, fn) => html`<button class="row-link" ?disabled=${busy} @click=${fn}>
    ${icon(glyph)}<span>${title}</span></button>`;
  return html`<aside class="left ${ui.sidebarVisible ? 'visible' : ''}" aria-label="协议与示例">
    ${brand}
    <div class="scroll">
      ${extensionList(ui)}
      <section class="devices"><div class="section-title"><h3>协议</h3></div>
        ${Object.entries(titles).map(([id, title]) => {
          const total = Object.keys(catalog.protocols[id]).length;
          const count = Object.values(lib?.roles[id] || {}).filter(Boolean).length;
          return html`<button class="row-link node-row" aria-pressed=${!current(ui) && !ui.chainOpen && ui.lab.protocol === id}
            ?disabled=${busy} aria-label=${title} @click=${() => openLibrary(ui, id)}>
            ${icon(glyphs[id])}<span>${title}</span><small title="已选程序 / 角色数">${count} / ${total}</small>
          </button>`;
        })}
      </section>
      <section class="experiments"><div class="section-title"><h3>示例库</h3></div>
        ${link('BookOpen', '载入标准库', () => install(standardFor(ui)))}
        ${link('FileJson2', 'ARP 示例库', () => install(samples.arp.project.protocols))}
      </section>
      <section class="experiments"><div class="section-title"><h3>两主机实验记录</h3></div>
        ${link('ArrowLeftRight', '正常应答', () => ui.openRecording('arp'))}
        ${link('Ban', '静默应答', () => ui.openRecording('quiet'))}
      </section>
    </div>
    ${current(ui) ? nothing : html`<div class="bottom">${commands}</div>`}
  </aside>`;
}

function libraryHeader(ui) {
  const single = ui.chainOpen || current(ui) && ui.extension.fromExperiment;
  const origin = ui.chainOpen ? ui.chain.captureOrigin : !current(ui) && ui.lab.captureOrigin;
  const tool = (glyph, title, fn, disabled) => html`<button class="lab-tool" title=${title} aria-label=${title}
    ?disabled=${disabled} @click=${fn}>${icon(glyph)}<span>${title}</span></button>`;
  return html`<header class="topbar lab-topbar">
    ${button('PanelLeft', '协议与配置', () => ui.toggleSidebar())}
    ${origin ? html`<button class="back" aria-label="返回原回放" title=${'返回原回放 #' + origin.seq}
      ?disabled=${blocked(ui)} @click=${() => returnToCapture(ui, origin)}>
      ${icon('ArrowLeft')}<span>返回原回放</span></button>` : html`<button class="back" aria-label="网络拓扑"
      @click=${() => ui.setView('topology')}>${icon('ArrowLeft')}<span>网络拓扑</span></button>`}
    <i class="divider"></i><h1>${ui.chainOpen && !ui.chain.simple ? '编辑步骤' : single ? '单层测试' : '协议库'}${!ui.chainOpen && ui.draft.dirty ? html`<span aria-label="尚未保存"> *</span>` : nothing}</h1>
    <div class="workspace-heading">
      ${tool('FlaskConical', '单层测试', () => ui.experiments(), blocked(ui))}
      ${single ? tool('BookOpen', '返回协议目录', () => openLibrary(ui), blocked(ui)) : nothing}
      ${ui.chainOpen ? nothing : html`
      ${tool('Upload', '导入协议库', () => document.querySelector('#file').click(), blocked(ui))}
      ${tool('Download', '导出协议库', () => exportLibrary(ui))}
      <i class="divider"></i>
      ${tool('Network', '换用测试网络', () => ui.switchTestNetwork(), blocked(ui))}`}
    </div>
  </header>`;
}

async function templateDialog(ui, version) {
  const { protocol, role } = ui.lab;
  const result = await showDialog(roleTitle(protocol, role) + ' · 标准模板', html`
    <p class="muted">${version.id} · 只读 · ${bytes(version.source)} B</p>
    <pre>${version.source}</pre>`, (done, back) => html`<button @click=${back}>关闭</button>
      <button class="primary" @click=${() => done(true)}>${icon('Copy')}复制编辑</button>`, 'wide');
  if (result) editLibraryCode(ui, protocol, role, version);
}

function sourcePane(ui) {
  const { protocol, role, record, original, device } = ui.lab;
  const lib = trialLibrary(ui), templates = standardFor(ui);
  const id = selectedId(lib, protocol, role);
  const active = program(lib, id);
  const source = program(templates, selectedId(templates, protocol, role)) ? templates : templatesFor(protocol);
  const template = program(source, selectedId(source, protocol, role));
  const view = active || template;
  const entries = (ui.data.protocols?.programs || []).filter(v => v.protocol === protocol);
  const isResponder = protocol === 'arp' && role === 'responder';
  const missing = isResponder && !selectedId(lib, 'arp', 'initiator');
  const legacy = slotRole[protocol] === role;
  const options = [['@default', legacy ? '沿用设备绑定' : '标准处理']];
  if (record) options.unshift(['@recorded', '原调用 · ' + record.programId]);
  if (isResponder && !missing) options.push(['@off', '关闭应答']);
  const versions = entries.map(v => [v.id, versionName(v) + ' · ' + v.id]);
  const busy = blocked(ui);
  const update = key => {
    try {
      if (key === '@recorded') discardPreview(ui.lab);
      else previewRole(ui, key === '@default' ? undefined : key === '@off' ? null : key);
      ui.draw();
    } catch (e) { ui.error(e); }
  };
  const enable = () => {
    let saved;
    ui.edit(p => { saved = useTemplate(p, source, protocol, role, false); }, () => previewRole(ui, saved));
  };
  const note = ui.session.supports(protocol, role) ? '支持整网运行' : ui.session.trials ? '仅支持独立试运行' :
    ui.online ? ui.session.protocolIssue || '等待协议目录' : '离线编辑';
  return html`<section class="lab-code">
    <div class="lab-heading">
      <h2>${titles[protocol]}</h2>
      <nav class="tabs" aria-label="选择角色">${Object.keys(catalog.protocols[protocol]).map(key =>
        html`<button aria-pressed=${key === role} ?disabled=${busy} @click=${() => openLibrary(ui, protocol, key)}>
          ${roleNames[key]}</button>`)}</nav>
      <small>${note}</small>
    </div>
    <div class="role-controls">
      ${device ? html`<span>试验副本 · <code>${id}</code></span>
        <button ?disabled=${busy} @click=${() => openLibrary(ui, protocol, role)}>返回全局配置</button>` : html`
      <label>角色版本</label>
      ${select('角色版本', original ? '@recorded' : id === null ? '@off' : id ?? '@default', optionGroups(options, versions), update, '', busy)}
      ${active ? html`<button ?disabled=${busy} @click=${() => templateDialog(ui, template)}>查看模板</button>` :
        html`<button ?disabled=${busy} @click=${enable}>启用模板</button>`}
      <button ?disabled=${busy} @click=${() => editLibraryCode(ui, protocol, role, view)}>
        ${icon('Copy', 15)}复制编辑</button>`}
    </div>
    ${deployment(ui)}
    ${missing && !original ? html`<p class="role-hint">应答程序可单独选择。若需关闭全局应答，请先配置发起端。
      <button class="text" @click=${() => openLibrary(ui, 'arp', 'initiator')}>选择发起端</button></p>` : nothing}
    ${legacy && !original ? html`<p class="role-hint">本机选择优先。继承时${active ? '先用全局版本，单机绑定已保留。' : '使用各设备的单机绑定。'}</p>` : nothing}
    <div class="source-meta">${icon('Code2')}<strong>${view.id}</strong>
      <span>${active ? '只读版本' : id === null ? '已关闭 · 仅预览模板' : '只读模板'}</span>
      <span class="right">Python · ${bytes(view.source)} B</span></div>
    <div class="lab-source" tabindex="0" aria-label="只读源码"><pre aria-hidden="true" class="line-nums">${
      Array.from({ length: view.source.split('\n').length }, (_, i) => i + 1).join('\n')}</pre><pre>${view.source}</pre></div>
  </section>`;
}

export function trialInput(lab) {
  const { protocol, role, callback, fields } = lab;
  const inputs = {};
  for (const key of specFor(lab).inputs) {
    try {
      inputs[key] = key === 'answer_ip' ? fields[key].trim() === 'null' || !fields[key].trim() ? null : fields[key].trim() :
        typeof lab.inputs[key] === 'string' ? fields[key] : parseJSON(fields[key]);
    } catch (error) { throw new Issue(key + ' · ' + error.message); }
  }
  return { protocol, role, callback, inputs };
}

async function trial(ui) {
  const lab = ui.lab;
  if ((lab.original || lab.preview) && !lab.reviewed) {
    const project = { ...ui.draft.data, nodes: [], programs: [], protocols: trialLibrary(ui) };
    if (await review(project, { programs: [] }) === 'trust' && ui.lab === lab) {
      lab.reviewed = true;
      ui.draw();
      toast('已审阅试验副本，点击试运行执行一次');
    }
    return;
  }
  if (!lab.original && !lab.preview && !ui.draft.trusted) return ui.trust();
  ui.failure = ui.lab.result = null;
  try { ui.session.trial(trialLibrary(ui), trialInput(ui.lab), true); }
  catch (e) { ui.error(e); }
}

function inputField(ui, key) {
  const { lab } = ui;
  const isHex = octets.includes(key);
  const multi = isHex || (lab.inputs[key] !== null && typeof lab.inputs[key] === 'object');
  const update = e => {
    lab.fields[key] = e.target.value;
    if (lab.result) { lab.result = null; ui.draw(); }
  };
  return html`<label class="trial-input">
    <span>${namedField(key)}${key === 'answer_ip' ? html`<small>留空表示名称不存在</small>` : nothing}${multi ? html`<small>${isHex ? '十六进制' : 'JSON'}</small>` : nothing}</span>
    ${multi ? html`<textarea spellcheck="false" aria-label=${key} .value=${live(lab.fields[key])}
      rows=${lab.fields[key].length > 100 ? 4 : 2} ?disabled=${blocked(ui)} @input=${update}></textarea>` :
      html`<input aria-label=${key} autocomplete="off" spellcheck="false" .value=${live(lab.fields[key])}
        ?disabled=${blocked(ui)} @input=${update}>`}
  </label>`;
}

function origin(ui, record) {
  const { protocol, role, callback, inputs } = record.case;
  const restore = () => {
    Object.assign(ui.lab, labState(protocol, role, callback, inputs));
    ui.draw();
  };
  return html`<div class="trial-origin">
    <strong>整网 #${record.seq}${record.entry === undefined ? '' : ' · 条目 ' + record.entry} · ${record.tMs} ms</strong>
    <small>${record.nodeId} · ${protocol}.${role} · ${record.programId}</small>
    <details><summary>原始输入与定位</summary><small>${record.runId} · ${record.traceId} · ${record.portId}</small>
      <pre>${JSON.stringify(inputs, null, 2)}</pre></details>
    <button class="text" ?disabled=${blocked(ui)} @click=${restore}>恢复采集输入</button>
    <button class="text" ?disabled=${blocked(ui)} @click=${() => fromCapture(ui, record)}>提取为测试步骤</button>
    <small>独测使用独立实例。切换试用版本不改变设备绑定。</small>
  </div>`;
}

function trialPane(ui) {
  const { lab, session } = ui;
  const { protocol, role, callback, result } = lab;
  const spec = specFor(lab), busy = blocked(ui);
  const id = selectedId(trialLibrary(ui), protocol, role);
  const reset = cb => {
    const next = labState(protocol, role, cb);
    if (lab.preview) Object.assign(next, { preview: lab.preview, reviewed: lab.reviewed });
    if (lab.device) Object.assign(next, { original: true, device: lab.device, reviewed: lab.reviewed });
    ui.lab = next;
    ui.failure = null;
    ui.draw();
  };
  const options = catalog.protocols[protocol][role].map(s => [s.callback, s.callback]);
  const hint = !session.trials ? '连接支持协议库的本机服务后可试运行。' :
    id === undefined ? '先启用模板或选择一个版本。' :
      !(lab.original || lab.preview ? lab.reviewed : ui.draft.trusted) ? '首次运行前请审阅源码。' : '';
  return html`<section class="trial-pane" aria-label="独立试运行">
    <div class="trial-title"><h3>独立试运行</h3>
      ${button('RotateCcw', '恢复示例输入', () => reset(callback), 'right', busy)}</div>
    ${lab.record ? origin(ui, lab.record) : nothing}
    ${lab.device ? html`<div class="trial-origin"><strong>${lab.device.nodeId} · ${lab.device.origin}</strong>
      <small>${id} · 使用可编辑的示例输入，单独审阅，不改变整网选择。</small></div>` : nothing}
    <div class="trial-form">
      <label class="trial-input"><span>测试回调</span>
        ${select('测试回调', callback, options, reset, 'mono', busy)}</label>
      ${spec.inputs.map(key => inputField(ui, key))}
    </div>
    ${signature(spec)}
    <div class="trial-action">
      ${session.active?.type === 'protocol.test' ? html`<button class="danger"
        ?disabled=${session.active.phase === 'cancelling'} @click=${() => session.cancel()}>${icon('Square', 13)}取消试运行</button>` :
        html`<button class="primary" ?disabled=${busy || !session.trials || id === undefined} @click=${() => trial(ui)}>
          ${icon('Play', 13)}试运行</button>`}
      ${hint ? html`<small>${hint}</small>` : nothing}
    </div>
    ${lab.record ? fieldComparison(lab.record.result, result?.result) : nothing}
    ${result ? html`<div class="trial-result" role="status">
      <div class="section-title"><h3>回调结果</h3><small title=${lab.runId}>${lab.runId.slice(0, 8)}</small></div>
      <p class="muted">${result.callback} · ${result.programId ?? '关闭应答'}</p>
      ${waveform(lab, lab.testedInputs, result.result)}
      ${trialMeter(ui, lab, { protocols: trialLibrary(ui) }, [{
        seq: 1, nodeId: lab.role, tMs: lab.testedInputs.now_ms ?? 0, kind: 'PROTOCOL',
        data: { protocol: lab.protocol, programId: result.programId, observations: result.observations,
          inputs: lab.testedInputs, outputs: result.result },
      }], 0)}
      <details><summary>${layerTitle(lab.protocol)} · 本次实际输入</summary>${inputRows(lab.testedInputs)}</details>
      ${outputRows(spec.outputs, result.result)}
    </div>` : nothing}
  </section>`;
}

export function libraryWorkspace(ui, notice) {
  return html`<main class="lab">${libraryHeader(ui)}${notice}
    ${ui.chainOpen ? chainView(ui) : current(ui) ? extensionWorkspace(ui, current(ui)) :
      html`<div class="lab-body">${sourcePane(ui)}${trialPane(ui)}</div>`}
  </main>`;
}
