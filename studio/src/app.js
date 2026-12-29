import { html, render, nothing, icon, button, toast, confirmAction, detail } from './ui.js';
import { Issue } from './contract.js';
import { Draft, addNodes, affected, byId, endpoint, problems, remove } from './project.js';
import { Replay } from './replay.js';
import { Session, SERVICE } from './transport.js';
import { setupPanel, batch } from './setup.js';
import { inspector } from './inspect.js';
import { canvas, fit } from './canvas.js';
import { compare } from './compare.js';
import { protocol } from './protocol.js';
import { packets } from './packets.js';
import { timeline, follow } from './timeline.js';
import { review } from './editor.js';
import * as actions from './actions.js';

const root = document.querySelector('#app'), modal = document.querySelector('#modal');
const picker = document.querySelector('#file');
const tabs = [['topology', 'Network', '网络拓扑'], ['protocol', 'Layers3', '协议详情'], ['compare', 'GitCompareArrows', '实验对比']];
const progress = { waiting: '等待确认', computing: '正在计算', cancelling: '正在取消' };

function header(ui) {
  const { session, draft } = ui;
  const busy = !!session.active;
  const status = ui.online ? session.build === 'd1-synthetic' ? '合成服务' :
    session.build === 'd2-lan-probe' ? '局域网联调' : '本机已连接' :
    session.status === 'connecting' ? '连接中' : '离线编辑';
  const disabled = ui.old || busy;
  return html`<header class="topbar">
    <div class="brand"><img src="./mark.svg" width="34" height="34" alt=""><b>网络实验台</b></div>
    <span class="project-name" title=${ui.name}>${ui.name}${draft.dirty ? html`<i title="尚未保存"></i>` : nothing}</span>
    <div class="file-actions row">
      ${button('FilePlus2', '新建工程', () => actions.load(ui, new Draft().data, '未命名工程'), '', busy)}
      ${button('FolderOpen', '导入工程或回放', () => picker.click(), '', busy)}
      ${button('Save', '保存工程 (Ctrl+S)', () => actions.save(ui))}
      <i class="divider"></i>
      <button class="scenes-button" ?disabled=${busy} @click=${() => ui.examples()}>${icon('LayoutGrid')}<span>场景</span>${icon('ChevronDown', 14)}</button>
    </div>
    <div class="top-actions row">
      <button class="connection ${ui.online ? 'connected' : ''}" title=${ui.online ? session.build : '连接本机服务'}
        @click=${() => ui.online ? ui.help() : ui.connect()}>
        <i class="dot"></i><span>${status}</span>${!ui.online ? icon('RefreshCw', 13) : nothing}
      </button>
      <i class="divider"></i>
      <button class="trust ${draft.trusted ? 'good' : ''}" ?disabled=${disabled} title="审阅与信任源码"
        @click=${() => ui.trust()}>${icon(draft.trusted ? 'ShieldCheck' : 'ShieldQuestion', 17)}<span>${draft.trusted ? '已信任' : '待审阅'}</span></button>
      <button class="check" ?disabled=${ui.old} @click=${() => ui.check()}>${icon('CircleCheck')}<span>检查</span></button>
      ${busy ? html`<button class="danger" ?disabled=${session.active.phase === 'cancelling'} @click=${() => session.cancel()}>
        ${icon('Square', 14)}取消</button>` : html`<button class="primary run" aria-label="运行" title=${ui.online ?
          ui.errors[0]?.message || '运行本轮工程' : '请连接本机 Python 服务'}
          ?disabled=${!ui.online || !!ui.errors.length || ui.old} @click=${() => ui.start()}>${icon('Play')}运行</button>`}
    </div>
  </header>`;
}

function workspace(ui) {
  return html`<main>
    <div class="workspace-heading">
      ${button('PanelLeft', '设备与配置', () => ui.setPanel('left'), 'mobile-left')}
      <nav class="tabs">${tabs.map(([key, glyph, title]) => html`<button aria-pressed=${ui.view === key} class=${ui.view === key ? 'active' : ''}
        @click=${() => ui.setView(key)}>${icon(glyph, 16)}${title}</button>`)}</nav>
      <div class="row actions">
        ${button('Undo2', '撤销 (Ctrl+Z)', () => ui.undo(false), '', ui.old || !ui.draft.undoStack.length)}
        ${button('Redo2', '重做 (Ctrl+Y)', () => ui.undo(true), '', ui.old || !ui.draft.redoStack.length)}
        <i class="divider"></i>
        ${button('Pin', '固定当前轮为基线', () => ui.pin(), ui.baseline ? 'active' : '', !ui.run)}
        ${button('Download', '导出整轮记录', () => actions.exportsDialog(ui), '', !ui.run)}
      </div>
      ${button('PanelRight', '查看属性', () => ui.setPanel('right'), 'mobile-right')}
    </div>
    ${ui.view === 'topology' ? canvas(ui) : ui.view === 'protocol' ? protocol(ui) : compare(ui)}
  </main>`;
}

function notice(ui) {
  const busy = ui.session.active;
  const failure = ui.failure;
  const run = ui.run;
  const warnings = busy?.warnings?.length ? busy.warnings : run?.result.warnings ?? [];
  const synthetic = run?.result.build === 'd1-synthetic';
  if (!busy && !failure && !ui.stale && !synthetic && !warnings.length && !ui.baseline) return nothing;
  return html`<div class="notice-bar ${failure ? 'error' : ui.stale ? 'warning' : ''}">
    ${busy ? html`<span class="row">${icon('Activity')}${progress[busy.phase]} · ${busy.runId.slice(0, 8)}</span>` : nothing}
    ${failure ? html`<span>${failure.code || '提示'} · ${failure.message} ${failure.path}
      ${failure.line ? ' · 第 ' + failure.line + ' 行' : nothing}${run ? ' · 保留上次成功回放' : nothing}</span>
      ${failure.path ? html`<button class="text" @click=${() => actions.locate(ui, failure)}>定位</button>` : nothing}
      ${button('X', '关闭提示', () => { ui.failure = null; ui.draw(); })}` : nothing}
    ${ui.stale ? html`<b>${ui.old ? '正在查看旧回放 · 冻结工程' : '配置已变，需重算'}</b>
      <button class="text" @click=${() => ui.old ? ui.showDraft() : ui.showPrevious()}>${ui.old ? '返回草稿' : '查看旧回放'}</button>` : nothing}
    ${synthetic ? html`<span class="tag">D1 合成样例 · 非实测</span>` : nothing}
    ${!synthetic && warnings.length ? html`<button class="text" @click=${() => detail('本轮提示', html`${warnings.map(w => html`<p>${w}</p>`)}`)}>
      ${icon('TriangleAlert')}${warnings[0]} ${warnings.length > 1 ? '等 ' + warnings.length + ' 项' : ''}</button>` : nothing}
    ${ui.baseline ? html`<button class="text right" @click=${() => ui.setView('compare')}>${icon('Pin', 14)}已固定基线</button>
      ${button('PinOff', '清除基线', () => { ui.baseline = ui.comparison = ui.pinnedRun = null; ui.draw(); })}` : nothing}
  </div>`;
}

class Studio {
  draft = new Draft();
  session = new Session((type, data) => this.receive(type, data));
  name = '未命名工程';
  view = 'topology';
  left = 'devices';
  panel = '';
  selected = [];
  link = null;
  tool = 'pick';
  camera = { x: 0, y: 0, k: 1 };
  showLabels = true;
  logs = true;
  playing = false;
  speed = 1;
  filter = { node: '', trace: '', kind: '' };
  logScroll = 0;
  old = false;
  run = null;
  errors = problems(this.draft.data);

  get online() { return this.session.status === 'ready'; }
  get stale() { return this.run && this.run.key !== this.draft.key; }
  get live() { return this.stale && !this.old ? null : this.run; }
  get data() { return this.old ? this.run.project : this.draft.data; }

  draw() {
    render(html`${header(this)}${notice(this)}
      <div class="work ${this.view === 'compare' ? 'comparing' : ''}">
        ${this.panel ? html`<div class="shade" @click=${() => this.setPanel('')}></div>` : nothing}
        ${setupPanel(this)}${workspace(this)}${this.view !== 'compare' ? inspector(this) : nothing}
      </div>${this.view === 'compare' ? nothing : timeline(this)}`, root);
  }

  connect() {
    if (location.origin !== SERVICE) return this.help();
    this.session.connect();
  }

  receive(type, data = {}) {
    if (type === 'offline') {
      if (data.active) this.error(new Issue(data.message));
      else toast(data.message + '，仍可编辑、保存或回放');
    } else if (type === 'ready') {
      this.errors = problems(this.draft.data, this.session.budget);
      if (this.session.build !== 'd1-synthetic') this.failure = null;
    } else if (type === 'error') {
      this.error(data.error);
      if (!modal.open && data.error.path && JSON.stringify(this.draft.data) === JSON.stringify(data.active.project)) {
        actions.locate(this, data.error);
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
    this.run = run;
    this.old = false;
    this.failure = null;
    this.fragment = this.logScroll = 0;
    this.filter = { node: '', trace: '', kind: '' };
    this.logs = true;
    this.view = 'topology';
    this.panel = '';
    this.draw();
    this.fit();
    follow(this);
    toast(`${run.result.build === 'd1-synthetic' ? '教学回放' : action} · ${run.events.length} 条事件，已停在初态`);
  }

  async start() {
    if (!this.online || this.session.active || this.old) return;
    this.pause();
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
      toast('已确认信任，点击运行开始计算');
    }
  }

  error(error) {
    this.failure = error;
    this.draw();
  }

  edit(fn, after) {
    if (this.old) return;
    try {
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
      this.plan = null;
      this.wire = null;
      this.pointer = null;
      this.lastKey = this.draft.key;
      if (this.stale) this.view = 'topology';
    }
    this.old = false;
    this.failure = null;
    this.errors = problems(this.data, this.session.budget);
    this.selected = this.selected.filter(id => byId(this.data.nodes, id));
    if (!byId(this.data.links, this.link)) this.link = null;
    this.draw();
  }

  undo(redo) {
    if (this.old) return;
    this.draft.undo(redo);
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
      ${plans ? html`<p class="bad">${plans} 项发包或定时设置将失效，请重新配置。</p>` : nothing}
      <p class="muted">可用 Ctrl Z 一次撤销本组变更。</p>`, '确认删除', true);
    if (ok) this.edit(p => remove(p, target), () => { this.tool = 'pick'; this.port = ''; });
  }

  deleteSelection() {
    if (this.selected.length) this.remove({ nodes: this.selected });
    else if (this.link) this.remove({ linkId: this.link });
  }

  setView(key) {
    this.pause();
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
    if (this.view === 'compare' && panel) this.view = 'topology';
    this.panel = panel;
    this.draw();
  }

  clear() {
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
    if (panel && matchMedia('(max-width: 999px)').matches) this.panel = 'right';
    this.draw();
    document.querySelector('#inspector')?.scrollTo(0, 0);
  }

  selectLink(id) {
    this.pause();
    this.selected = [];
    this.link = id;
    if (matchMedia('(max-width: 999px)').matches) this.panel = 'right';
    this.draw();
    document.querySelector('#inspector')?.scrollTo(0, 0);
  }

  schedule(link) {
    this.edit(p => p.actions.push({ linkId: link.id, tMs: 5000, up: !link.up }), () => {
      this.left = 'clock'; this.panel = 'left';
    });
  }

  showDraft() {
    this.pause();
    this.old = false;
    this.view = 'topology';
    this.restoreSelection();
  }

  showPrevious() {
    if (!this.stale || this.old) return;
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
    this.logs = true;
    this.draw();
    follow(this);
  }

  seek(target, byTime = false, playing = false) {
    if (!this.run) return;
    if (!playing) this.pause();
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
      this.selected = e?.nodeId ? [e.nodeId] : [];
      this.link = e?.kind === 'LINK' ? e.data.linkId : null;
      this.port = e?.portId ?? '';
      document.querySelector('#protocol')?.scrollTo(0, 0);
      document.querySelector('#inspector')?.scrollTo(0, 0);
    }
    this.draw();
    follow(this);
  }

  play() {
    if (!this.run) return;
    if (this.playing) { this.pause(); this.draw(); return; }
    if (this.run.atEnd) this.seek(0);
    this.playing = true;
    let last = performance.now(), time = this.run.state.tMs;
    const frame = now => {
      if (!this.playing) return;
      if (now - last >= 32) {
        time += Math.min(120, now - last) * this.speed;
        last = now;
        this.seek(time, true, true);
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

  async pin() {
    if (!this.run) return;
    this.pause();
    if (this.baseline && !await confirmAction('替换对照基线？', '原基线将由当前成功轮次替代。', '替换')) return;
    this.pinnedRun = this.run;
    this.baseline = new Replay(this.run.project, this.run.message);
    this.baseline.seek(this.run.state.seq, this.run.state.tMs);
    this.draw();
    toast('已固定基线，可修改一个变量重跑');
  }

  batch() { return batch(this); }
  fit() { fit(this); }
  check() { return actions.check(this); }
  examples() { return actions.examples(this); }
  sample() { return actions.sample(this); }
  packets() { return packets(this); }
  help() { return actions.help(this); }
}

const ui = new Studio();
ui.changed();
if (location.origin === SERVICE) ui.connect();
picker.onchange = () => {
  const file = picker.files[0];
  picker.value = '';
  actions.importFile(ui, file);
};
window.addEventListener('resize', () => { if (!ui.drag) ui.fit(); });
root.addEventListener('focusin', e => {
  if (ui.playing && e.target.matches('input,textarea,select')) {
    ui.pause();
    ui.draw();
  }
});
window.addEventListener('beforeunload', e => {
  if (ui.draft.dirty || modal.querySelector('.editor') || ui.session.active) { e.preventDefault(); e.returnValue = true; }
});
window.addEventListener('pagehide', () => {
  ui.pause();
  if (ui.session.status !== 'offline') ui.session.disconnect('已离开实验页面');
});
window.addEventListener('pageshow', e => {
  if (e.persisted && location.origin === SERVICE) ui.connect();
});
document.addEventListener('keydown', e => {
  if (modal.open || e.target.closest('input,textarea,select,[contenteditable]') || e.isComposing) return;
  const key = e.key.toLowerCase();
  const command = e.ctrlKey || e.metaKey;
  if (command && ['z', 'y', 's'].includes(key)) {
    e.preventDefault();
    if (key === 's') actions.save(ui);
    else ui.undo(key === 'y' || e.shiftKey);
    return;
  }
  if (command || e.altKey) return;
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
