import { html, nothing, icon, button, select, table, showDialog, download, live } from './ui.js';
import { Issue, parseJSON, limits } from './contract.js';
import { studyRequest, studyExamples } from './transport.js';
import { StudyBatch, operators, outcomes, makeStudy, editStudy, checkRows } from './study.js';
import { unit, metricTitle, observed, target, series, studyMarkdown, studySvg } from './study-report.js';

const describe = error => [error.message, error.path].filter(Boolean).join(' · ');
const initialRule = catalog => ({
  metric: catalog.metrics.find(m => m.id === 'delivered')?.id ?? catalog.metrics[0].id,
  op: '>=', expected: '1',
});
const input = (label, value, change, placeholder = '') => html`<input type="text" aria-label=${label}
  .value=${live(String(value))} placeholder=${placeholder} @input=${e => change(e.target.value)}>`;

function ruleEditor(ctx, rule, i) {
  const { form, catalog, ui, refresh } = ctx;
  const label = '规则 ' + (i + 1);
  const metric = catalog.metrics.find(m => m.id === rule.metric);
  const { nodes, flows } = ui.draft.data;
  const flow = flows.find(f => f.id === rule.flowId);
  const change = fields => { Object.assign(rule, fields); refresh(); };
  return html`<div class="study-rule">
    <div class="study-rule-line">
      <b>${i + 1}</b>
      ${select(label + ' 指标', rule.metric, catalog.metrics.map(m => [m.id, m.label + unit(m.unit)]),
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
        ...flows.map(f => [f.id, f.id + ' · ' + f.source + ' → ' + f.target])],
        flowId => change({ flowId, ordinal: '' })) : nothing}
      ${metric.packet && flow ? select(label + ' 包序号', rule.ordinal || '',
        [['', '全部包'], ...Array.from({ length: Math.min(flow.count, limits.maxPackets) }, (_, i) => [i + 1, '第 ' + (i + 1) + ' 包'])],
        ordinal => change({ ordinal })) : nothing}
    </div>` : nothing}
    <small>${metric.description}</small>
  </div>`;
}

class StudyDialog {
  examples = [];
  message = '';
  error = '';
  busy = false;

  constructor(ui) {
    this.ui = ui;
    this.key = ui.draft.key;
    this.documentId = ui.documentId;
  }

  async open() {
    const controller = this.controller = new AbortController();
    const dialog = showDialog('实验方案', (done, refresh) => {
      this.done = done;
      this.refresh = refresh;
      return html`<div class="row wrap study-context"><b>${this.ui.name}</b>
        <small>${this.ui.draft.data.nodes.length} 台设备 · ${this.ui.draft.data.flows.length} 条通信流 · 使用当前草稿，保留原工程</small>
      </div>${this.showResults ? results(this) : this.form ? edit(this) : nothing}`;
    }, () => this.footer(), 'study-dialog', done => {
      if (this.ui.studyBatch) this.stop();
      else done();
    });
    if (!this.catalog) {
      void this.prepare(async signal => {
        const catalog = await studyRequest('catalog', { project: this.ui.draft.data }, signal);
        signal.throwIfAborted();
        this.form = { name: '我的实验', variable: '', values: '', rules: [initialRule(catalog)] };
        this.catalog = catalog;
      }, '正在读取可用指标和变量…');
    }
    if (!this.examples.length) {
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

  async prepare(action, message = '正在检查方案…') {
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
      this.message = '已套用方案，请核对参数。尚未运行。';
    });
  }

  save() {
    this.prepare(async signal => {
      const study = makeStudy(this.form, this.catalog);
      await this.validate(study, signal);
      download(study.name + '.study.json', JSON.stringify(study, null, 2));
      this.message = '已导出方案，工程请另行保存。';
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
      study = makeStudy(form, catalog);
    } catch (error) {
      this.error = describe(error);
      this.refresh();
      return;
    }
    const project = structuredClone(ui.draft.data);
    const count = study.sweep?.values.length ?? 1;
    const batch = ui.studyBatch = new StudyBatch(ui.session, (row, phase) => {
      this.message = '第 ' + (row.index + 1) + ' / ' + count + ' 组 · ' + phase;
      this.showResults = true;
      report.lastIndex = row.index;
      this.report = report;
      this.refresh();
    });
    const report = {
      study, rows: batch.rows, metric: 0, variable: catalog.variables.find(v => v.id === form.variable),
      source: existing ? '已有整网回放' : '本机整网运行',
      topology: project.nodes.length + ' 台设备、' + project.links.length + ' 条链路、' + project.flows.length + ' 条通信流',
    };
    this.busy = true;
    this.message = '正在检查全部参数…';
    this.error = '';
    this.refresh();
    try {
      await batch.execute(project, study, ui.draft.trusted, existing);
      this.message = '已完成 ' + count + ' 组判定';
    } catch (error) {
      if (batch.controller.signal.aborted) this.message = '已停止，保留 ' + batch.rows.length + ' 组结果';
      else this.error = [this.message, describe(error)].join(' · ');
    } finally {
      ui.studyBatch = null;
      this.busy = false;
      this.refresh();
      ui.draw();
    }
  }

  footer() {
    const { ui, form, busy } = this;
    const ready = ui.online && ui.session.build !== 'd1-synthetic';
    const canEvaluate = !form?.variable && ui.run && !ui.stale && ui.run.result.build !== 'd1-synthetic';
    const trust = async () => {
      this.done();
      await ui.trust();
      openStudy(ui);
    };
    const toggle = () => {
      this.showResults = !this.showResults;
      this.message = this.error = '';
      this.refresh();
    };
    const status = this.error || this.message || (!ready ? '请连接本机仿真服务' :
      ui.old ? '正在查看冻结工程，返回草稿后可运行' : ui.errors[0]?.message ||
      (!ui.draft.trusted ? '重新运行前请先审阅源码' : '导入和检查方案不会运行工程'));
    return html`<span class="study-status" role=${this.error ? 'alert' : 'status'}>${status}</span>
      ${ui.studyBatch ? html`<button class="danger" ?disabled=${ui.studyBatch.controller.signal.aborted}
        @click=${() => this.stop()}>${icon('Square', 14)}停止实验</button>` : html`
        ${this.showResults ? html`
          <button @click=${() => download(this.report.study.name + '.md', studyMarkdown(this.report), 'text/markdown')}>
            ${icon('FileText')}导出 Markdown</button>
          ${this.report.variable && this.report.rows.length ? html`
            <button @click=${() => download(this.report.study.name + '.svg', studySvg(this.report), 'image/svg+xml')}>
              ${icon('Download')}导出黑白图</button>` : nothing}
        ` : nothing}
        ${this.report ? html`<button ?disabled=${busy} @click=${toggle}>
          ${this.showResults ? '编辑方案' : '查看上次结果'}</button>` : nothing}
        ${!form || this.showResults ? html`<button class="primary" @click=${() => this.done()}>关闭</button>` : html`
          ${canEvaluate ? html`<button ?disabled=${busy || !ready} @click=${() => this.execute(ui.run)}>判定当前回放</button>` : nothing}
          ${!ui.draft.trusted ? html`<button class="primary" ?disabled=${busy || ui.old} @click=${trust}>
            ${icon('ShieldQuestion')}审阅源码</button>` : html`
            <button class="primary" ?disabled=${busy || !ready || !!ui.errors.length || ui.old}
              @click=${() => this.execute()}>${icon('Play', 14)}${form.variable ? '开始对照' : '运行并判定'}</button>`}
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
      <label class="field">方案名称${input('方案名称', form.name, v => { form.name = v; })}</label>
      ${examples.length ? html`<label class="field">套用内置方案 · 需先打开匹配的工程
        ${select('内置方案', '', [['', '选择方案…'], ...examples.map(s => [s.id, s.name + ' · ' + s.scenario])],
          id => { if (id) ctx.load(() => studyExamples(id)); })}</label>` : nothing}
      <input type="file" aria-label="选择方案文件" accept=".json,application/json" hidden @change=${e => {
        const file = e.target.files[0];
        e.target.value = '';
        if (file) ctx.load(async () => {
          if (file.size > limits.maxInputBytes) throw new Issue('方案文件过大');
          return parseJSON(await file.text());
        });
      }}>
      <button @click=${e => e.currentTarget.parentElement.querySelector('input[type=file]').click()}>${icon('Upload')}导入方案</button>
      <button @click=${() => ctx.save()}>${icon('Download')}导出方案</button>
    </div>
    <div class="row wrap study-mode">
      ${[['单轮判定', false], ['单变量对照', true]].map(([text, sweep]) => html`
        <button aria-pressed=${!!variable === sweep} class=${!!variable === sweep ? 'primary' : ''}
          ?disabled=${sweep && !variables.length} @click=${() => {
            if (!!variable !== sweep) setVariable(sweep ? variables[0].id : '');
          }}>${text}</button>`)}
      <small>${variable ? '按填写顺序逐组运行，每组只改这一项。' : '可重新运行，也可判定当前完整回放。'}</small>
    </div>
    ${variable ? html`<div class="study-sweep">
      <label class="field">对照变量${select('对照变量', variable.id,
        variables.map(v => [v.id, v.label + unit(v.unit)]), setVariable)}
        <small>${variable.id} · 当前 ${variable.current}${unit(variable.unit)}</small></label>
      <label class="field">变量取值 · 2 至 ${maxRows} 个不同整数
        ${input('变量取值', form.values, v => { form.values = v; }, '用逗号或空格分隔')}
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

function chart(ctx) {
  const { study, rows, metric } = ctx.report;
  const { x, bars, zero } = series(ctx.report);
  return html`<figure class="study-plot">
    <figcaption class="row wrap">
      <b>${x}</b>${icon('ArrowRight')}
      ${select('绘图指标', metric, rows[0].results.map((r, i) => [i, (i + 1) + ' · ' + metricTitle(study.rules[i], r)]),
        i => { ctx.report.metric = +i; ctx.refresh(); })}
      <small class="right">按运行顺序 · 条长表示实测值</small>
    </figcaption>
    ${bars.map(bar => html`<div class="study-bar">
      <span>${bar.value}</span>
      <div><i style=${'left:' + zero + '%'}></i>
        ${bar.width === null ? nothing : html`<b style=${'left:' + bar.start + '%;width:' + bar.width + '%'}></b>`}</div>
      <strong>${bar.actual}</strong>
    </div>`)}
  </figure>`;
}

function results(ctx) {
  const { study, rows, variable } = ctx.report;
  if (!rows.length) return html`<p class="muted">还没有完成判定的组。</p>`;
  const jump = (row, seq) => { ctx.done(); ctx.ui.viewEvidence(row.replay, seq); };
  const item = (row, r) => html`<div class="study-reading">
    <div><b>${observed(r)}</b>${r.actual === null ? '' : ' · ' + outcomes[r.status]}</div>
    <small>${r.op === 'observe' ? '仅观察' : '期望 ' + target(r)}</small>
    ${r.seq === null ? html`<small>无对应事件</small>` : html`
      <button class="text" ?disabled=${ctx.busy} @click=${() => jump(row, r.seq)}>
        ${icon('Focus', 14)}#${r.seq} · ${r.tMs} ms</button>`}
    ${r.note ? html`<small>${r.note}</small>` : nothing}
  </div>`;
  return html`<div class="study-results">
    <div class="row wrap"><h3>${study.name}</h3><span>${rows.length} / ${study.sweep?.values.length ?? 1} 组</span>
      <small>整轮实测 · 点击事件编号定位，返回草稿后可继续编辑</small>
    </div>
    ${variable ? chart(ctx) : nothing}
    ${table([variable ? variable.label + unit(variable.unit) : '单轮', '结论',
      ...rows[0].results.map((r, i) => (i + 1) + ' · ' + metricTitle(study.rules[i], r))],
    rows.map(row => [html`<b>${row.value ?? '当前工程'}</b>
      <button class="text" title=${row.replay.runId} ?disabled=${ctx.busy}
        @click=${() => jump(row, row.replay.events.length)}>回放 · ${row.replay.runId.slice(0, 8)}</button>`,
      outcomes[row.status], ...row.results.map(r => item(row, r))]))}
    ${rows.filter(row => row.warnings.length).map(row =>
      html`<p class="muted">第 ${row.index + 1} 组 · ${row.warnings.join(' · ')}</p>`)}
  </div>`;
}
