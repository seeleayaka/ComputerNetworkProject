import { explicitNetwork } from './runtime-model.js';
import { hasPlan } from './lab-model.js';
import { runWorkspace } from './workspace-api.js';
import { networkInputIssue } from './network-inputs.js';
import { discardPreview } from './version-preview.js';
import { openSteps, inSteps } from './steps.js';
import { html, render, nothing, icon, button, toast, confirmAction, detail } from './ui.js';
import { Issue } from './contract.js';
import { Draft, addNodes, affected, byId, endpoint, problems, remove } from './project.js';
import { Replay } from './replay.js';
import { labLayer } from './task.js';
import { Session, SERVICE } from './transport.js';
import { setupPanel, batch } from './setup.js';
import { chooseGoal } from './lab-view.js';
import { practiceBar, practiceState } from './practice.js';
import { courseById } from './course-catalog.js';
import { navigation, toolsRail, editActions } from './navigation.js';
import { sidePanels } from './panel-layout.js';
import { pickDestination, stopPicking } from './quick.js';
import { planner } from './planner.js';
import { inspector } from './inspect.js';
import { canvas, fit } from './canvas.js';
import { meters } from './records.js';
import { saveRecord, rememberRecord } from './record-actions.js';
import { protocol } from './protocol.js';
import { packets } from './packets.js';
import { timeline, follow } from './timeline.js';
import { review } from './editor.js';
import { labState, libraryPanel, libraryWorkspace, openLibrary, openDeviceTrial } from './library-view.js';
import { trialLibrary } from './capture.js';
import { chainError, exportChain } from './chain-view.js';
import { current, testRequest, locateExtension } from './extension-view.js';
import { byKey, trafficFor } from './extension-model.js';
import { eligibilityError } from './release.js';
import { experiments } from './experiments-view.js';
import { LocalArchive } from './local-archive.js';
import { FileDirectory, rememberFilename } from './file-directory.js';
import { quickSelect } from './file-picker.js';
import * as actions from './actions.js';

const root = document.querySelector('#app'), modal = document.querySelector('#modal');
const picker = document.querySelector('#file');
const progress = { waiting: '等待确认', computing: '正在计算', cancelling: '正在取消' };

function fileTools(ui) {
  const busy = !!ui.session.active;
  return html`<div class="file-tools">
    ${button('FilePlus2', '新建工程', () => actions.load(ui, new Draft().data, '未命名工程'), '', busy)}
    ${button('FolderOpen', '导入网络拓扑、网络快照或实验记录', () => ui.chooseFiles(), '', busy || !!ui.directory.batch)}
    ${actions.saveMenu(ui)}
  </div>`;
}

function commands(ui) {
  const { session } = ui;
  if (session.active) return html`<button class="danger" ?disabled=${session.active.phase === 'cancelling'}
    @click=${() => session.cancel()}>${icon('Square', 13)}取消</button>`;
  const error = ui.visibleErrors[0];
  return html`<button class="primary run" aria-label="运行" title=${ui.online ?
    error?.message || (hasPlan(ui.data) ? '运行本轮工程' : '先选择实验目标') : '请连接本机 Python 服务'}
    ?disabled=${!ui.online || !!error || ui.old} @click=${() => ui.start()}>${icon('Play', 13)}运行</button>`;
}

function statusTools(ui) {
  const { session, draft } = ui;
  const status = ui.online ? session.build === 'd1-synthetic' ? '合成服务' :
    session.build === 'd2-lan-probe' ? '局域网联调' : '本机已连接' :
    session.status === 'connecting' ? '连接中' : '离线编辑';
  return html`<div class="rail-status">
    ${button('CircleCheck', '检查', () => ui.check(), 'check', ui.old)}
    ${button(draft.trusted ? 'ShieldCheck' : 'ShieldQuestion', draft.trusted ? '已信任' : '待审阅', () => ui.trust(), 'trust', ui.old || !!session.active)}
    ${ui.online || session.status === 'connecting' ? html`
      <span class="connection" role="status" aria-label=${status} title=${ui.online ? status + ' · ' + session.build : status}>
        ${icon('Server', 17)}
      </span>` : button('WifiOff', status, () => ui.connect(), 'connection')}
    ${button('CircleHelp', '操作指南', () => ui.help())}
  </div>`;
}

function workspace(ui, panels) {
  const errors = ui.visibleErrors, error = errors[0];
  return html`<main>
    ${practiceBar(ui)}
    ${notice(ui)}
    ${!ui.old && error && ui.data.nodes.length ? html`<button class="error-strip" @click=${() => ui.check()}>
      ${icon('CircleAlert')}${error.message} · 共 ${errors.length} 项</button>` : nothing}
    <div class="stage">
      ${ui.view === 'topology' ? canvas(ui, editActions(ui, commands(ui))) : ui.view === 'protocol' ? protocol(ui) :
        ui.view === 'planner' ? planner(ui, editActions(ui, commands(ui))) : meters(ui)}
      ${panels.right}
      ${ui.panel === 'right' && ['topology', 'protocol'].includes(ui.view) ? inspector(ui) : nothing}
    </div>
    ${['compare', 'planner', 'records'].includes(ui.view) ? nothing : timeline(ui)}
  </main>`;
}

function notice(ui) {
  const busy = ui.session.active;
  const failure = ui.failure;
  const run = ui.run;
  const warnings = busy?.warnings?.length ? busy.warnings : run?.result.warnings ?? [];
  const synthetic = run?.result.build === 'd1-synthetic';
  if (!ui.retryFailed && !busy && !failure && !ui.stale && !synthetic && !warnings.length) return nothing;
  return html`<div class="notice-bar ${failure ? 'error' : ui.stale ? 'warning' : ''}">
    ${ui.retryFailed ? html`<span>本机服务离线</span><button @click=${() => ui.connect()}>重试</button>` : nothing}
    ${busy ? html`<span class="row">${icon('Activity')}${progress[busy.phase]} · ${busy.runId.slice(0, 8)}</span>` : nothing}
    ${failure ? html`<span>${failure.code || '提示'} · ${failure.message} ${failure.path}
      ${failure.line ? ' · 第 ' + failure.line + ' 行' : nothing}${run ? ' · 保留上次运行结果' : nothing}</span>
      ${failure.path ? html`<button class="text" @click=${() => actions.locate(ui, failure)}>定位</button>` : nothing}
      ${button('X', '关闭提示', () => { ui.failure = null; ui.draw(); })}` : nothing}
    ${ui.stale ? html`<b>${run.unverified ? '自动地址尚未核验 · 仅可回看，连接本机服务后请重新导入' :
      ui.recordPreview ? ui.runName + ' · 实验记录（只读）' : ui.beforePreview ? '正在回放参数对比结果 · 只读' : ui.old ? '正在回放上次结果 · 只读' : '配置已变，需重算'}</b>
      <button class="text" data-cursor=${ui.run.state.seq} @click=${() => ui.old ? ui.showDraft() : ui.showPrevious()}>${ui.old ? '返回草稿' : run.unverified ? '只读回看' : '回放上次结果'}</button>` : nothing}
    ${ui.recordPreview && !run.unverified ? html`<button class="text"
      @click=${() => actions.recordCopy(ui, run)}>用快照新建</button>` : nothing}
    ${synthetic ? html`<span class="tag">合成记录 · 非实测</span>` : nothing}
    ${!synthetic && warnings.length ? html`<button class="text" @click=${() => detail('本轮提示', html`${warnings.map(w => html`<p>${w}</p>`)}`)}>
      ${icon('TriangleAlert')}${warnings[0]} ${warnings.length > 1 ? '等 ' + warnings.length + ' 项' : ''}</button>` : nothing}
  </div>`;
}

class Studio {
  draft = new Draft();
  draftLabels = new WeakMap();
  lab = labState();
  session = connection;
  switchMode = switchMode;
  get name() { return this.draft.name; }
  documentId = 0;
  view = 'topology';
  left = 'devices';
  planTab = 'flows';
  selectionPanel = '';
  libraryCollapsed = false;
  panel = '';
  selected = [];
  link = null;
  tool = 'pick';
  camera = { x: 0, y: 0, k: 1 };
  showLabels = true;
  logs = true;
  foldedTimelines = new WeakSet();
  dock = 'packet';
  leftCollapsed = false;
  palette = true;
  mobile = matchMedia('(max-width: 760px)');
  playing = false;
  speed = 1;
  eventSpeed = 1;
  playbackMode = 'time';
  filter = { node: '', trace: '', kind: '' };
  logScroll = 0;
  archive = archive;
  directory = new FileDirectory();
  records = [];
  marked = [];
  editing = false;
  old = false;
  run = null;
  errors = problems(this.draft.data);
  // An empty topology is editable before its goal is known. Explicit checks
  // and the execution path still validate every binding.
  get visibleErrors() { return this.errors.filter(e => !e.awaitingGoal); }

  layoutObserver = new ResizeObserver(entries => {
    for (const { target } of entries) {
      if (!target.isConnected) continue;
      if (target.id === 'trace-events') target.scrollLeft = target.scrollWidth;
      else if (!this.drag && !this.cameraManual) this.fit();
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
  get stale() {
    if (!this.run) return false;
    const key = this.transient?.run === this.run ? this.transient.baseKey : this.run.draftKey ?? this.run.key;
    return !!this.beforePreview || this.run.unverified || key !== this.draft.key;
  }
  get live() { return this.editing || this.stale && !this.old ? null : this.run; }
  get data() { return this.old ? this.run.project : this.draft.data; }

  get sidebarVisible() {
    if (this.mobile.matches) return this.panel === 'left';
    return this.view === 'library' ? !this.libraryCollapsed : !this.leftCollapsed;
  }

  draw() {
    if (this !== ui) return;
    const library = this.view === 'library', network = this.view === 'topology';
    this.guide = practiceState(this);
    const panels = sidePanels(this);
    const close = button('X', '收起工具栏', () => this.toggleSidebar(), 'mobile');
    render(html`${navigation(this, fileTools(this), commands(this))}
      <div style=${panels.style ?? nothing} class="work ${this.sidebarVisible && (network || library) ? 'with-sidebar' : ''} ${this.view === 'compare' ? 'comparing' : ''}">
        ${this.mobile.matches && this.panel ? html`<div class="shade" @click=${() => this.setPanel('')}></div>` : nothing}
        ${network ? toolsRail(this, statusTools(this)) : nothing}
        ${network ? setupPanel(this, close) : library ? libraryPanel(this, close, html`
          <button class="text trust" ?disabled=${this.old || !!this.session.active} @click=${() => this.trust()}>
            ${icon(this.draft.trusted ? 'ShieldCheck' : 'ShieldQuestion')}${this.draft.trusted ? '已信任' : '待审阅'}
          </button>`) : nothing}
        ${panels.left}
        ${library ? libraryWorkspace(this, notice(this)) : workspace(this, panels)}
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
      if (this.view === 'library') this.libraryCollapsed = !this.libraryCollapsed;
      else this.leftCollapsed = !this.leftCollapsed;
      this.draw();
    }
  }

  toggleDock() {
    this.logs = !this.logs;
    this.draw();
    follow(this);
  }

  showDock(key) {
    this.foldedTimelines.delete(this.run);
    this.dock = key;
    if (key === 'packet') this.picked = false;
    this.logs = true;
    this.draw();
    if (key === 'events') follow(this);
  }

  connect() {
    if (location.origin !== SERVICE) return this.help();
    clearTimeout(this.retryTimer);
    this.retryCount = 0;
    this.retryFailed = false;
    this.session.connect();
  }

  reconnect() {
    if (this.leaving || location.origin !== SERVICE) return;
    clearTimeout(this.retryTimer);
    const wait = [800, 2500, 6000][this.retryCount ?? 0];
    if (!wait) {
      this.retryFailed = true;
      return;
    }
    this.retryCount = (this.retryCount ?? 0) + 1;
    // Reopen only the local transport. Never resubmit an interrupted run.
    this.retryTimer = setTimeout(() => this.session.connect(), wait);
  }

  receive(type, data = {}) {
    if (type === 'offline') this.reconnect();
    if (type === 'ready') {
      clearTimeout(this.retryTimer);
      this.retryCount = 0;
      this.retryFailed = false;
    }
    if (this.studyBatch?.receive(type, data)) return;
    if (['offline', 'cancelled', 'error'].includes(type)) this.pendingTask = null;
    if (type === 'offline') {
      if (data.active) this.error(new Issue(data.message));
      else if (this.retryFailed) toast('本机服务离线，仍可编辑、保存或回放');
    } else if (type === 'ready') {
      this.errors = problems(this.draft.data, this.session.budget);
      if (this.session.build !== 'd1-synthetic') void this.session.discover();
      if (this.session.build === 'protocols-v1') void this.session.capabilities();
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
        JSON.stringify(data.active.extensions && current(this) ? testRequest(this).extensions : this.draft.data.extensions) ===
          JSON.stringify(data.active.extensions ?? data.active.project?.extensions)) {
        return locateExtension(this, data.error);
      }
      const trial = data.active.type === 'protocol.test';
      if (!modal.open && data.error.path && (trial ?
          JSON.stringify(trialLibrary(this)) === JSON.stringify(data.active.protocols) :
          JSON.stringify(this.draft.data) === JSON.stringify(data.active.project))) {
        actions.locate(this, data.error, data.active.case);
      }
    } else if (type === 'cancelled') {
      toast('本轮已取消，保留上次运行结果');
    } else if (type === 'completed') {
      if (this.practice) this.practiceRun = data.replay;
      return this.openReplay(data.replay, '计算完成');
    }
    this.draw();
  }

  openReplay(run, action) {
    this.pause();
    this.beforePreview = run.unverified && this.run && !this.run.unverified ?
      { run: this.run, runName: this.runName, lesson: this.lesson, dock: this.dock, filter: this.filter } : null;
    this.recordPreview = null;
    this.editing = false;
    this.transient = this.pendingTask?.runId === run.runId ? { ...this.pendingTask, run } : null;
    this.pendingTask = this.quick = null;
    this.run = run;
    this.runName = this.name;
    this.comparison = null;
    this.old = !!run.unverified;
    this.failure = null;
    this.fragment = this.logScroll = 0;
    this.filter = { node: '', trace: '', kind: '' };
    this.logs = true;
    this.meter = null;
    this.dock = run.project.protocols ? 'decision' : 'packet';
    const flow = run.project.flows.find(f => f.traffic?.kind === 'extension');
    const layer = byKey(run.project, flow?.traffic.protocol)?.layer;
    if (run.project.lab) {
      this.meter = { layer: labLayer(run.project.lab), task: true, trace: '', kind: '', nodeId: '' };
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
    this.selectionPanel = '';
    if (this.transient && !this.stale) {
      const task = this.transient;
      run.seekTime(run.result.endMs);
      this.picked = true;
      this.selected = task.from ? [task.from] : [];
      this.port = task.portId || '';
      this.link = task.linkId || null;
      this.panel = this.selectionPanel = 'right';
      this.dock = 'device';
      this.logs = false;
      this.draw();
      document.querySelector('#inspector')?.scrollTo(0, 0);
      return;
    }
    this.draw();
    this.fit();
    follow(this);
    toast(`${run.result.build === 'd1-synthetic' ? '合成记录' : action} · ${run.events.length} 条事件`);
  }

  previewRecord(entry) {
    if (this.session.active) return;
    this.pause();
    const { run, runName, lesson, dock, filter, logs, palette, selected, link, port, picked,
      meter, logScroll, camera, cameraManual, speed, editing, selectionPanel, fragment } = this;
    this.beforePreview ??= { run, runName, lesson, dock, filter, logs, palette, selected, link, port,
      picked, meter, logScroll, camera, cameraManual, speed, editing, fragment,
      selectionPanel: this.view === 'topology' ? this.panel : selectionPanel };
    this.recordPreview = entry;
    this.run = entry.run;
    this.runName = entry.name;
    this.quick = this.lesson = null;
    this.editing = this.picked = false;
    this.old = this.logs = true;
    this.dock = 'events';
    this.filter = { node: '', trace: '', kind: '' };
    this.logScroll = this.fragment = 0;
    this.panel = this.selectionPanel = '';
    this.cameraManual = false;
    this.meter = null;
    this.selected = [];
    this.link = null;
    this.port = '';
    this.view = 'topology';
    this.restoreSelection();
  }

  async importRecord(name, run, source) {
    if (source?.local) this.directory.record = this.directory.record.filter(item => item !== source);
    const entry = rememberRecord(this, name, run, true);
    rememberFilename(entry, source?.local?.name || source?.filename);
    if (source?.key) entry.key = source.key;
    this.directory.reveal('record');
    if (!this.practice) this.left = 'files';
    entry.run.seek(0, 0);
    this.previewRecord(entry);
    toast('已打开只读记录，原草稿保留');
    if (source?.document) {
      const saved = await this.archive.save('record', source.filename, source.document, run.runId);
      if (saved) entry.key = saved.key;
      this.draw();
    }
  }

  returnToEdit() {
    this.pause();
    this.editing = true;
    this.setView('topology');
  }

  viewEvidence(replay, seq) {
    this.pause();
    const { run, runName, lesson, dock, filter, logs, palette, selected, link, port } = this;
    this.beforePreview ??= { run, runName, lesson, dock, filter, logs, palette, selected, link, port };
    this.editing = false;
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
    if (!hasPlan(this.data) && !this.challenge?.inputGoal) {
      if (await chooseGoal(this, { start: true, inputs: true }) !== 'original') return;
    }
    const project = this.draft.data;
    const issue = explicitNetwork(project) ? null : networkInputIssue(project);
    if (issue && this.importedKey !== this.draft.key) return this.error(issue);
    if (!this.draft.trusted) return this.trust();
    if (issue) {
      const useLegacy = await confirmAction('沿用旧工程的地址规则？',
        issue.message + '。旧版服务会补齐缺失地址、前缀或网关，仅用于这次复现。取消后可定位到端口。',
        '按旧规则运行一次');
      if (project !== this.draft.data || this.session.active || this.old || !this.online) return;
      if (!useLegacy) return this.error(issue);
    }
    this.failure = null;
    try { await runWorkspace(this, this.draft.data); } catch (err) { this.error(err); }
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
    const { lesson, contrastEdit } = this;
    this.draftLabels.set(this.draft.data, { lesson, contrastEdit });
  }

  edit(fn, after, workspace) {
    if (this.old) return;
    try {
      this.rememberDraft();
      this.draft.edit(fn, workspace);
      after?.();
      this.changed();
    } catch (error) {
      this.failure = error;
      this.draw();
      toast([error.message, error.path].filter(Boolean).join(' · '), true);
    }
  }

  changed() {
    if (this.lab.preview && this.lab.preview.source !== this.draft.data.protocols) discardPreview(this.lab);
    if (this.lastKey !== this.draft.key) {
      this.pause();
      if (this.challenge) this.challenge.report = null;
      this.plan = null;
      this.quick = null;
      this.wire = null;
      this.pointer = null;
      this.lastKey = this.draft.key;
      this.lab.result = null;
      if (this.extension) {
        this.extension.steps = null;
        if (this.extension.preview?.source !== this.draft.data.extensions) this.extension.preview = null;
        const x = current(this);
        if (!x) this.extension = null;
        else if (x.send !== this.extension.sendVersion) {
          this.extension.sendVersion = x.send;
          this.extension.input = trafficFor(x);
          this.extension.instrument = null;
        }
      }
      if (this.stale && !['planner', 'library'].includes(this.view)) this.view = 'topology';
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
    const previous = this.draft.data;
    this.draft.undo(redo);
    if (!this.stale) this.runName = this.name;
    if (previous === this.draft.data) return this.draw();
    Object.assign(this, this.draftLabels.get(this.draft.data));
    this.changed();
  }

  choose(tool) {
    if (this.old && tool !== 'pick' && tool !== 'pan') return;
    this.pause();
    this.quick = null;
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
    this.editing = false;
    const lab = this.live?.project.lab;
    this.meter = { nodeId, layer: labLayer(lab) ?? layer, all, task: !!(lab || trace) && !all,
      trace, kind: '', selected: null, entry: 0 };
    this.setView('layers');
  }

  navigate(key) {
    if (this.view === key) return;
    if (this.old && ['planner', 'library'].includes(key)) this.showDraft();
    if (key === 'layers') this.editing = false;
    if (key === 'layers' && !this.meter) return this.openMeter(this.selected[0]);
    this.setView(key);
  }

  openPlan(tab = 'flows') {
    if (this.old) return;
    this.planTab = tab;
    this.setView('planner');
  }

  setView(key) {
    if (this.quick?.picking) stopPicking(this);
    if (key !== 'layers' && !(key === 'topology' && this.view === 'layers')) this.pause();
    const wasComparing = this.view === 'compare';
    if (this.view === 'topology') this.selectionPanel = this.panel === 'right' ? 'right' : '';
    this.view = key;
    this.tool = 'pick';
    this.panel = key === 'topology' ? this.selectionPanel : '';
    this.wire = null;
    if (key === 'protocol' && this.stale) this.showPrevious();
    this.draw();
    if (wasComparing && key !== 'compare') follow(this);
  }

  setPanel(panel) {
    if (panel === 'right' && this.view === 'compare') this.view = 'topology';
    if (panel === 'left' && this.view === 'library') this.libraryCollapsed = false;
    else if (panel === 'left') this.leftCollapsed = false;
    this.panel = panel;
    this.draw();
  }

  clear() {
    if (this.quick?.picking) return stopPicking(this);
    this.quick = null;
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
    if (this.quick?.picking) return pickDestination(this, id);
    this.quick = null;
    this.pause();
    this.link = null;
    this.port = '';
    this.selected = extend ? (this.selected.includes(id) ? this.selected.filter(n => n !== id) :
      [...this.selected, id]) : [id];
    this.picked = true;
    if (panel) {
      this.panel = 'right';
      if (this.live && !extend) this.dock = 'device';
    }
    this.draw();
    document.querySelector('#inspector')?.scrollTo(0, 0);
  }

  selectLink(id) {
    this.quick = null;
    this.pause();
    this.selected = [];
    this.link = id;
    this.panel = 'right';
    if (this.live) this.dock = 'device';
    this.draw();
    document.querySelector('#inspector')?.scrollTo(0, 0);
  }

  showDraft() {
    this.pause();
    if (this.beforePreview) {
      Object.assign(this, this.beforePreview);
      this.panel = this.selectionPanel || '';
      this.beforePreview = this.comparison = this.recordPreview = null;
    }
    this.old = false;
    this.view = 'topology';
    this.restoreSelection();
  }

  showPrevious() {
    if (!this.stale || this.old) return;
    if (this.view === 'library' || this.view === 'planner') this.view = 'topology';
    this.editing = false;
    this.old = true;
    this.restoreSelection();
  }

  restoreSelection() {
    this.selected = this.selected.filter(id => byId(this.data.nodes, id));
    if (!byId(this.data.links, this.link)) this.link = null;
    this.wire = this.drag = null;
    this.tool = 'pick';
    this.draw();
    if (!this.cameraManual) this.fit();
  }

  clearFilter() {
    this.filter = { node: '', trace: '', kind: '' };
    this.logScroll = 0;
    this.draw();
    follow(this);
  }

  focusTrace(trace) {
    this.foldedTimelines.delete(this.run);
    this.filter = { node: '', trace, kind: '' };
    this.dock = 'events';
    this.logs = true;
    this.draw();
    follow(this);
  }

  seek(target, byTime = false, playing = false) {
    if (!this.run || this.editing) return;
    if (!playing) {
      this.pause();
      document.querySelector('#toast.show:not(.error)')?.classList.remove('show');
    }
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
      const watch = this.picked && (this.dock === 'device' || this.panel === 'right' ||
        this.view === 'layers' && this.selectionPanel === 'right') && this.selected.length === 1;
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
    if (!this.live || ['compare', 'records', 'planner'].includes(this.view)) return;
    if (this.playing) { this.pause(); this.draw(); return; }
    if (this.view === 'layers') {
      this.followMeter();
      document.querySelector('.meter-detail')?.scrollTo(0, 0);
    }
    if (this.run.atEnd) this.seek(0);
    document.querySelector('#toast.show:not(.error)')?.classList.remove('show');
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

  batch() { return batch(this); }
  chooseGoal(options) { return chooseGoal(this, options); }
  experiments() { return experiments(this); }
  openLibrary(protocol, role) { openLibrary(this, protocol, role); }
  testRole(node, result) { openDeviceTrial(this, node, result); }
  switchTestNetwork() { return actions.switchTestNetwork(this); }
  openRecording(key) { return actions.openRecording(this, key); }
  fit() { this.cameraManual = false; fit(this); }
  check() { return actions.check(this); }
  openLesson(id) { return actions.openLesson(this, id); }
  exportRun() { return saveRecord(this); }
  quickSelect() { return quickSelect(this); }
  chooseFiles() {
    picker.multiple = !this.practice && this.view === 'topology';
    picker.click();
  }
  openFile(item) { return actions.openFile(this, item); }
  sample() { return actions.sample(this); }
  packets() { return packets(this); }
  help() { return actions.help(this); }
}

// Only the active workspace owns the UI and the idle transport. Each keeps
// its own draft, playback, per-device inputs, undo history and trust decisions.
const connection = new Session((type, data) => ui.receive(type, data));
const archive = new LocalArchive();
let ui = new Studio();
const workspaces = new Map([['free', ui]]);
function switchMode(id) {
  if (ui.session.active || modal.open || ui.studyBatch || id === (ui.practice || 'free')) return;
  if (!workspaces.has(id)) {
    if (!courseById.has(id)) return;
    const exercise = new Studio();
    exercise.practice = id;
    exercise.left = 'guide';
    exercise.draft.reset(exercise.draft.data, courseById.get(id).name);
    exercise.lastKey = exercise.draft.key;
    workspaces.set(id, exercise);
  }
  ui.pause();
  ui.pendingImport = null;
  ui.layoutObserver.disconnect();
  ui.observed = ui.drag = ui.pointer = null;
  const previous = ui;
  ui = workspaces.get(id);
  ui.retryCount = previous.retryCount;
  ui.retryFailed = previous.retryFailed;
  ui.errors = problems(ui.draft.data, connection.budget);
  const blocked = eligibilityError(ui.draft.data);
  if (blocked) ui.errors.unshift(blocked);
  render(nothing, root);
  ui.draw();
  if (!ui.cameraManual) ui.fit();
  follow(ui);
}

ui.changed();
archive.start(() => ui.draw());
if (location.hash === '#steps') openSteps(ui);
if (location.origin === SERVICE) ui.connect();
picker.oncancel = () => { picker.multiple = false; };
picker.onchange = () => {
  const files = Array.from(picker.files);
  picker.value = '';
  picker.multiple = false;
  actions.addFiles(ui, files);
};

ui.mobile.addEventListener('change', () => ui.setPanel(''));
window.addEventListener('resize', () => {
  if (ui.view === 'topology' && !ui.mobile.matches) ui.draw();
});
root.addEventListener('focusin', e => {
  if (ui.playing && e.target.matches('input,textarea,select')) {
    ui.pause();
    ui.draw();
  }
});
window.addEventListener('beforeunload', e => {
  if (archive.saving || [...workspaces.values()].some(w => w.draft.dirty || w.chain?.dirty) || modal.querySelector('.editor') || ui.session.active) { e.preventDefault(); e.returnValue = true; }
});
window.addEventListener('pagehide', () => {
  ui.leaving = true;
  for (const w of workspaces.values()) clearTimeout(w.retryTimer);
  ui.pause();
  if (ui.session.status !== 'offline') ui.session.disconnect('已离开实验页面');
});
window.addEventListener('pageshow', e => {
  ui.leaving = false;
  if (e.persisted && location.origin === SERVICE) ui.connect();
});
document.addEventListener('keydown', e => {
  if (inSteps() || document.querySelector(':popover-open')) return;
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
  if (key === 'escape' && ui.view !== 'topology') ui.navigate('topology');
  else if (key === 'escape') ui.clear();
  else if (key === '?') ui.help();
  else if (key === 'delete' && ui.view === 'topology') ui.deleteSelection();
  else if (['planner', 'records', 'compare'].includes(ui.view)) return;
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
