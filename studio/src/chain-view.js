import { html, nothing, icon, button, select, showDialog, confirmAction, toast, download, live } from './ui.js';
import { checkLibrary, Issue, parseJSON } from './contract.js';
import { catalog, specFor, roleTitle, selectedId, program, standard, exampleFor, useTemplate, templatesFor } from './library.js';
import { experimentList, extractExperiment, readExperiment } from './transport.js';
import { equalJSON } from './report.js';
import { checkExperiment, views, listOutput, byteOutput, isReference } from './experiment.js';
import { chainDraft, freezeChain, inputDraft, newStep, renameStep } from './chain-draft.js';
import { fieldComparison, namedField, inputRows, outputRows } from './decision-fields.js';
import { layerTitle } from './layers.js';
import { peerView } from './peer-view.js';
import { trialMeter } from './signal-view.js';
import { waveform } from './waveform.js';
import { review, versionName } from './editor.js';
import materials from '../build/materials.json' with { type: 'json' };

export const presets = {
  'line-peer': '数字线路编码与还原', 'ethernet-peer': '以太网封装与校验', 'ppp-peer': 'PPP 帧与转义',
  'ipv4-peer': 'IPv4 封装、转发与接收', 'ipv4-pieces': 'IPv4 乱序重组', 'udp-peer': 'UDP 端口与校验',
  'dns-peer': 'DNS 查询与应答', arp: 'ARP 查询本机和对端', ethernet: 'UDP 经 IPv4 和以太网往返编解码',
  ppp: 'UDP 经 IPv4 和 PPP 往返编解码', fragments: 'IPv4 分片按 3、1、2 到达' };
const statuses = { completed: '已返回', skipped: '未实现', blocked: '受阻' };
const local = Object.entries(materials.experiments).map(([id, e]) => ({ id, name: presets[id], steps: e.steps.length }));
const hooks = Object.entries(catalog.protocols).flatMap(([protocol, group]) => Object.entries(group)
  .flatMap(([role, specs]) => specs.map(({ callback }) => ({ protocol, role, callback }))));
const title = s => roleTitle(s.protocol, s.role) + ' · ' + s.callback;
const busy = ui => !!ui.session.active;
const library = ui => ui.draft.data.protocols?.programs.length ? ui.draft.data.protocols : ui.session.standard || standard;
const pretty = value => JSON.stringify(value, null, 2);

function update(ui, code = false) {
  const draft = ui.chain;
  draft.dirty = true;
  if (!draft.simple) draft.summaryAvailable = false;
  draft.revision++;
  draft.result = null;
  draft.error = ui.failure = null;
  if (code) draft.reviewed = false;
  ui.draw();
}

export function openChain(ui) {
  if (ui.old) ui.showDraft();
  ui.chain ??= chainDraft({ protocols: library(ui), steps: [] }, '新实验');
  ui.chainOpen = true;
  ui.setView('library');
  ui.panel = '';
  ui.draw();
}

export async function installChain(ui, input, name, current = () => true, preset = null, captureOrigin = null) {
  const experiment = checkExperiment(input);
  if (!current() || busy(ui)) return;
  if (ui.chain?.dirty && !await confirmAction('替换未保存的测试步骤？',
    '当前步骤和输入会被替换。网络工程和协议库保留。', '替换测试步骤', true)) return;
  if (!current() || busy(ui)) return;
  ui.chain = { ...chainDraft(experiment, name), simple: !!preset, preset, captureOrigin };
  ui.failure = null;
  openChain(ui);
  toast('已载入测试步骤。审阅程序后可运行。');
}

function stillCurrent(ui) {
  const draft = ui.chain, revision = draft?.revision, view = ui.view, documentId = ui.documentId;
  const token = ui.chainRequest = Symbol();
  return () => ui.chainRequest === token && draft === ui.chain && draft?.revision === revision &&
    view === ui.view && documentId === ui.documentId && !busy(ui);
}

export async function fromCapture(ui, record) {
  const { captureOrigin } = ui.lab, current = stillCurrent(ui);
  const run = captureOrigin?.run ?? ui.run;
  const visible = () => current() && ui.lab.captureOrigin === captureOrigin && ui.lab.record === record && run?.runId === record.runId &&
    record.seq <= run.state.seq;
  try {
    if (!visible()) throw new Issue('请回到原回放的可见事件重新提取');
    const local = { version: 1, format: 'python-lab-experiment', protocols: record.protocols,
      steps: [{ id: 'call', case: record.case, expect: record.result }] };
    const input = ui.online ? await extractExperiment(run, record) : local;
    if (!equalJSON(local, input)) throw new Issue('服务提取结果与所选调用不符');
    await installChain(ui, input, record.case.protocol + '-' + record.seq, visible, null, captureOrigin);
  } catch (error) { if (current()) ui.error(error); }
}

async function templates(ui) {
  const current = stillCurrent(ui);
  let options = local, remote = false;
  if (ui.session.trials) {
    try {
      const rows = await experimentList();
      if (rows.length) { options = rows; remote = true; }
    } catch { /* Older services can still edit bundled examples. */ }
  }
  if (!current() || !ui.chainOpen) return;
  const id = await showDialog('选择步骤模板', done => html`
    <p class="muted">${remote ? '本机服务' : '随工作台提供'} · 复制一份独立实验。打开后可换用当前协议库。</p>
    <div class="scenario-list">${options.map(o => html`<button data-experiment=${o.id} @click=${() => done(o.id)}>
      ${icon('Layers3')}<span>${o.name}<small>${o.steps} 步 · ${o.id}</small></span>${icon('ChevronRight')}</button>`)}</div>`);
  if (!id || !current()) return;
  try {
    const input = remote ? await readExperiment(id) : materials.experiments[id];
    await installChain(ui, input, id, () => current() && ui.chainOpen);
  } catch (e) { if (current()) ui.error(e); }
}

export async function openPeer(ui, id) {
  const current = stillCurrent(ui);
  try {
    const input = materials.experiments[id] ?? await readExperiment(id);
    await installChain(ui, structuredClone(input), presets[id], current, id);
  } catch (e) { if (current()) ui.error(e); }
}

function focusStep(ui, index) {
  ui.chain.selected = index;
  ui.draw();
  document.querySelector('.step-editor')?.scrollTo(0, 0);
  document.querySelector('.step-result')?.scrollTo(0, 0);
}

export function chainError(ui, error) {
  const draft = ui.chain;
  const match = error.path?.match(/^\/steps\/(\d+)(?:\/case\/inputs\/([^/]+)|\/(\w+))?/);
  draft.error = error;
  if (match && draft.steps[+match[1]]) {
    if (ui.chain.simple && !document.querySelector('.peer-work [aria-label="' + match[2] + '"]')) ui.chain.simple = false;
    focusStep(ui, +match[1]);
    const key = match[2] || match[3];
    const field = Array.from(document.querySelectorAll('[data-step-field]')).find(f => f.dataset.stepField === key);
    field?.focus();
  }
  ui.draw();
}

export function exportChain(ui) {
  try {
    const e = freezeChain(ui.chain);
    download(ui.chain.name + '.experiment.json', e);
    ui.chain.dirty = false;
    ui.chain.error = null;
    ui.draw();
    toast('已保存步骤与独立协议库，不含授权或整网设备');
  } catch (e) { chainError(ui, e); }
}

async function reviewChain(ui) {
  const draft = ui.chain, source = draft.protocols;
  const status = await review({ nodes: [], protocols: source }, { protocols: ui.draft.data.protocols });
  if (status !== 'trust' || ui.chain !== draft || source !== draft.protocols) return;
  draft.reviewed = true;
  ui.draw();
  toast('已审阅本实验程序。请手动运行测试');
}

function execute(ui) {
  const draft = ui.chain;
  try {
    const input = freezeChain(draft);
    draft.error = ui.failure = null;
    ui.session.chain(input, draft.reviewed);
  } catch (e) { chainError(ui, e); }
}

async function changeLibrary(ui) {
  const next = ui.draft.data.protocols;
  if (!next?.programs.length) return toast('请先在单项测试中载入或创建协议库', true);
  if (!await confirmAction('换用当前协议库？', '保留所有步骤，将实验中的程序和角色替换为工程协议库的副本。', '复制当前库')) return;
  ui.chain.protocols = structuredClone(next);
  update(ui, true);
}

async function insertStep(ui, replace = false) {
  const d = ui.chain, step = d.steps[d.selected];
  const choice = await showDialog(replace ? '更换回调并重置该步输入和预期' : '添加步骤', done =>
    html`<div class="scenario-list">${hooks.map(h => html`<button @click=${() => done(h)}>
      ${icon('Code2')}<span>${title(h)}<small>${selectedId(d.protocols, h.protocol, h.role) || '待选择角色版本'}</small></span>
    </button>`)}</div>`);
  if (!choice || busy(ui)) return;
  const item = newStep(d, choice);
  if (replace) d.steps[d.selected] = { ...item, id: step.id, instance: step.instance };
  else d.selected = d.steps.push(item) - 1;
  update(ui);
  focusStep(ui, d.selected);
}

function move(ui, offset) {
  const d = ui.chain, i = d.selected;
  const [item] = d.steps.splice(i, 1);
  if (offset) d.steps.splice(i + offset, 0, item);
  d.selected = Math.max(0, Math.min(i + offset, d.steps.length - 1));
  update(ui);
}

function targets(value, path = [], rows = []) {
  rows.push({ path, value });
  if (value && typeof value === 'object' && !isReference(value)) {
    for (const [key, child] of Object.entries(value)) targets(child, [...path, key], rows);
    if (Array.isArray(value)) rows.push({ path: [...path, String(value.length)], add: true });
  }
  return rows;
}

async function referenceDialog(ui, step, key) {
  const draft = ui.chain, input = step.fields[key];
  const upstream = draft.steps.slice(0, draft.selected);
  let value;
  try { value = input.json ? parseJSON(input.text) : input.text; }
  catch (e) { return toast('请先修正此字段的 JSON · ' + e.message, true); }
  const places = targets(value);
  let pos = 0, source = 0, ref;
  function reset(i) {
    pos = i;
    const v = places[i].value;
    source = isReference(v) ? upstream.findIndex(s => s.id === v.$from) : -1;
    if (source < 0) {
      source = upstream.length - 1;
      const fields = specFor(upstream[source]).outputs;
      ref = { $from: upstream[source].id, field: fields.find(k => !['action', 'reason'].includes(k)) || fields[0] };
    } else ref = { ...v };
  }
  reset(0);
  const yes = await showDialog('引用上游输出', (done, refresh) => {
    const outputs = specFor(upstream[source]).outputs;
    return html`<div class="stack">
      <label class="field">写入位置${select('写入位置', pos, places.map(({ path, add }, i) =>
        [i, [key, ...path].join('.') + (add ? ' · 追加' : '')]), v => { reset(+v); refresh(); })}</label>
      <label class="field">上游步骤${select('上游步骤', source, upstream.map((s, i) => [i, s.id + ' · ' + s.callback]),
        v => { source = +v; ref = { $from: upstream[source].id, field: specFor(upstream[source]).outputs[0] }; refresh(); })}</label>
      <label class="field">输出字段${select('输出字段', ref.field, outputs.map(k => [k, k]),
        k => { ref = { $from: ref.$from, field: k }; refresh(); })}</label>
      ${listOutput(ref.field) ? html`<label class="field">列表索引（从 0 开始）
        <input type="number" min="0" max="65535" aria-label="列表索引" placeholder="留空取整个列表"
          .value=${String(ref.index ?? '')} @input=${e => {
            if (e.target.value === '') { delete ref.index; delete ref.view; } else ref.index = e.target.valueAsNumber;
            refresh();
          }}></label>` : nothing}
      ${byteOutput(ref) ? html`<label class="field">读取方式${select('读取方式', ref.view || 'value', views,
        view => { ref.view = view; refresh(); })}</label>` : nothing}
      <pre>${pretty(ref)}</pre>
    </div>`;
  }, (done, back) => html`<button @click=${back}>取消</button>
    <button class="primary" @click=${() => done(true)}>写入引用</button>`);
  if (!yes) return;
  const path = places[pos].path;
  if (path.length) {
    const parent = path.slice(0, -1).reduce((v, k) => v[k], value);
    parent[path.at(-1)] = ref;
  } else value = ref;
  step.fields[key] = inputDraft(value);
  update(ui);
}

function stepInput(ui, step, key) {
  const f = step.fields[key], example = exampleFor(step.protocol, step.role, step.callback).inputs[key];
  const edit = e => {
    f.text = e.target.value;
    if (key === 'answer_ip') f.json = /^\s*[{"]/.test(f.text);
    update(ui);
  };
  const expand = f.multi || ['payload', 'raw', 'original'].includes(key);
  const lines = Math.min(9, Math.max(2, f.text.split('\n').length));
  const name = namedField(key);
  return html`<div class="step-field"><div class="section-title">
    <label for=${'arg-' + key}>${name}${key === 'answer_ip' ? ' · 留空表示名称不存在' : ''}${f.json && expand ? ' · JSON' : ''}</label>
    <span class="row">
      ${ui.chain.selected ? html`<button class="text" aria-label=${'引用 ' + key}
        @click=${() => referenceDialog(ui, step, key)}>${icon('Link2', 14)}引用</button>` : nothing}
      ${button('RotateCcw', '恢复示例 ' + key, () => { step.fields[key] = inputDraft(example); update(ui); })}
    </span></div>
    ${expand ? html`<textarea spellcheck="false" rows=${lines} id=${'arg-' + key} aria-label=${key} data-step-field=${key}
      .value=${live(f.text)} @input=${edit}></textarea>` : html`<input id=${'arg-' + key} spellcheck="false"
      aria-label=${key} data-step-field=${key} .value=${live(f.text)} @input=${edit}>`}
  </div>`;
}

function editor(ui, step) {
  const { protocols: lib, selected, steps } = ui.chain;
  const id = selectedId(lib, step.protocol, step.role);
  const options = lib.programs.filter(v => v.protocol === step.protocol).map(v => [v.id, versionName(v) + ' · ' + v.id]);
  options.push(['@template', '复制本角色模板到实验']);
  const change = value => {
    if (!value) return;
    try {
      const next = structuredClone(lib);
      if (value === '@template') useTemplate({ protocols: next }, templatesFor(step.protocol), step.protocol, step.role);
      else (next.roles[step.protocol] ??= {})[step.role] = value;
      ui.chain.protocols = checkLibrary(next);
      update(ui, true);
    } catch (e) { chainError(ui, e); }
  };
  const setId = e => {
    try { renameStep(ui.chain, step, e.target.value); update(ui); }
    catch (err) { e.target.value = step.id; chainError(ui, err); }
  };
  return html`<section class="step-editor scroll">
    <fieldset ?disabled=${busy(ui)}>
      <div class="section-title"><h3>第 ${selected + 1} 步 · ${step.id}</h3>
        <span class="row">${button('ArrowLeft', '步骤前移', () => move(ui, -1), '', !selected)}
          ${button('ArrowRight', '步骤后移', () => move(ui, 1), '', selected === steps.length - 1)}
          ${button('Trash2', '删除步骤', async () => {
            if (await confirmAction('删除 ' + step.id + '？', '后续引用需要手动改到其他步骤。', '确认删除', true)) move(ui, 0);
          })}</span></div>
      <div class="fields">
        <label class="field">步骤 ID<input aria-label="步骤 ID" data-step-field="id" .value=${step.id} @change=${setId}></label>
        <label class="field">实例名<input aria-label="实例名" data-step-field="instance" placeholder="默认实例"
          .value=${live(step.instance ?? '')} @input=${e => { step.instance = e.target.value || undefined; update(ui); }}></label>
      </div>
      <div class="section-title"><strong>${title(step)}</strong>
        <button class="text" @click=${() => insertStep(ui, true)}>更换回调</button></div>
      <label class="field">本实验角色版本${select('本实验角色版本', id || '',
        id ? options : [['', '未启用 · 请选择程序'], ...options], change)}</label>
      <small>同角色共用程序版本，同实例共享本轮状态。时间由 now_ms 指定。</small>
      ${specFor(step).inputs.map(key => stepInput(ui, step, key))}
      <label class="field">预期输出 · JSON（可选）<textarea aria-label="预期输出" rows="3" spellcheck="false" data-step-field="expect"
        .value=${live(step.expect)} @input=${e => { step.expect = e.target.value; update(ui); }}></textarea></label>
      <small>可选字段 · ${specFor(step).outputs.join(', ')}</small>
    </fieldset>
  </section>`;
}

function outcome(ui, d, step) {
  const row = d.result?.steps[d.selected];
  const id = selectedId(d.protocols, step.protocol, step.role);
  const version = program(d.protocols, id);
  const expected = d.result?.input.steps[d.selected].expect;
  return html`<section class="step-result scroll">
    <div class="section-title"><h3>${layerTitle(step.protocol)} · 步骤结果</h3>
      <span class="tag">${row ? statuses[row.status] : '未运行'}</span></div>
    ${version ? html`<details><summary>查看源码 · ${version.id}</summary><pre>${version.source}</pre></details>` : nothing}
    ${row ? html`
      <small>${d.result.runId} · ${row.programId}</small>
      ${row.status === 'blocked' ? html`<p class="bad">受阻 · ${row.blockedBy}.${row.blockedField} 未提供所需数据。本步没有执行。</p>` :
        html`${waveform(step, row.inputs, row.result)}
          ${row.status === 'completed' ? stepMeter(ui, d, d.selected) : nothing}
          <h4>实际输入</h4>${inputRows(row.inputs)}
          <details><summary>原始输入</summary><pre data-actual-input>${pretty(row.inputs)}</pre></details>
          ${row.status === 'skipped' ? html`<p>未实现可选回调，跳过本步。</p>` :
            html`<h4>实际输出</h4>${outputRows(specFor(step).outputs, row.result)}
            <details><summary>原始输出</summary><pre data-actual-result>${pretty(row.result)}</pre></details>
            ${row.differences !== null ? html`<h4>${row.differences.length ?
              '差异 · ' + row.differences.join('、') : '预期字段全部一致'}</h4>
              ${fieldComparison(expected, row.result, '预期')}` : nothing}`}`}
    ` : html`<p class="muted">运行后在此查看解析后的输入、原始输出和预期差异。上游没有可用值时会显示阻塞来源。</p>`}
  </section>`;
}

function stepMeter(ui, d, index) {
  const steps = d.result.steps;
  const rows = steps.map((r, i) => ({ seq: i + 1, kind: 'PROTOCOL', tMs: r.inputs?.now_ms ?? 0,
    nodeId: r.id, data: { protocol: r.protocol, programId: r.programId, inputs: r.inputs,
      outputs: r.result, observations: r.observations } }));
  return trialMeter(ui, d, { protocols: d.protocols }, rows, index);
}

export function chainView(ui) {
  const d = ui.chain, s = d.steps[d.selected], active = ui.session.active;
  const rows = d.result?.steps;
  const command = (text, action, disabled = false) => html`<button ?disabled=${busy(ui) || disabled} @click=${action}>${text}</button>`;
  return html`<div class="chain-work">
    <div class="chain-tools row wrap">
      <strong>${d.name}${d.dirty ? ' *' : ''}</strong>
      ${d.simple ? command('编辑步骤', () => { d.simple = false; d.summaryAvailable = true; ui.draw(); }) : html`
        ${d.summaryAvailable ? command('返回收发', () => { d.simple = true; ui.draw(); }) : nothing}
        ${command('选择模板', () => templates(ui))}
        ${command('导入实验', () => document.querySelector('#file').click())}`}
      ${command('导出实验', () => exportChain(ui), !s)}
      ${d.simple ? nothing : command('换用当前库', () => changeLibrary(ui))}
      <span class="right row">
        ${command(d.reviewed ? '已审阅实验源码' : '审阅实验源码', () => reviewChain(ui))}
        ${active?.type === 'protocol.chain' ? html`<button class="danger" ?disabled=${active.phase === 'cancelling'}
          @click=${() => ui.session.cancel()}>取消测试</button>` :
          html`<button class="primary" ?disabled=${busy(ui) || !d.reviewed || !s || !ui.session.trials}
            @click=${() => execute(ui)}>${icon('Play', 13)}运行测试</button>`}
      </span>
    </div>
    ${d.error ? html`<p class="chain-alert bad" role="alert">${d.error.message} · ${d.error.path}
      ${d.error.programId} ${d.error.line ? '第 ' + d.error.line + ' 行' : ''}</p>` : nothing}
    ${d.simple ? peerView(ui, update, rows && stepMeter(ui, d, rows.length - 1)) : html`<div class="chain-grid">
      <section class="step-list scroll">
        <h3>步骤 · ${d.steps.length} / 32</h3>
        ${d.steps.map((item, i) => html`<button data-step=${i} aria-pressed=${i === d.selected} @click=${() => focusStep(ui, i)}>
          <b>${i + 1}. ${item.id}</b><small>${item.protocol}.${item.role} · ${item.callback}</small>
          ${rows ? html`<small class=${rows[i].status === 'blocked' || rows[i].differences?.length ? 'bad' : 'good'}>
            ${statuses[rows[i].status]}${rows[i].differences?.length ? ' · ' + rows[i].differences.length + ' 项差异' : ''}</small>` : nothing}
        </button>`)}
        ${command('添加步骤', () => insertStep(ui), d.steps.length >= 32)}
        <small>${d.protocols.programs.length} 个程序版本 · 独立副本</small>
        ${!ui.session.trials ? html`<small>连接本机服务后可运行。</small>` : nothing}
      </section>
      ${s ? html`${editor(ui, s)}${outcome(ui, d, s)}` : html`<div class="empty-center">
        ${icon('Layers3', 34)}<h2>从一次回调开始</h2>
        <p>添加步骤，在输入旁点“引用”传递上游输出。也可从模板开始，逐步检查报文字节。</p>
        ${command('打开实验模板', () => templates(ui))}</div>`}
    </div>`}</div>`;
}
