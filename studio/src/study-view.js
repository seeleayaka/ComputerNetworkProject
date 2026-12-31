import { html, svg, nothing, icon, button, select, table, showDialog, download, live } from './ui.js';
import { Issue, parseJSON, limits } from './contract.js';
import { assigned, byKey } from './extension-model.js';
import { studyRequest, studyExamples, challengeRequest } from './transport.js';
import { StudyBatch, operators, outcomes, makeStudy, editStudy, checkRows, packetOptions, challengeVerdict } from './study.js';
import { unit, metricTitle, observed, target, series, curveData, durationNote, challengeSummary, studyMarkdown, studySvg } from './study-report.js';

const describe = error => [error.message, error.path].filter(Boolean).join(' · ');
const initialRule = catalog => ({
  metric: catalog.metrics.find(m => m.id === 'delivered')?.id ?? catalog.metrics[0].id,
  op: '>=', expected: '1',
});
function defaultReading(catalog, project, variable) {
  const [kind, id, field] = variable.split('.');
  if (project.lab?.inputs.length) return { metric: 'labOutput', op: 'observe', expected: '',
    ...(kind === 'input' ? { flowId: id } : {}) };
  if (kind === 'flow' && field === 'input') {
    const flow = project.flows.find(f => f.id === id);
    const x = flow && byKey(project, flow.traffic.protocol);
    const version = x && assigned(project.nodes.find(n => n.id === flow.target), x, 'receive');
    const reading = version && catalog.metrics.find(m => m.id.startsWith('reading.' + version + '.'));
    if (reading) return { metric: reading.id, op: 'observe', flowId: id, expected: '' };
  }
  return initialRule(catalog);
}
function defaultComparison(catalog) {
  const options = catalog.variables.filter(v => v.min < v.max);
  const input = options.find(v => /^flow\.[^.]+\.input\./.test(v.id));
  const first = input ?? options.find(v => v.id.endsWith('.ttl')) ??
    options.find(v => v.id.endsWith('.delayMs')) ?? options[0];
  if (!first) return { variable: '', values: '' };
  const baseline = input ? 0 : first.min;
  const second = first.current === baseline ? baseline + 1 : baseline;
  return { variable: first.id, values: [first.current, second].join(', ') };
}
const input = (label, value, change, placeholder = '') => html`<input type="text" aria-label=${label}
  .value=${live(String(value))} placeholder=${placeholder} @input=${e => change(e.target.value)}>`;

function ruleEditor(ctx, rule, i) {
  const { form, catalog, ui, refresh } = ctx;
  const label = '规则 ' + (i + 1);
  const metric = catalog.metrics.find(m => m.id === rule.metric);
  const { nodes, lab } = ui.draft.data;
  const flows = [...(lab?.inputs ?? []), ...ui.draft.data.flows];
  const flow = flows.find(f => f.id === rule.flowId);
  const change = fields => { Object.assign(rule, fields); refresh(); };
  return html`<div class="study-rule">
    <div class="study-rule-line">
      <b>${i + 1}</b>
      ${select(label + ' 指标', rule.metric, catalog.metrics.map(m => [m.id, metricTitle({}, m)]),
        id => change({ metric: id, nodeId: '', flowId: '', ordinal: '' }))}
      ${select(label + ' 条件', rule.op, Object.entries(operators), op => change({ op }))}
      ${rule.op !== 'observe' ? input(label + ' 期望', rule.expected, v => { rule.expected = v; },
        form.variable ? '统一值或各组期望' : '期望值') : html`<small>只记录实测值</small>`}
      ${button('Trash2', '删除' + label, () => { form.rules.splice(i, 1); refresh(); }, '', form.rules.length <= 1)}
    </div>
    ${metric.node || metric.packet ? html`<div class="row wrap study-scope">
      ${metric.node ? select(label + ' 设备', rule.nodeId || '', [['', '全部设备'], ...nodes.map(n => [n.id, n.id])],
        nodeId => change({ nodeId })) : nothing}
      ${metric.packet ? select(label + ' 流', rule.flowId || '', [['', '全部通信流'],
        ...flows.map(f => [f.id, f.id + ' · ' + (f.body ? f.nodeId + ' / ' + f.portId : f.source + ' → ' + f.target)])],
        flowId => change({ flowId, ordinal: '' })) : nothing}
      ${metric.packet && flow ? select(label + ' 包序号', rule.ordinal || '',
        packetOptions(form, flow, rule.ordinal),
        ordinal => change({ ordinal })) : nothing}
    </div>` : nothing}
    <small>${metric.description}</small>
  </div>`;
}

export function challengePanel(ui) {
  const c = ui.challenge;
  const busy = !!ui.session.active;
  const reveal = () => {
    c.revealed = c.revealed === c.hints.length ? 0 : c.revealed + 1;
    ui.draw();
  };
  const inspect = report => { ui.pause(); new StudyDialog(ui, c, report).open(); };
  return html`<section class="challenge" aria-label="故障排查">
    <div class="section-title"><h3>故障排查 · ${c.level}</h3>
      <button class="text" ?disabled=${busy} @click=${() => { ui.challenge = null; ui.draw(); }}>退出挑战</button>
    </div>
    <strong>${c.name}</strong>
    <p>${c.summary}</p>
    ${c.hints.slice(0, c.revealed).map((hint, i) => html`<p><b>${i === 2 ? '参考答案' : '提示 ' + (i + 1)}</b> ${hint}</p>`)}
    <div class="row wrap">
      <button class="primary" ?disabled=${busy || ui.old} @click=${() => inspect()}>检查修复</button>
      <button class="text" @click=${reveal}>${['提示 1', '提示 2', '查看参考修复', '收起提示'][c.revealed]}</button>
    </div>
    ${c.report ? html`<button class="text" ?disabled=${busy} @click=${() => inspect(c.report)}>
      ${icon('History', 14)}查看核对记录 · ${c.report.verdict}</button>` : nothing}
  </section>`;
}

function fixedRules({ challenge, checked, catalog }) {
  const { study, eligible, note } = checked;
  const variable = catalog.variables.find(v => v.id === study.sweep?.variable);
  return html`<h3>${challenge.name}</h3>
    <p>${challenge.summary}</p><p class="muted">${note}</p>
    ${eligible ? html`<h3>${icon('Lock')}固定判据 · ${study.name}</h3>
      <p>${variable ? variable.label + unit(variable.unit) + ' · ' + study.sweep.values.join(' / ') : '当前工程 · 单轮判定'}</p>
      ${table(['指标及范围', '期望'], study.rules.map(rule => [
        metricTitle(rule, catalog.metrics.find(m => m.id === rule.metric)),
        target({ ...rule, expected: Array.isArray(rule.expected) ? rule.expected.join(' / ') : rule.expected }),
      ]))}
      <p class="muted">全部组通过且修复位置与配置符合要求，才会标记为已修复。普通实验结果不计入挑战。</p>` :
      html`<strong>超出修复范围，请撤销无关改动后再检查。</strong>`}
  `;
}

class StudyDialog {
  examples = [];
  message = '';
  error = '';
  busy = false;

  constructor(ui, challenge = null, report = null) {
    this.ui = ui;
    this.challenge = challenge;
    this.report = report;
    this.showResults = !!report;
    this.key = ui.draft.key;
    this.documentId = ui.documentId;
  }

  async open() {
    const controller = this.controller = new AbortController();
    const dialog = showDialog(this.challenge ? '检查修复' : '对比参数', (done, refresh) => {
      this.done = done;
      this.refresh = refresh;
      return html`<div class="row wrap study-context"><b>${this.ui.name}</b>
        <small>${this.ui.draft.data.nodes.length} 台设备 · ${this.ui.draft.data.flows.length} 条通信流 · 使用当前草稿，保留原工程</small>
      </div>${this.showResults ? results(this) : this.checked ? fixedRules(this) : this.form ? edit(this) : nothing}`;
    }, () => this.footer(), 'study-dialog', done => {
      if (this.ui.studyBatch) this.stop();
      else done();
    });
    if (!this.catalog && !this.showResults) {
      void this.prepare(async signal => {
        const project = this.ui.draft.data;
        const [catalog, checked] = await Promise.all([
          studyRequest('catalog', { project }, signal),
          this.challenge && challengeRequest(this.challenge.id, project, AbortSignal.any([signal, AbortSignal.timeout(30000)])),
        ]);
        signal.throwIfAborted();
        if (this.challenge) {
          this.checked = checked;
          if (checked.eligible === true) this.form = editStudy(checked.study);
        } else {
          const comparison = defaultComparison(catalog);
          this.form = { name: '我的实验', ...comparison, rules: [defaultReading(catalog, project, comparison.variable)] };
        }
        this.catalog = catalog;
      }, '正在读取可用指标和变量…');
    }
    if (!this.challenge && !this.examples.length) {
      studyExamples().then(list => {
        if (controller.signal.aborted || !Array.isArray(list)) return;
        this.examples = list;
        this.refresh();
      }).catch(() => {}); // An optional example directory must not block a custom plan.
    }
    await dialog;
    controller.abort();
    this.busy = false;
  }

  async prepare(action, message = '正在检查对比设置…') {
    const { signal } = this.controller;
    this.message = message;
    this.error = '';
    this.busy = true;
    this.refresh();
    try {
      await action(signal);
    } catch (error) {
      if (!signal.aborted) this.error = describe(error);
    } finally {
      if (!signal.aborted) {
        this.busy = false;
        if (this.error || this.message === message) this.message = '';
        this.refresh();
      }
    }
  }

  async validate(study, signal) {
    const project = this.ui.draft.data;
    const plan = await studyRequest('plan', { project, study }, signal);
    signal.throwIfAborted();
    checkRows(project, study, plan.rows);
  }

  load(read) {
    this.prepare(async signal => {
      const study = await read();
      signal.throwIfAborted();
      await this.validate(study, signal);
      this.form = editStudy(study);
      this.lastSweep = undefined;
      this.message = '已套用对比设置，请核对参数。尚未运行。';
    });
  }

  save() {
    this.prepare(async signal => {
      const study = makeStudy(this.form, this.catalog);
      await this.validate(study, signal);
      download(study.name + '.study.json', JSON.stringify(study, null, 2));
      this.message = '已导出对比设置，工程请另行保存。';
    });
  }

  stop() {
    this.ui.studyBatch?.stop();
    this.message = '正在停止…';
    this.refresh();
  }

  async execute(existing = null) {
    const { ui, catalog, form } = this;
    if (this.busy || ui.session.active) return;
    let study;
    try {
      if (this.documentId !== ui.documentId || this.key !== ui.draft.key) throw new Issue('请重新检查当前工程');
      if (this.challenge && (this.challenge !== ui.challenge || this.checked?.eligible !== true || existing)) {
        throw new Issue('请重新进入挑战');
      }
      study = this.challenge ? this.checked.study : makeStudy(form, catalog);
    } catch (error) {
      this.error = describe(error);
      this.refresh();
      return;
    }
    const project = structuredClone(ui.draft.data);
    const count = study.sweep?.values.length ?? 1;
    this.point = '';
    const variable = catalog.variables.find(v => v.id === form.variable);
    const batch = ui.studyBatch = new StudyBatch(ui.session, (row, phase) => {
      this.message = '第 ' + (row.index + 1) + ' / ' + count + ' 组 · ' + phase;
      this.showResults = true;
      report.lastIndex = row.index;
      this.report = report;
      this.refresh();
    });
    const report = {
      study, rows: batch.rows, metric: 0, variable, chart: variable?.max === 1 && variable.min === 0 ? 'bar' : 'line',
      source: existing ? '已有整网回放' : '本机整网运行',
      topology: project.nodes.length + ' 台设备、' + project.links.length + ' 条链路、' + project.flows.length + ' 条通信流',
    };
    this.busy = true;
    this.message = '正在检查全部参数…';
    this.error = '';
    this.refresh();
    try {
      await batch.execute(project, study, ui.draft.trusted, existing);
      this.message = '已完成 ' + count + (study.rules.every(r => r.op === 'observe') ? ' 组对比' : ' 组判定');
    } catch (error) {
      if (batch.controller.signal.aborted) this.message = '已停止，保留 ' + batch.rows.length + ' 组结果';
      else this.error = [this.message, describe(error)].join(' · ');
    } finally {
      ui.studyBatch = null;
      this.busy = false;
      if (this.challenge && this.challenge === ui.challenge && this.documentId === ui.documentId && this.key === ui.draft.key) {
        report.verdict = challengeVerdict(this.checked, report.rows);
        report.challenge = this.challenge.name;
        report.repaired = this.checked.repaired === true;
        this.challenge.report = report;
      }
      this.refresh();
      ui.draw();
    }
  }

  footer() {
    const { ui, form, busy } = this;
    const ready = ui.online && ui.session.build !== 'd1-synthetic';
    const canEvaluate = !this.challenge && !form?.variable && ui.run && !ui.stale && ui.run.result.build !== 'd1-synthetic';
    const trust = async () => {
      this.done();
      await ui.trust();
      if (!this.challenge) openStudy(ui);
      else if (ui.challenge === this.challenge) new StudyDialog(ui, this.challenge).open();
    };
    const toggle = () => {
      this.showResults = !this.showResults;
      this.message = this.error = '';
      this.refresh();
    };
    const status = this.error || this.message || this.report?.verdict || (!ready ? '请连接本机仿真服务' :
      ui.old ? '正在查看冻结工程，返回草稿后可运行' : ui.errors[0]?.message ||
      (!ui.draft.trusted ? '重新运行前请先审阅源码' : '导入和检查对比设置不会运行工程'));
    return html`<span class="study-status" role=${this.error ? 'alert' : 'status'}>${status}</span>
      ${ui.studyBatch ? html`<button class="danger" ?disabled=${ui.studyBatch.controller.signal.aborted}
        @click=${() => this.stop()}>${icon('Square', 14)}停止实验</button>` : html`
        ${this.showResults ? html`
          <button @click=${() => download(this.report.study.name + '.md', studyMarkdown(this.report), 'text/markdown')}>
            ${icon('FileText')}导出 Markdown</button>
          ${this.report.variable && this.report.rows.length ? html`
            <button @click=${event => exportPlot(this.report, event.currentTarget.closest('dialog'))}>
              ${icon('Download')}导出黑白图</button>` : nothing}
        ` : nothing}
        ${this.report && !this.challenge ? html`<button ?disabled=${busy} @click=${toggle}>
          ${this.showResults ? '编辑参数' : '查看上次结果'}</button>` : nothing}
        ${!form || this.showResults ? html`<button class="primary" @click=${() => this.done()}>关闭</button>` : html`
          ${canEvaluate ? html`<button ?disabled=${busy || !ready} @click=${() => this.execute(ui.run)}>判定当前回放</button>` : nothing}
          ${!ui.draft.trusted ? html`<button class="primary" ?disabled=${busy || ui.old} @click=${trust}>
            ${icon('ShieldQuestion')}审阅源码</button>` : html`
            <button class="primary" ?disabled=${busy || !ready || !!ui.errors.length || ui.old}
              @click=${() => this.execute()}>${icon('Play', 14)}${this.challenge ? '运行并核对' : form.variable ? '开始对照' : '运行并判定'}</button>`}
        `}
      `}`;
  }
}

export function openStudy(ui) {
  ui.pause();
  if (ui.study?.key !== ui.draft.key || ui.study.documentId !== ui.documentId) ui.study = new StudyDialog(ui);
  return ui.study.open();
}

function edit(ctx) {
  const { form, catalog, refresh, examples, busy } = ctx;
  const { variables, maxRules, maxRows } = catalog;
  const variable = variables.find(v => v.id === form.variable);
  const setVariable = id => {
    const v = variables.find(v => v.id === id);
    form.variable = id;
    form.values = v ? (v.min === 0 && v.max === 1 ? '0, 1' : String(v.current)) : '';
    refresh();
  };
  return html`<fieldset ?disabled=${busy}>
    <div class="study-files">
      <label class="field">对比名称${input('对比名称', form.name, v => { form.name = v; })}</label>
      ${examples.length ? html`<label class="field">套用对比示例 · 需先打开匹配的工程
        ${select('对比示例', '', [['', '选择示例…'], ...examples.map(s => [s.id, s.name + ' · ' + s.scenario])],
          id => { if (id) ctx.load(() => studyExamples(id)); })}</label>` : nothing}
      <input type="file" aria-label="选择对比文件" accept=".json,application/json" hidden @change=${e => {
        const file = e.target.files[0];
        e.target.value = '';
        if (file) ctx.load(async () => {
          if (file.size > limits.maxInputBytes) throw new Issue('对比设置文件过大');
          return parseJSON(await file.text());
        });
      }}>
      <button @click=${e => e.currentTarget.parentElement.querySelector('input[type=file]').click()}>${icon('Upload')}导入对比设置</button>
      <button @click=${() => ctx.save()}>${icon('Download')}导出对比设置</button>
    </div>
    <div class="row wrap study-mode">
      ${[['单轮判定', false], ['单变量对照', true]].map(([text, sweep]) => html`
        <button aria-pressed=${!!variable === sweep} class=${!!variable === sweep ? 'primary' : ''}
          ?disabled=${sweep && !variables.length} @click=${() => {
            if (!!variable === sweep) return;
            if (sweep) {
              Object.assign(form, ctx.lastSweep ?? defaultComparison(catalog));
              refresh();
            } else {
              ctx.lastSweep = { variable: form.variable, values: form.values };
              setVariable('');
            }
          }}>${text}</button>`)}
      <small>${variable ? '按填写顺序逐组运行，每组只改这一项。' : '可重新运行，也可判定当前完整回放。'}</small>
    </div>
    ${variable ? html`<div class="study-sweep">
      <label class="field">对照变量${select('对照变量', variable.id,
        variables.map(v => [v.id, v.label + unit(v.unit)]), setVariable)}
        <small>${variable.id} · 当前 ${variable.current}${unit(variable.unit)}</small></label>
      <label class="field">变量取值 · 2 至 ${maxRows} 个不同整数
        ${input('变量取值', form.values, v => {
          form.values = v;
          if (variable.id.endsWith('.count')) refresh();
        }, '用逗号或空格分隔')}
        <small>范围 ${variable.min}–${variable.max}${unit(variable.unit)} · 用逗号或空格分隔</small></label>
    </div>` : nothing}
    <div class="row wrap">
      <h3>判定条件</h3>
      <small>${variable ? '期望可填一个数，或按组填写多个数。' : '选择指标、比较条件和期望值。'}</small>
      <button class="right" ?disabled=${form.rules.length >= maxRules}
        @click=${() => { form.rules.push(initialRule(catalog)); refresh(); }}>${icon('Plus')}添加规则</button>
    </div>
    <div class="study-rules">${form.rules.map((rule, i) => ruleEditor(ctx, rule, i))}</div>
  </fieldset>`;
}

function exportPlot(report, dialog) {
  const line = dialog.querySelector('svg.study-line');
  // Serialize the rendered plot with the same axes, gaps and labels as the screen.
  const content = line ? new XMLSerializer().serializeToString(line).replace(/<!--[\s\S]*?-->/g, '') : studySvg(report);
  download(report.study.name + '.svg', content, 'image/svg+xml');
}

function curve(ctx, { x, y }) {
  const { points, path, ticks } = curveData(ctx.report);
  const missing = points.filter(p => p.actual === null).map(p => p.value);
  const readout = p => '第 ' + (p.index + 1) + ' 组 · ' + x + ' = ' + p.value + ' · ' + y + ' = ' + p.actual;
  const read = p => () => { ctx.point = readout(p); ctx.refresh(); };
  const fit = s => [...s].reduce((w, c) => w + (c.codePointAt(0) > 127 ? 16 : 10), 0) > 780 ? 780 : nothing;
  return html`<div class="study-line-wrap">
    <svg class="study-line" viewBox="0 0 860 264" width="860" height="264"
      font-family="sans-serif" font-size="14" fill="#222" role="group" aria-label=${x + ' 与 ' + y + ' 折线图'}>
      <title>${x} → ${y} · 折线图</title>
      <rect width="860" height="264" fill="white"></rect>
      <text x="24" y="21" textLength=${fit(y)} lengthAdjust="spacingAndGlyphs">${y}</text>
      ${ticks.map(t => svg`<line x1="96" x2="810" y1=${t.y} y2=${t.y} stroke="#ddd"></line>
        <text x="84" y=${t.y + 5} text-anchor="end">${t.label}</text>`)}
      <path d="M96 44V180H810" fill="none" stroke="#333"></path>
      ${points.filter(p => p.label).map(p => svg`
        <path d=${'M' + p.x + ' 180v5'} stroke="#333"></path>
        <text x=${p.x} y="202" text-anchor="middle">${p.value}</text>`)}
      <text x="430" y="227" text-anchor="middle" textLength=${fit(x)} lengthAdjust="spacingAndGlyphs">${x}</text>
      <path d=${path} stroke="#222" stroke-width="2.5" stroke-linejoin="round" fill="none"></path>
      ${points.filter(p => p.actual !== null).map(p => svg`
        <circle cx=${p.x} cy=${p.y} r="4.5" fill="white" stroke="#111" stroke-width="2" tabindex="0"
          aria-label=${readout(p)} @pointerenter=${read(p)} @focus=${read(p)}>
          <title>${readout(p)}</title>
        </circle>`)}
      <text x="24" y="253" font-size="12">NetLab · 已完成 ${points.length} / ${ctx.report.study.sweep.values.length} 组</text>
      ${missing.length ? svg`<text x="830" y="253" text-anchor="end" font-size="12">无样本 · ${missing.join(' / ')}</text>` : nothing}
    </svg>
  </div><output>${ctx.point || '悬停或用 Tab 聚焦数据点查看精确值。无样本处断开。'}</output>`;
}

function chart(ctx) {
  const { study, rows, metric } = ctx.report;
  const data = series(ctx.report);
  const { x, bars, zero } = data;
  const update = props => { Object.assign(ctx.report, props); ctx.point = ''; ctx.refresh(); };
  return html`<figure class="study-plot">
    <figcaption class="row wrap">
      ${study.rules.length > 1 ? html`<b>${x}</b>${icon('ArrowRight')}
        ${select('绘图指标', metric, rows[0].results.map((r, i) => [i, (i + 1) + ' · ' + metricTitle(study.rules[i], r)]),
          i => update({ metric: +i }))}` : ctx.report.chart === 'bar' ?
        html`<b>${x}</b>${icon('ArrowRight')}${data.y}` : nothing}
      <div class="row right">
        ${[['line', '折线图'], ['bar', '条形图']].map(([key, label]) => html`
          <button aria-pressed=${ctx.report.chart === key} class=${ctx.report.chart === key ? 'active' : ''}
            @click=${() => update({ chart: key })}>${label}</button>`)}
      </div>
    </figcaption>
    ${ctx.report.chart === 'line' ? curve(ctx, data) : bars.map(bar => html`<div class="study-bar">
      <span>${bar.value}</span>
      <div><i style=${'left:' + zero + '%'}></i>
        ${bar.width === null ? nothing : html`<b style=${'left:' + bar.start + '%;width:' + bar.width + '%'}></b>`}</div>
      <strong>${bar.actual}</strong>
    </div>`)}
  </figure>`;
}

function results(ctx) {
  const { study, rows, variable } = ctx.report;
  const verdict = ctx.report.verdict ? html`<div class="study-verdict">
    <h3>${ctx.report.verdict} · ${ctx.report.challenge}</h3>
    <p>${challengeSummary(ctx.report)}</p>
  </div>` : nothing;
  if (!rows.length) return html`${verdict}<p class="muted">还没有完成判定的组。</p>`;
  const jump = (row, seq) => { ctx.done(); ctx.ui.viewEvidence(row.replay, seq); };
  const item = (row, r) => html`<div class="study-reading">
    <div><b>${observed(r)}</b>${r.actual !== null && r.op !== 'observe' && study.rules.length > 1 ?
      ' · ' + outcomes[r.status] : nothing}</div>
    ${r.op === 'observe' ? nothing : html`<small>期望 ${target(r)}</small>`}
    ${r.seq === null ? html`<small>无对应事件</small>` : html`
      <button class="text" ?disabled=${ctx.busy} @click=${() => jump(row, r.seq)}>
        ${icon('Focus', 14)}#${r.seq} · ${r.tMs} ms</button>`}
    ${r.note ? html`<small>${r.note}</small>` : nothing}
  </div>`;
  return html`<div class="study-results">
    ${verdict}
    <div class="row wrap"><h3>${study.name}</h3><span>${rows.length} / ${study.sweep?.values.length ?? 1} 组</span>
      <small>整轮实测 · 点击事件编号定位，返回草稿后可继续编辑</small>
    </div>
    ${variable ? chart(ctx) : nothing}
    ${durationNote(rows) ? html`<p class="muted">${icon('Info', 14)} ${durationNote(rows)}</p>` : nothing}
    ${table([variable ? variable.label + unit(variable.unit) : '单轮', '结论',
      ...rows[0].results.map((r, i) => (i + 1) + ' · ' + metricTitle(study.rules[i], r))],
    rows.map(row => [html`<b>${row.value ?? '当前工程'}</b>
      <small>结束 ${row.replay.result.endMs} ms</small>
      <button class="text" title=${row.replay.runId} ?disabled=${ctx.busy}
        @click=${() => jump(row, row.replay.events.length)}>回放 · ${row.replay.runId.slice(0, 8)}</button>`,
      outcomes[row.status], ...row.results.map(r => item(row, r))]))}
    ${rows.filter(row => row.warnings.length).map(row =>
      html`<p class="muted">第 ${row.index + 1} 组 · ${row.warnings.join(' · ')}</p>`)}
  </div>`;
}
