import { html, icon, button, choiceMenu, nothing, toast } from './ui.js';
import { save } from './actions.js';
import { objectiveHeading } from './objective.js';
import { zoomTools } from './canvas.js';
import { openSteps } from './steps.js';

const pages = [
  ['topology', 'Network', '网络工作台'],
  ['planner', 'Clock3', '实验编排'],
  ['layers', 'Activity', '仪表查看'],
  ['library', 'BookOpen', '协议库'],
];

function switchMode(ui) {
  return choiceMenu({
    id: 'modes', label: 'NetLab 切换模式', title: '切换模式', className: 'brand-home',
    trigger: html`<img src="./mark.svg" width="24" height="24" alt=""><b>NetLab</b>${icon('ChevronDown', 14)}`,
    choices: [
      { key: 'free', name: '自由实验', graphic: icon('Network'), hint: '自己搭网、设计实验' },
      { key: 'teach', name: '教学实验', graphic: icon('BookOpen'), hint: '学原理，跟着步骤搭网' },
    ],
    selected: ui.practice ? 'teach' : 'free',
    disabled: !!ui.session.active,
    choose: id => id === 'free' ? ui.switchMode(id) : openSteps(ui),
  });
}

function pageLinks(ui) {
  const active = ['protocol', 'compare', 'records'].includes(ui.view) ? 'layers' : ui.view;
  return html`<nav class="page-links" aria-label="工作台页面">
    ${pages.map(([id, glyph, title]) => html`<button class="text" aria-label=${title}
      aria-current=${active === id ? 'page' : nothing}
      @click=${() => ui.navigate(id)}>${icon(glyph, 16)}<span>${title}</span></button>`)}
  </nav>`;
}

function panelToggle(ui, side) {
  const left = side === 'left';
  const open = left ? ui.sidebarVisible : ui.panel === 'right';
  const label = left ? (open ? '收起左栏' : '展开左栏') : (open ? '收起右栏' : '查看属性');
  const toggle = () => left ? ui.toggleSidebar() : ui.setPanel(open ? '' : 'right');
  return html`<button type="button" class="icon-button panel-toggle"
    title=${!left && !open ? '展开右栏 · 查看属性' : label} aria-label=${label} aria-expanded=${open}
    @click=${toggle}>${icon(left ? 'PanelLeft' : 'PanelRight', 17)}</button>`;
}

function projectTitle(ui) {
  const title = ui.recordPreview && ui.runName || ui.name;
  if (ui.old) return html`<h1 title=${title}>${title}</h1>`;

  function start() {
    ui.renaming = true;
    ui.draw();
    const input = document.querySelector('.project-name-input');
    input.focus();
    input.select();
  }

  function finish(input, key) {
    if (!ui.renaming || !input.isConnected) return;
    const name = input.value.trim();
    const commit = key !== 'Escape' && name && name !== ui.name;
    if (commit && /[\\/:*?"<>|]|[.]$|^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:[.]|$)/i.test(name)) {
      toast('工程名无法用作文件名，请换一个名称', true);
      if (key) { input.select(); return; }
    } else if (commit) {
      ui.draft.rename(name);
      if (!ui.stale) ui.runName = name;
    }
    ui.renaming = false;
    ui.draw();
    if (key) document.querySelector('.project-name')?.focus({ preventScroll: true });
    if (key === 'save') save(ui);
  }

  function keydown(e) {
    if (e.isComposing || e.keyCode === 229) return;
    const key = (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' ? 'save' : e.key;
    if (!['Enter', 'Escape', 'save'].includes(key)) return;
    e.preventDefault();
    e.stopPropagation();
    finish(e.currentTarget, key);
  }

  return html`<h1>${ui.renaming ? html`
    <input class="project-name-input" aria-label="工程名称" maxlength="64" autocomplete="off"
      .value=${ui.name} @keydown=${keydown} @blur=${e => finish(e.currentTarget)}>` : html`
    <button class="project-name" type="button" aria-label="重命名工程" title=${title + ' · 单击重命名'}
      @click=${start}>${title}</button>
    ${ui.draft.dirty ? html`<span aria-label="尚未保存" title="尚未保存"> *</span>` : nothing}`}
  </h1>`;
}

export function navigation(ui, files, commands) {
  const back = !['topology', 'planner', 'library'].includes(ui.view);
  const cancel = ui.session.active && !['topology', 'planner'].includes(ui.view);
  return html`<header class="topbar navigation">
    <div class="brand">
      ${switchMode(ui)}${files}
    </div>
    <div class="project-heading">
      ${projectTitle(ui)}
      ${objectiveHeading(ui)}
    </div>
    ${back || cancel ? html`<div class="workspace-heading">
      ${back ? html`<button class="text back" aria-label="网络拓扑"
        @click=${() => ui.navigate('topology')}>${icon('ArrowLeft')}<span>返回网络</span></button>` : nothing}
      ${cancel ? commands : nothing}
    </div>` : nothing}
    ${pageLinks(ui)}
  </header>`;
}

export function editActions(ui, commands) {
  const graph = ui.view === 'topology';
  return html`<div class="edit-actions" role="group" aria-label=${graph ? '画布操作' : '编排操作'}>
    <div class="action-strip">
      <div class="row undo-tools">
        ${button('Undo2', '撤销 (Ctrl+Z)', () => ui.undo(false), '', ui.old || !ui.draft.undoStack.length)}
        ${button('Redo2', '重做 (Ctrl+Y)', () => ui.undo(true), '', ui.old || !ui.draft.redoStack.length)}
      </div>
      ${graph ? html`${zoomTools(ui)}${panelToggle(ui, 'right')}` : nothing}
    </div>
    ${commands}
  </div>`;
}

const panels = [['devices', 'Boxes', '设备库'], ['objects', 'List', '对象列表'],
  ['roles', 'Settings2', '协议配置'], ['files', 'FolderOpen', '实验目录']];

export function toolsRail(ui, status) {
  const select = id => {
    const same = ui.left === id && ui.sidebarVisible;
    ui.left = id;
    if (id === 'devices') ui.palette = true;
    if (ui.mobile.matches) ui.setPanel(same ? '' : 'left');
    else { ui.leftCollapsed = same; ui.draw(); }
    document.querySelector('.left .scroll')?.scrollTo(0, 0);
  };
  const tools = ui.practice ? [['guide', 'BookOpen', '本课步骤'], ...panels] : panels;
  return html`<nav class="tools-rail" aria-label="网络工具">
    ${tools.map(([id, glyph, label]) => html`<button class="icon-button" title=${label} aria-label=${label}
      aria-expanded=${ui.sidebarVisible && id === ui.left} @click=${() => select(id)}>${icon(glyph, 18)}</button>`)}
    ${ui.mobile.matches ? nothing : panelToggle(ui, 'left')}
    ${status}
  </nav>`;
}
