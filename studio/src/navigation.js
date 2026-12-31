import { html, icon, button, choiceMenu, nothing } from './ui.js';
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
      { key: 'free', name: '自由实验', graphic: icon('Network') },
      { key: 'teach', name: '教学场景', graphic: icon('BookOpen'), hint: '演示与练习' },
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
  const open = left ? ui.leftMode !== 'hidden' : ui.panel === 'right';
  const label = left ? (open ? '收起左栏' : '展开左栏') : (open ? '收起右栏' : '查看属性');
  const toggle = () => left ? ui.toggleSidebar() : ui.setPanel(open ? '' : 'right');
  return html`<button type="button" class="icon-button panel-toggle"
    title=${!left && !open ? '展开右栏 · 查看属性' : label} aria-label=${label} aria-expanded=${open}
    @click=${toggle}>${icon(left ? 'PanelLeft' : 'PanelRight', 17)}</button>`;
}

export function navigation(ui, files, commands) {
  const title = ui.recordPreview && ui.runName || ui.name;
  const graph = ui.view === 'topology', editing = graph || ui.view === 'planner';
  const { draft } = ui;
  return html`<header class="topbar navigation">
    <div class="brand">
      ${graph && !ui.mobile.matches ? panelToggle(ui, 'left') : nothing}
      ${switchMode(ui)}${files}
    </div>
    <div class="project-heading">
      <h1 title=${title}>${title}${!ui.old && draft.dirty ? html`<span aria-label="尚未保存" title="尚未保存"> *</span>` : nothing}</h1>
      ${objectiveHeading(ui)}
    </div>
    ${pageLinks(ui)}
    <div class="workspace-heading">
      ${editing ? html`<div class="row undo-tools">
        ${button('Undo2', '撤销 (Ctrl+Z)', () => ui.undo(false), '', ui.old || !draft.undoStack.length)}
        ${button('Redo2', '重做 (Ctrl+Y)', () => ui.undo(true), '', ui.old || !draft.redoStack.length)}
      </div>` : nothing}
      ${graph ? html`${zoomTools(ui)}
        ${panelToggle(ui, 'right')}
      ` : !editing && ui.view !== 'library' ? html`<button class="text back" aria-label="网络拓扑"
        @click=${() => ui.navigate('topology')}>${icon('ArrowLeft')}<span>返回网络</span></button>` : nothing}
      ${editing || ui.session.active ? commands : nothing}
    </div>
  </header>`;
}

const panels = [['devices', 'Boxes', '设备库'], ['objects', 'List', '对象列表'],
  ['roles', 'Settings2', '协议配置'], ['examples', 'FolderOpen', '示例和回放']];

export function toolsRail(ui, status) {
  const select = id => {
    const same = ui.left === id && ui.sidebarVisible;
    ui.left = id;
    if (id === 'devices') ui.palette = true;
    if (ui.mobile.matches) ui.setPanel(same ? '' : 'left');
    else { ui.leftMode = same ? 'rail' : 'open'; ui.draw(); }
    document.querySelector('.left .scroll')?.scrollTo(0, 0);
  };
  return html`<nav class="tools-rail" aria-label="网络工具">
    ${panels.map(([id, glyph, label]) => html`<button class="icon-button" title=${label} aria-label=${label}
      aria-expanded=${ui.sidebarVisible && id === ui.left} @click=${() => select(id)}>${icon(glyph, 18)}</button>`)}
    ${status}
  </nav>`;
}
