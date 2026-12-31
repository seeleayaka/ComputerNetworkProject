import { html, icon, button, nothing } from './ui.js';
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
  const hide = () => {
    document.querySelector('#modes')?.hidePopover();
    document.querySelector('.brand-home')?.focus();
  };
  return html`<button class="brand-home" popovertarget="modes" aria-label="NetLab 切换模式" title="切换模式">
    <img src="./mark.svg" width="24" height="24" alt=""><b>NetLab</b>${icon('ChevronDown', 14)}
  </button>
  <div id="modes" class="file-menu" popover>
    <button class="row-link" aria-label="自由实验" aria-current=${String(!ui.practice)} ?disabled=${!!ui.session.active}
      @click=${() => { hide(); ui.switchMode('free'); }}>${icon('Network')}自由实验${ui.practice ? nothing : icon('Check', 15)}</button>
    <button class="row-link" aria-label="教学场景" aria-current=${String(!!ui.practice)} ?disabled=${!!ui.session.active} @click=${() => { hide(); openSteps(ui); }}>
      ${icon('BookOpen')}教学场景${ui.practice ? icon('Check', 15) : html`<small>演示与练习</small>`}
    </button>
  </div>`;
}

function pageLinks(ui) {
  const active = ['protocol', 'compare', 'records'].includes(ui.view) ? 'layers' : ui.view;
  return html`<nav class="page-links" aria-label="工作台页面">
    ${pages.map(([id, glyph, title]) => html`<button class="text" aria-label=${title}
      aria-current=${active === id ? 'page' : nothing}
      @click=${() => ui.navigate(id)}>${icon(glyph, 16)}<span>${title}</span></button>`)}
  </nav>`;
}

export function navigation(ui, files, commands) {
  const title = ui.recordPreview && ui.runName || ui.name;
  const graph = ui.view === 'topology', editing = graph || ui.view === 'planner';
  const { draft } = ui;
  return html`<header class="topbar navigation">
    <div class="brand">${switchMode(ui)}${files}</div>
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
        ${button('PanelRight', '查看属性', () => ui.setPanel(ui.panel === 'right' ? '' : 'right'), ui.panel === 'right' ? 'active' : '')}
      ` : !editing && ui.view !== 'library' ? html`<button class="text back" aria-label="网络拓扑"
        @click=${() => ui.navigate('topology')}>${icon('ArrowLeft')}<span>返回网络</span></button>` : nothing}
      ${ui.live && (graph || ui.view === 'protocol') ?
        button('PanelBottom', ui.logs ? '收起详情' : '展开详情', () => ui.toggleDock()) : nothing}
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
    else { ui.collapsed = same; ui.draw(); }
    document.querySelector('.left .scroll')?.scrollTo(0, 0);
  };
  return html`<nav class="tools-rail" aria-label="网络工具">
    ${panels.map(([id, glyph, label]) => html`<button class="icon-button" title=${label} aria-label=${label}
      aria-expanded=${ui.sidebarVisible && id === ui.left} @click=${() => select(id)}>${icon(glyph, 18)}</button>`)}
    ${status}
  </nav>`;
}
