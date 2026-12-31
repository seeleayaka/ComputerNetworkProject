import { openSteps, inSteps } from './steps.js';
import { html, render, nothing, icon, button, toast, confirmAction, detail } from './ui.js';
import { Issue } from './contract.js';
import { Draft, addNodes, affected, byId, endpoint, problems, remove } from './project.js';
import { Replay } from './replay.js';
import { labLayer } from './task.js';
import { Session, SERVICE } from './transport.js';
import { setupPanel, batch } from './setup.js';
import { chooseGoal } from './lab-view.js';
import { objectiveHeading } from './objective.js';
import { inspector } from './inspect.js';
import { canvas, fit, zoomTools } from './canvas.js';
import { compare } from './compare.js';
import { protocol } from './protocol.js';
import { packets } from './packets.js';
import { timeline, follow } from './timeline.js';
import { review } from './editor.js';
import { labState, libraryPanel, libraryWorkspace, openLibrary, openDeviceTrial } from './library-view.js';
import { trialLibrary } from './capture.js';
import { chainError, exportChain } from './chain-view.js';
import { layerView } from './layer-view.js';
import { current, testRequest, locateExtension } from './extension-view.js';
import { byKey, trafficFor } from './extension-model.js';
import { eligibilityError } from './release.js';
import { experiments } from './experiments-view.js';
import * as actions from './actions.js';

const root = document.querySelector('#app'), modal = document.querySelector('#modal');
const picker = document.querySelector('#file');
const progress = { waiting: '等待确认', computing: '正在计算', cancelling: '正在取消' };

function fileTools(ui) {
  const busy = !!ui.session.active;
  return html`<div class="brand">
    <button class="brand-home" title="打开场景" aria-label="场景" @click=${() => ui.examples()} ?disabled=${busy}>
      <img src="./mark.svg" width="26" height="26" alt=""><b>NetLab</b>
    </button>
    ${button('FilePlus2', '新建工程', () => actions.load(ui, new Draft().data, '未命名工程'), 'right', busy)}
    ${button('FolderOpen', '导入工程或回放', () => picker.click(), '', busy)}
    ${button('Save', '保存工程 (Ctrl+S)', () => actions.save(ui))}
    ${button('X', '收起工具栏', () => ui.setPanel(''), 'mobile')}
  </div>`;
}

function runControls(ui) {
  const { session, draft } = ui;
  const busy = !!session.active;
  const status = ui.online ? session.build === 'd1-synthetic' ? '合成服务' :
    session.build === 'd2-lan-probe' ? '局域网联调' : '本机已连接' :
    session.status === 'connecting' ? '连接中' : '离线编辑';
  return html`<div class="run-controls">
    <div class="row commands">
      <button class="trust" ?disabled=${ui.old || busy} title="审阅与信任源码"
        @click=${() => ui.trust()}>${icon(draft.trusted ? 'ShieldCheck' : 'ShieldQuestion')}${draft.trusted ? '已信任' : '待审阅'}</button>
      <button class="check" ?disabled=${ui.old} @click=${() => ui.check()}>检查</button>
      ${busy ? html`<button class="danger" ?disabled=${session.active.phase === 'cancelling'} @click=${() => session.cancel()}>
        ${icon('Square', 13)}取消</button>` : html`<button class="primary run" aria-label="运行" title=${ui.online ?
          ui.errors[0]?.message || '运行本轮工程' : '请连接本机 Python 服务'}
          ?disabled=${!ui.online || !!ui.errors.length || ui.old} @click=${() => ui.start()}>${icon('Play', 13)}运行</button>`}
    </div>
    <div class="row status-line">
      <button class="connection text" title=${ui.online ? session.build : '连接本机服务'}
        @click=${() => ui.online ? ui.help() : ui.connect()}>
        ${icon(ui.online ? 'Server' : 'WifiOff', 14)}${status}
      </button>
      ${button('CircleHelp', '操作指南', () => ui.help(), 'right')}
    </div>
  </div>`;
}

function header(ui) {
  const graph = ui.view === 'topology';
  const { draft } = ui;
  return html`<header class="topbar">
    <button class="icon-button" title="设备与配置" aria-label="设备与配置" aria-expanded=${ui.sidebarVisible}
      @click=${() => ui.toggleSidebar()}>${icon('PanelLeft', 18)}</button>
    ${!graph ? html`<button class="back" @click=${() => ui.setView('topology')}>${icon('ArrowLeft')}网络拓扑</button>
      <i class="divider"></i>` : nothing}
    <div class="project-heading"><h1 title=${ui.name}>${graph ? ui.name : ui.view === 'protocol' ? '协议详情' : ui.view === 'layers' ? '分层仪表' : '对比两次结果'}
      ${graph && draft.dirty ? html`<span aria-label="尚未保存" title="尚未保存"> *</span>` : nothing}</h1>
      ${graph || ui.view === 'layers' ? objectiveHeading(ui) : nothing}
    </div>
    ${ui.baseline ? html`<div class="baseline row">
      <button class="text" aria-label="已固定基线" title="基线 · ${ui.baselineName} · ${ui.baseline.runId}" @click=${() => ui.setView('compare')}>${icon('Pin', 14)}<span>基线 · ${ui.baselineName}</span></button>
      ${button('PinOff', '清除基线', () => { ui.setBaseline(null); ui.draw(); })}
    </div>` : nothing}
    <div class="workspace-heading">
      <button class="lab-tool" title="实验" aria-label="实验" ?disabled=${!!ui.session.active}
        @click=${() => experiments(ui)}>${icon('FlaskConical', 17)}<span>实验</span></button>
      ${ui.view !== 'layers' ? html`<button class="lab-tool" title="分层仪表" aria-label="分层仪表"
        @click=${() => ui.openMeter()}>${icon('Activity', 17)}<span>分层仪表</span></button>` : nothing}
      <button class="lab-tool step-entry" title="分步动画" aria-label="分步动画" ?disabled=${!!ui.session.active}
        @click=${() => openSteps(ui)}>${icon('Layers3', 17)}<span>分步动画</span></button>
      <button class="lab-tool" title="协议库" aria-label="协议库" @click=${() => ui.openLibrary()}>
        ${icon('BookOpen', 17)}<span>协议库</span></button>
      ${graph && (draft.undoStack.length || draft.redoStack.length) ? html`<div class="row undo-tools">
        ${button('Undo2', '撤销 (Ctrl+Z)', () => ui.undo(false), '', ui.old || !draft.undoStack.length)}
        ${button('Redo2', '重做 (Ctrl+Y)', () => ui.undo(true), '', ui.old || !draft.redoStack.length)}
        <i class="divider"></i>
      </div>` : nothing}
      ${graph ? zoomTools(ui) : nothing}
      ${ui.view !== 'compare' && ui.view !== 'layers' ? html`
        ${button('PanelRight', '查看属性', () => ui.setPanel(ui.panel === 'right' ? '' : 'right'), ui.panel === 'right' ? 'active' : '')}
        ${ui.live ? button('PanelBottom', ui.logs ? '收起详情' : '展开详情', () => ui.toggleDock()) : nothing}
      ` : nothing}
    </div>
  </header>`;
}

function workspace(ui) {
  const error = ui.errors[0];
  return html`<main>
    ${header(ui)}${notice(ui)}
    ${!ui.old && error && ui.data.nodes.length ? html`<button class="error-strip" @click=${() => ui.check()}>
      ${icon('CircleAlert')}${error.message} · 共 ${ui.errors.length} 项</button>` : nothing}
    <div class="stage">
      ${ui.view === 'topology' ? canvas(ui) : ui.view === 'protocol' ? protocol(ui) :
        ui.view === 'layers' ? layerView(ui) : compare(ui)}
      ${ui.panel === 'right' && ui.view !== 'compare' ? inspector(ui) : nothing}
    </div>
    ${ui.view === 'compare' ? nothing : timeline(ui)}
  </main>`;
}

function notice(ui) {
  const busy = ui.session.active;
  const failure = ui.failure;
  const run = ui.run;
  const warnings = busy?.warnings?.length ? busy.warnings : run?.result.warnings ?? [];
  const synthetic = run?.result.build === 'd1-synthetic';
  if (!busy && !failure && !ui.stale && !synthetic && !warnings.length) return nothing;
  return html`<div class="notice-bar ${failure ? 'error' : ui.stale ? 'warning' : ''}">
    ${busy ? html`<span class="row">${icon('Activity')}${progress[busy.phase]} · ${busy.runId.slice(0, 8)}</span>` : nothing}
    ${failure ? html`<span>${failure.code || '提示'} · ${failure.message} ${failure.path}
      ${failure.line ? ' · 第 ' + failure.line + ' 行' : nothing}${run ? ' · 保留上次成功回放' : nothing}</span>
      ${failure.path ? html`<button class="text" @click=${() => actions.locate(ui, failure)}>定位</button>` : nothing}
      ${button('X', '关闭提示', () => { ui.failure = null; ui.draw(); })}` : nothing}
    ${ui.stale ? html`<b>${run.unverified ? '自动地址尚未核验 · 仅可回看，连接本机服务后请重新导入' :
      ui.beforePreview ? '正在查看参数对比的回放 · 冻结工程' : ui.old ? '正在查看旧回放 · 冻结工程' : '配置已变，需重算'}</b>
      <button class="text" data-cursor=${ui.run.state.seq} @click=${() => ui.old ? ui.showDraft() : ui.showPrevious()}>${ui.old ? '返回草稿' : run.unverified ? '只读回看' : '查看旧回放'}</button>` : nothing}
    ${synthetic ? html`<span class="tag">D1 合成样例 · 非实测</span>` : nothing}
    ${!synthetic && warnings.length ? html`<button class="text" @click=${() => detail('本轮提示', html`${warnings.map(w => html`<p>${w}</p>`)}`)}>
      ${icon('TriangleAlert')}${warnings[0]} ${warnings.length > 1 ? '等 ' + warnings.length + ' 项' : ''}</button>` : nothing}
  </div>`;
}

class Studio {
  draft = new Draft();
  draftLabels = new WeakMap();
  lab = labState();
  session = new Session((type, data) => this.receive(type, data));
  name = '未命名工程';
  documentId = 0;
  view = 'topology';
  left = 'devices';
  panel = '';
  selected = [];
  link = null;
  tool = 'pick';
  camera = { x: 0, y: 0, k: 1 };
  showLabels = true;
  logs = true;
  dock = 'packet';
  collapsed = false;
  palette = true;
  mobile = matchMedia('(max-width: 760px)');
  playing = false;
  speed = 1;
  eventSpeed = 1;
  playbackMode = 'time';
  filter = { node: '', trace: '', kind: '' };
  logScroll = 0;
  old = false;
  run = null;
  errors = problems(this.draft.data);

  layoutObserver = new ResizeObserver(entries => {
    for (const { target } of entries) {
      if (!target.isConnected) continue;
      if (target.id === 'trace-events') target.scrollLeft = target.scrollWidth;
      else if (!this.drag) this.fit();
    }
  });

  observeLayout() {
    const trace = document.getElementById('trace-events');
    const target = trace || document.getElementById('surface');
    if (target !== this.observed) {
      this.layoutObserver.disconnect();
      if (target) this.layoutObserver.observe(target);
      this.observed = target;
    }
    // History ends at the cursor. Preserve manual scrolling between steps.
    const event = trace && this.run.current;
    if (event && event !== this.traceEvent) trace.scrollLeft = trace.scrollWidth;
    this.traceEvent = event;
  }

  get online() { return this.session.status === 'ready'; }
  get stale() { return this.run && (!!this.beforePreview || this.run.unverified || this.run.key !== this.draft.key); }
  get live() { return this.stale && !this.old ? null : this.run; }
  get data() { return this.old ? this.run.project : this.draft.data; }

  get sidebarVisible() { return this.mobile.matches ? this.panel === 'left' : !this.collapsed; }

  draw() {
    render(html`<div class="work ${this.sidebarVisible ? 'with-sidebar' : ''} ${this.view === 'compare' ? 'comparing' : ''}">
      ${this.mobile.matches && this.panel ? html`<div class="shade" @click=${() => this.setPanel('')}></div>` : nothing}
      ${(this.view === 'library' ? libraryPanel : setupPanel)(this, fileTools(this), runControls(this))}
      ${this.view === 'library' ? libraryWorkspace(this, notice(this)) : workspace(this)}
    </div>`, root);
    this.observeLayout();
    if (this.view === 'layers' && !this.meter.selected) {
      const list = root.querySelector('.meter-list');
      if (list && (this.meterList !== list || this.meterEvent !== list.lastElementChild?.dataset.observe)) {
        list.scrollTop = list.scrollHeight;
        this.meterEvent = list.lastElementChild?.dataset.observe;
      }
      this.meterList = list;
    } else this.meterList = null;
  }

  toggleSidebar() {
    if (this.mobile.matches) this.setPanel(this.sidebarVisible ? '' : 'left');
    else {
      this.collapsed = !this.collapsed;
      this.draw();
    }
  }

  toggleDock() {
    this.logs = !this.logs;
    this.draw();
    follow(this);
  }

  showDock(key) {
    this.dock = key;
    if (key === 'packet') this.picked = false;
    this.logs = true;
    this.draw();
    if (key === 'events') follow(this);
  }

  connect() {
    if (location.origin !== SERVICE) return this.help();
    this.session.connect();
  }

  receive(type, data = {}) {
    if (this.studyBatch?.receive(type, data)) return;
    if (type === 'offline') {
      if (data.active) this.error(new Issue(data.message));
      else toast(data.message + '，仍可编辑、保存或回放');
    } else if (type === 'ready') {
      this.errors = problems(this.draft.data, this.session.budget);
      if (this.session.build !== 'd1-synthetic') this.failure = null;
      if (this.session.build !== 'd1-synthetic') void this.session.discover();
    } else if (type === 'chained') {
      this.chain.result = { steps: data.steps, input: data.active.experiment, runId: data.active.runId };
      this.chain.error = null;
      this.draw();
      document.querySelector('.step-result')?.scrollTo(0, 0);
      return;
    } else if (type === 'extension-tested') {
      const input = current(this) && testRequest(this);
      if (input && Object.entries(input).every(([k, v]) => JSON.stringify(data.active[k]) === JSON.stringify(v))) {
        this.extension.steps = data.steps;
        this.extension.selected = null;
        this.draw();
        document.querySelector('.ext-preview')?.scrollIntoView({ block: 'nearest' });
      } else toast('试验期间配置已变，请重新测试');
      return;
    } else if (type === 'tested') {
      const { active, result } = data;
      if (JSON.stringify(trialLibrary(this)) === JSON.stringify(active.protocols) &&
          ['protocol', 'role', 'callback'].every(k => this.lab[k] === active.case[k])) {
        this.lab.result = result;
        this.lab.testedInputs = active.case.inputs;
        this.lab.runId = active.runId;
        this.draw();
        document.querySelector('.trial-result')?.scrollIntoView({ block: 'nearest' });
      } else toast('试运行期间配置已变化，请重新试运行');
      return;
    } else if (type === 'error') {
      if (data.active.type === 'protocol.chain') return chainError(this, data.error);
      this.error(data.error);
      if (!modal.open && data.error.path?.startsWith('/extensions/') &&
        JSON.stringify(this.draft.data.extensions) === JSON.stringify(data.active.extensions ?? data.active.project?.extensions)) {
        return locateExtension(this, data.error);
      }
      const trial = data.active.type === 'protocol.test';
      if (!modal.open && data.error.path && (trial ?
          JSON.stringify(trialLibrary(this)) === JSON.stringify(data.active.protocols) :
          JSON.stringify(this.draft.data) === JSON.stringify(data.active.project))) {
        actions.locate(this, data.error, data.active.case);
      }
    } else if (type === 'cancelled') {
      toast('本轮已取消，保留上次成功回放');
    } else if (type === 'completed') {
      return this.openReplay(data.replay, '计算完成');
    }
    this.draw();
  }

  openReplay(run, action) {
    this.pause();
    this.beforePreview = run.unverified && this.run && !this.run.unverified ?
      { run: this.run, runName: this.runName, lesson: this.lesson, dock: this.dock, filter: this.filter } : null;
    this.run = run;
    this.runName = this.name;
    this.comparison = null;
    this.old = !!run.unverified;
    this.failure = null;
    this.fragment = this.logScroll = 0;
    this.filter = { node: '', trace: '', kind: '' };
    this.logs = true;
    this.dock = run.project.protocols ? 'decision' : 'packet';
    const flow = run.project.flows.find(f => f.traffic?.kind === 'extension');
    const layer = byKey(run.project, flow?.traffic.protocol)?.layer;
    if (run.project.lab) {
      this.meter = { layer: labLayer(run.project.lab) };
      this.dock = 'packet';
    } else if (layer || run.project.nodes.some(n => n.vlan)) {
      this.meter = { layer: ({ application: 'app', physical: 'line' })[layer] || layer || 'link' };
      this.dock = 'packet';
    }
    this.palette = false;
    this.picked = false;
    this.lesson = null;
    this.view = 'topology';
    this.panel = '';
    this.draw();
    this.fit();
    follow(this);
    toast(`${run.result.build === 'd1-synthetic' ? '教学回放' : action} · ${run.events.length} 条事件，已停在初态`);
  }

  viewEvidence(replay, seq) {
    this.pause();
    const { run, runName, lesson, dock, filter, logs, palette, selected, link, port } = this;
    this.beforePreview ??= { run, runName, lesson, dock, filter, logs, palette, selected, link, port };
    this.run = this.beforePreview.run === replay ? new Replay(replay.project, replay.message) : replay;
    this.runName = this.name;
    this.lesson = this.comparison = null;
    this.filter = { node: '', trace: '', kind: '' };
    this.logScroll = 0;
    this.view = 'topology';
    this.panel = '';
    this.dock = 'events';
    this.old = this.logs = true;
    this.picked = this.palette = false;
    this.seek(seq);
    this.fit();
  }

  async start() {
    if (!this.online || this.session.active || this.old) return;
    this.pause();
    if (!this.data.lab?.goal && !this.challenge?.inputGoal) {
      if (await chooseGoal(this, { start: true, inputs: true }) !== 'original') return;
    }
    if (!this.draft.trusted) return this.trust();
    this.failure = null;
    try { this.session.start(this.draft.data, true); } catch (err) { this.error(err); }
  }

  async trust() {
    this.pause();
    const p = this.draft.data;
    if (await review(p, this.run?.project || { programs: [] }) === 'trust' && this.draft.data === p) {
      this.draft.trusted = true;
      this.draw();
      toast(this.view === 'library' ? '已确认信任，可手动试运行或运行整网' : '已确认信任，点击运行开始计算');
    }
  }

  error(error) {
    this.failure = error;
    this.draw();
  }

  rememberDraft() {
    const { name, lesson, contrastEdit } = this;
    this.draftLabels.set(this.draft.data, { name, lesson, contrastEdit });
  }

  edit(fn, after) {
    if (this.old) return;
    try {
      this.rememberDraft();
      this.draft.edit(fn);
      after?.();
      this.changed();
    } catch (error) {
      this.failure = error;
      this.draw();
      toast([error.message, error.path].filter(Boolean).join(' · '), true);
    }
  }

  changed() {
    if (this.lastKey !== this.draft.key) {
      this.pause();
      if (this.challenge) this.challenge.report = null;
      this.plan = null;
      this.wire = null;
      this.pointer = null;
      this.lastKey = this.draft.key;
      this.lab.result = null;
      if (this.extension) {
        this.extension.steps = null;
        const x = current(this);
        if (!x) this.extension = null;
        else if (x.send !== this.extension.sendVersion) {
          this.extension.sendVersion = x.send;
          this.extension.input = trafficFor(x);
          this.extension.instrument = null;
        }
      }
      if (this.stale && this.view !== 'library') this.view = 'topology';
    }
    this.old = false;
    this.failure = null;
    this.errors = problems(this.data, this.session.budget);
    const blocked = eligibilityError(this.data);
    if (blocked) this.errors.unshift(blocked);
    this.selected = this.selected.filter(id => byId(this.data.nodes, id));
    if (!byId(this.data.links, this.link)) this.link = null;
    this.draw();
  }

  undo(redo) {
    if (this.old) return;
    this.rememberDraft();
    this.draft.undo(redo);
    Object.assign(this, this.draftLabels.get(this.draft.data));
    this.changed();
  }

  choose(tool) {
    if (this.old && tool !== 'pick' && tool !== 'pan') return;
    this.pause();
    this.tool = tool !== 'pick' && this.tool === tool ? 'pick' : tool;
    this.wire = null;
    this.pointer = null;
    this.panel = '';
    this.view = 'topology';
    this.draw();
  }

  add(counts, at = null) {
    let ids;
    this.edit(p => { ids = addNodes(p, counts, at, this.session.budget); }, () => {
      this.view = 'topology';
      this.panel = '';
      this.tool = 'pick';
      this.selected = ids.length === 1 ? ids : [];
      if (ids.length === 1 && !at) this.panel = 'right';
      this.link = null;
      this.port = '';
    });
    if (!at && ids) this.fit();
  }

  async remove(target) {
    if (this.old) return;
    const links = affected(this.data, target);
    const title = target.nodes?.join('、') || (target.port ? endpoint(target.port) : target.linkId);
    const plans = this.data.actions.filter(a => links.some(l => l.id === a.linkId)).length +
      this.data.flows.filter(f => target.nodes?.some(id => id === f.source || id === f.target)).length;
    const ok = await confirmAction('删除 ' + title + '？', html`
      ${links.length ? html`<p>将同时移除以下链路。</p>
        ${links.map(l => html`<p class="mono">${l.id} · ${endpoint(l.a)} ↔ ${endpoint(l.b)}</p>`)}` : nothing}
      ${plans ? html`<p class="bad">${plans} 项实验输入或定时设置将失效，请重新配置。</p>` : nothing}
      <p class="muted">可用 Ctrl Z 一次撤销本组变更。</p>`, '确认删除', true);
    if (ok) this.edit(p => remove(p, target), () => { this.tool = 'pick'; this.port = ''; });
  }

  deleteSelection() {
    if (this.selected.length) this.remove({ nodes: this.selected });
    else if (this.link) this.remove({ linkId: this.link });
  }

  openMeter(nodeId = '', layer = this.meter?.layer ?? 'line', all = false, trace = '') {
    const lab = this.live?.project.lab;
    this.meter = { nodeId, layer: labLayer(lab) ?? layer, all, task: !!(lab || trace) && !all,
      trace, kind: '', selected: null, entry: 0 };
    this.setView('layers');
  }

  setView(key) {
    if (key !== 'layers' && !(key === 'topology' && this.view === 'layers')) this.pause();
    const wasComparing = this.view === 'compare';
    this.view = key;
    this.tool = 'pick';
    this.panel = '';
    this.wire = null;
    if (key === 'protocol' && this.stale) this.showPrevious();
    this.draw();
    if (wasComparing && key !== 'compare') follow(this);
  }

  setPanel(panel) {
    if (panel === 'right' && this.view === 'compare') this.view = 'topology';
    if (panel === 'left') this.collapsed = false;
    this.panel = panel;
    this.draw();
  }

  clear() {
    this.picked = false;
    this.selected = [];
    this.link = null;
    this.port = '';
    this.panel = '';
    this.wire = null;
    this.tool = 'pick';
    this.draw();
  }

  select(id, extend = false, panel = true) {
    this.pause();
    this.link = null;
    this.port = '';
    this.selected = extend ? (this.selected.includes(id) ? this.selected.filter(n => n !== id) :
      [...this.selected, id]) : [id];
    this.picked = true;
    if (panel) {
      if (this.live && !extend && this.panel !== 'right') {
        this.panel = '';
        this.dock = 'device';
        this.logs = true;
      } else this.panel = 'right';
    }
    this.draw();
    document.querySelector('#inspector')?.scrollTo(0, 0);
  }

  selectLink(id) {
    this.pause();
    this.selected = [];
    this.link = id;
    this.panel = 'right';
    if (this.live) this.dock = 'device';
    this.draw();
    document.querySelector('#inspector')?.scrollTo(0, 0);
  }

  schedule(link) {
    this.edit(p => p.actions.push({ linkId: link.id, tMs: Math.min(5000, Math.floor((p.lab?.endMs ?? 10000) / 2)), up: !link.up }), () => {
      this.left = 'clock'; this.collapsed = false; this.panel = 'left';
    });
  }

  showDraft() {
    this.pause();
    if (this.beforePreview) {
      Object.assign(this, this.beforePreview);
      this.beforePreview = this.comparison = null;
    }
    this.old = false;
    this.view = 'topology';
    this.restoreSelection();
  }

  showPrevious() {
    if (!this.stale || this.old) return;
    if (this.view === 'library') this.view = 'topology';
    this.old = true;
    this.restoreSelection();
  }

  restoreSelection() {
    this.selected = this.selected.filter(id => byId(this.data.nodes, id));
    if (!byId(this.data.links, this.link)) this.link = null;
    this.wire = this.drag = null;
    this.tool = 'pick';
    this.draw();
    this.fit();
  }

  clearFilter() {
    this.filter = { node: '', trace: '', kind: '' };
    this.logScroll = 0;
    this.draw();
    follow(this);
  }

  focusTrace(trace) {
    this.filter = { node: '', trace, kind: '' };
    this.dock = 'events';
    this.logs = true;
    this.draw();
    follow(this);
  }

  seek(target, byTime = false, playing = false) {
    if (!this.run) return;
    if (!playing) this.pause();
    if (this.view === 'layers') this.followMeter();
    if (this.stale) this.showPrevious();
    if (this.view === 'compare') this.view = 'protocol';
    this.tool = 'pick';
    this.wire = null;
    const before = this.run.state.seq;
    if (byTime) this.run.seekTime(target);
    else this.run.seek(target);
    if (before !== this.run.state.seq || !playing) {
      const e = this.run.current;
      this.fragment = 0;
      const watch = this.picked && this.dock === 'device' && this.selected.length === 1;
      if (!watch) {
        this.picked = false;
        this.selected = e?.nodeId ? [e.nodeId] : [];
        this.link = e?.kind === 'LINK' ? e.data.linkId : null;
        this.port = e?.portId ?? '';
      }
      document.querySelector('#protocol')?.scrollTo(0, 0);
      document.querySelector('#inspector')?.scrollTo(0, 0);
    }
    this.draw();
    follow(this);
  }

  followMeter() {
    this.meter.selected = null;
    this.meter.entry = 0;
  }

  play() {
    if (!this.run) return;
    if (this.playing) { this.pause(); this.draw(); return; }
    if (this.view === 'layers') {
      this.followMeter();
      document.querySelector('.meter-detail')?.scrollTo(0, 0);
    }
    if (this.run.atEnd) this.seek(0);
    this.playing = true;
    let last = performance.now(), time = this.run.state.tMs, elapsed = 0;
    const frame = now => {
      if (!this.playing) return;
      if (now - last >= 32) {
        const delta = Math.min(120, now - last) *
          (this.playbackMode === 'event' ? this.eventSpeed : this.speed);
        last = now;
        if (this.playbackMode === 'event') {
          elapsed += delta;
          if (elapsed >= 500) {
            elapsed %= 500;
            const next = this.run.state.seq + 1;
            if (next > this.run.events.length) this.seek(this.run.result.endMs, true, true);
            else this.seek(next, false, true);
          }
        } else {
          time += delta;
          this.seek(time, true, true);
        }
      }
      if (this.run.atEnd) { this.pause(); this.draw(); }
      else this.frame = requestAnimationFrame(frame);
    };
    this.frame = requestAnimationFrame(frame);
    this.draw();
  }

  pause() {
    this.playing = false;
    cancelAnimationFrame(this.frame);
  }

  setBaseline(run) {
    if (run?.unverified) return;
    this.comparison = this.contrastEdit = null;
    this.pinnedRun = run;
    this.baselineName = this.runName || this.name;
    this.baselineDocument = this.documentId;
    this.baseline = run && new Replay(run.project, run.message);
    if (run) this.baseline.seek(run.state.seq, run.state.tMs);
  }

  async pin() {
    const run = this.run;
    if (!run || run.unverified) return;
    this.pause();
    if (this.baseline && !await confirmAction('替换对照基线？', '原基线将由当前成功轮次替代。', '替换')) return;
    if (this.run !== run) return;
    this.setBaseline(run);
    this.draw();
    toast('已固定基线。修改参数并运行后可对比两次结果');
  }

  batch() { return batch(this); }
  experiments() { return experiments(this); }
  openLibrary(protocol, role) { openLibrary(this, protocol, role); }
  testRole(node, result) { openDeviceTrial(this, node, result); }
  switchTopology() { return actions.switchTopology(this); }
  openRecording(key) { return actions.openRecording(this, key); }
  fit() { fit(this); }
  check() { return actions.check(this); }
  openLesson(id) { return actions.openLesson(this, id); }
  exportRun() { return actions.exportsDialog(this); }
  examples() { return actions.examples(this); }
  sample() { return actions.sample(this); }
  packets() { return packets(this); }
  help() { return actions.help(this); }
}

const ui = new Studio();
ui.changed();
if (location.hash === '#steps') openSteps(ui);
if (location.origin === SERVICE) ui.connect();
picker.onchange = () => {
  const file = picker.files[0];
  picker.value = '';
  actions.importFile(ui, file);
};

ui.mobile.addEventListener('change', () => ui.setPanel(''));
root.addEventListener('focusin', e => {
  if (ui.playing && e.target.matches('input,textarea,select')) {
    ui.pause();
    ui.draw();
  }
});
window.addEventListener('beforeunload', e => {
  if (ui.draft.dirty || ui.chain?.dirty || modal.querySelector('.editor') || ui.session.active) { e.preventDefault(); e.returnValue = true; }
});
window.addEventListener('pagehide', () => {
  ui.pause();
  if (ui.session.status !== 'offline') ui.session.disconnect('已离开实验页面');
});
window.addEventListener('pageshow', e => {
  if (e.persisted && location.origin === SERVICE) ui.connect();
});
document.addEventListener('keydown', e => {
  if (inSteps()) return;
  if (modal.open || e.target.closest('input,textarea,select,[contenteditable]') || e.isComposing) return;
  const key = e.key.toLowerCase();
  const command = e.ctrlKey || e.metaKey;
  if (command && ['z', 'y', 's'].includes(key)) {
    e.preventDefault();
    if (ui.view === 'library' && ui.chainOpen) {
      if (key === 's') exportChain(ui);
      return;
    }
    if (key === 's') actions.save(ui);
    else if (ui.session.active?.type !== 'protocol.test') ui.undo(key === 'y' || e.shiftKey);
    return;
  }
  if (command || e.altKey) return;
  if (ui.view === 'library') {
    if (key === 'escape') ui.setPanel('');
    if (key === '?') ui.help();
    return;
  }
  if (key === 'escape') ui.clear();
  else if (key === '?') ui.help();
  else if (key === 'delete' && ui.view === 'topology') ui.deleteSelection();
  else if (key === 'f') ui.fit();
  else if (key === 'v' || key === 'c') ui.choose(key === 'c' ? 'cable' : 'pick');
  else if (key === 'arrowleft' || key === 'arrowright') {
    e.preventDefault();
    if (ui.run) ui.seek(ui.run.state.seq + (key === 'arrowleft' ? -1 : 1));
  } else if (key === ' ' && !e.target.closest('button')) {
    e.preventDefault();
    if (!e.repeat) ui.space = true;
  }
});
window.addEventListener('keyup', e => {
  if (e.key === ' ' && ui.space) {
    ui.space = false;
    if (!ui.didPan && !ui.drag && !modal.open) ui.play();
    ui.didPan = false;
  }
});
window.addEventListener('blur', () => { ui.space = false; });
