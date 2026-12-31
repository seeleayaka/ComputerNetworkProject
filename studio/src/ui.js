import { html, render, svg, nothing } from 'lit-html';
import { unsafeSVG } from 'lit-html/directives/unsafe-svg.js';
import { live } from 'lit-html/directives/live.js';
import {
  MousePointer2, Cable, Plus, Minus, X, Maximize, Square, Check, Pin, PinOff, ChevronDown,
  ChevronRight, ChevronUp, Cpu, Monitor, Router, Server, Network, Waypoints, FilePlus2,
  Download, Upload, FolderOpen, Save, Clock3, Timer, Settings2, Play, Pause, SkipBack,
  SkipForward, StepForward, StepBack, ArrowRight, ArrowLeft, ArrowUpRight, GitCompareArrows,
  Table2, Activity, PanelLeft, PanelRight, CircleAlert, CircleHelp, CircleCheck, TriangleAlert,
  ShieldCheck, ShieldQuestion, FlaskConical, Code2, PencilLine, Trash2, Copy, RotateCcw,
  Undo2, Redo2, RefreshCw, Wifi, WifiOff, Send, Layers3, Boxes, Package, Search,
  FileJson2, FileText, ChartLine, History, Lock, Link2, Zap, Hand, Focus, LayoutGrid,
  BookOpen, List, PanelBottom, Info, Move, ArrowLeftRight, CircleDot, Unplug,
  Shuffle, Ban, Ruler, RectangleEllipsis, CirclePlus, BetweenHorizontalEnd,
} from 'lucide';

export { html, render, svg, nothing, live };
const glyphs = {
  MousePointer2, Cable, Plus, Minus, X, Maximize, Square, Check, Pin, PinOff, ChevronDown,
  ChevronRight, ChevronUp, Cpu, Monitor, Router, Server, Network, Waypoints, FilePlus2,
  Download, Upload, FolderOpen, Save, Clock3, Timer, Settings2, Play, Pause, SkipBack,
  SkipForward, StepForward, StepBack, ArrowRight, ArrowLeft, ArrowUpRight, GitCompareArrows,
  Table2, Activity, PanelLeft, PanelRight, CircleAlert, CircleHelp, CircleCheck, TriangleAlert,
  ShieldCheck, ShieldQuestion, FlaskConical, Code2, PencilLine, Trash2, Copy, RotateCcw,
  Undo2, Redo2, RefreshCw, Wifi, WifiOff, Send, Layers3, Boxes, Package, Search,
  FileJson2, FileText, ChartLine, History, Lock, Link2, Zap, Hand, Focus, LayoutGrid,
  BookOpen, List, PanelBottom, Info, Move, ArrowLeftRight, CircleDot, Unplug,
  Shuffle, Ban, Ruler, RectangleEllipsis, CirclePlus, BetweenHorizontalEnd,
};
const cache = new Map();
export function icon(name, size = 16) {
  // Only static, bundled Lucide primitives pass through this SVG directive.
  if (!cache.has(name)) {
    const shapes = glyphs[name].map(([tag, attrs]) =>
      '<' + tag + ' ' + Object.entries(attrs).map(([k, v]) => k + '="' + v + '"').join(' ') + '/>');
    cache.set(name, unsafeSVG(shapes.join('')));
  }
  return svg`<svg class="icon" aria-hidden="true" viewBox="0 0 24 24" width=${size} height=${size}
    stroke="currentColor" stroke-width="1.8" fill="none" stroke-linejoin="round"
    stroke-linecap="round">${cache.get(name)}</svg>`;
}

export const button = (glyph, title, action, cls = '', disabled = false) =>
  html`<button type="button" aria-label=${title} title=${title} class="icon-button ${cls}"
    ?disabled=${disabled} @click=${action}>${icon(glyph, 17)}</button>`;

export const field = (label, value, change, options = {}) => {
  const { min, max, type = min == null ? 'text' : 'number', placeholder = '', unit, name, required } = options;
  return html`<label class="field"><span>${label}</span><span class="control">
    <input type=${type} aria-label=${label} name=${name || nothing} ?required=${required}
      min=${min ?? nothing} max=${max ?? nothing} placeholder=${placeholder}
      .value=${String(value ?? '')}
      @change=${event => {
        const input = event.target;
        if (!change) return;
        if (!input.checkValidity()) {
          input.reportValidity();
          input.value = value ?? '';
          return;
        }
        // Keep uncommitted text across redraws, and restore the model if the edit is rejected.
        const next = input.value === '' ? null : type === 'number' ? input.valueAsNumber : input.value;
        input.value = value ?? '';
        change(next);
        if (input.closest('dialog')) input.value = next ?? '';
      }} />
    ${unit ? html`<small>${unit}</small>` : nothing}
  </span></label>`;
};

// Keep the native option order and keyboard behavior, even without base-select.
export function optionGroups(...groups) {
  return groups.filter(group => group.length).flatMap((group, i) =>
    group.map(([id, label, hint], j) => [id, label, hint, i > 0 && j === 0]));
}

export function select(label, value, options, change, cls = '', disabled = false) {
  return html`<select title=${label} aria-label=${label} class=${cls} ?disabled=${disabled}
    @change=${e => change(e.target.value)}>
    ${options.map(([id, text, hint, start]) => html`<option value=${id} class=${start ? 'group-start' : nothing}
      .selected=${live(String(id) === String(value))}>${hint ?
      html`<span>${text}<span class="option-separator"> · </span><span class="option-hint">${hint}</span></span>` : text}</option>`)}
  </select>`;
}

export const toggle = (label, value, change, disabled = false) =>
  html`<label class="toggle"><input type="checkbox" .checked=${live(value)} ?disabled=${disabled}
    @change=${e => change(e.target.checked)}><span>${label}</span></label>`;

export const kv = (label, value, cls = '') =>
  html`<div class="kv ${cls}"><span>${label}</span><strong>${value ?? '未记录'}</strong></div>`;
export const table = (headings, rows) => html`<div class="table-wrap"><table>
  <thead><tr>${headings.map(h => html`<th>${h}</th>`)}</tr></thead>
  <tbody>${rows.map(row => html`<tr>${row.map(v => html`<td>${v ?? '—'}</td>`)}</tr>`)}</tbody>
</table></div>`;

let toastTimer;
export function toast(message, error = false) {
  const el = document.querySelector('#toast');
  el.className = error ? 'show error' : 'show';
  el.textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = ''; }, error ? 6200 : 3200);
}

export function download(file, content, type = 'application/json') {
  const link = document.createElement('a');
  const text = typeof content === 'string' || content instanceof Blob ? content : JSON.stringify(content);
  link.href = URL.createObjectURL(text instanceof Blob ? text : new Blob([text], { type: type + ';charset=utf-8' }));
  link.download = file.replace(/[\\/:*?"<>|]/g, '_');
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

export function showDialog(title, content, footer, cls = '', cancel) {
  const el = document.querySelector('#modal');
  if (el.open) return Promise.resolve(null);
  return new Promise(resolve => {
    const done = result => {
      el.close();
      el.oncancel = null;
      render(nothing, el);
      resolve(result);
    };
    const back = () => cancel ? cancel(done, el) : done(null);
    el.oncancel = e => { e.preventDefault(); back(); };
    el.className = cls;
    el.setAttribute('aria-label', title);
    const refresh = () => render(html`<header><h2>${title}</h2>${button('X', '关闭', back)}</header>
      <div class="modal-body">${typeof content === 'function' ? content(done, refresh) : content}</div>
      ${footer ? html`<footer>${footer(done, back, refresh)}</footer>` : nothing}`, el);
    refresh();
    el.showModal();
  });
}

export function confirmAction(title, text, ok = '确认', danger = false) {
  return showDialog(title, text, (done, back) => html`<button @click=${back}>取消</button>
    <button class=${danger ? 'danger' : 'primary'} @click=${() => done(true)}>${ok}</button>`);
}

export function detail(title, text, cls = '') {
  return showDialog(title, text, done => html`<button class="primary" @click=${() => done(null)}>关闭</button>`, cls);
}

export function deviceShape(type) {
  if (type === 'host') return svg`<g stroke="currentColor" stroke-width="1.55" stroke-linejoin="round">
    <path d="M-5 13 -7 23H7L5 13M-15 23H15" fill="#dedede"/>
    <rect x="-30" y="-23" width="60" height="37.5" rx="3.2" fill="#e7e7e7"/>
    <path fill="#383838" d="M-30 9V-20Q-30-23-27-23H27Q30-23 30-20V9Z"/>
    <path stroke="#fff" fill="none" stroke-width="1.85" d="m-21-15 6 5-6 5m9-1h8"/>
  </g>`;
  if (type === 'switch') return svg`<g stroke="currentColor" stroke-width="1.45" stroke-linejoin="round">
    <path d="M-30 -2 -22 -14 H22 L30 -2V10Q30 12 28 12H-28Q-30 12-30 10Z" fill="#fff"/>
    <path d="M-30-2H30V10Q30 12 28 12H-28Q-30 12-30 10Z" fill="#e7e7e7"/>
    <path d="M-10-8H10M-8-10-10-8-8-6M8-10 10-8 8-6M19 3.8H25M19 6.5H25" fill="none"/>
    ${[-25, -18.5, -12, -5.5, 1, 7.5].map(x => svg`<rect x=${x} y="2" width="4.8" height="6" stroke="none" fill="currentColor"/>`)}
  </g>`;
  return svg`<g stroke="currentColor" stroke-width="1.5" stroke-linejoin="round">
    <path d="M-30-8V7a30 13 0 0 0 60 0V-8Z" fill="#c5c5c5"/>
    <path d="M-30-8V2a30 13 0 0 0 60 0V-8Z" fill="#ededed"/>
    <ellipse cy="-8" rx="30" ry="13" fill="white"/>
    <path d="M-22 6l4.5 1.8M-15.5 8.4l3.8 1.1" stroke-width="2.4"/>
    <path d="M-18-8H18M-13-11.5-18-8-13-4.5M13-11.5 18-8 13-4.5M0-16V0M-4-13l4-3 4 3M-4-3 0 0 4-3"
      fill="none" stroke-width="2.05" stroke-linecap="round"/>
  </g>`;
}
export const deviceIcon = (type, size = 36) => svg`<svg class="device-icon ${type}" viewBox="-33 -27 66 54"
  aria-hidden="true" width=${size} height=${size}>${deviceShape(type)}</svg>`;

// Keep labels in the same column even when a row has no trailing check.
export function choiceMenu({ id, label, title = label, trigger, className, choices, selected, choose, disabled = false }) {
  function move(e) {
    const trigger = e.currentTarget.hasAttribute('popovertarget');
    if (!(trigger ? ['ArrowDown', 'ArrowUp'] : ['ArrowDown', 'ArrowUp', 'Home', 'End']).includes(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    const popup = document.getElementById(id);
    if (!popup.matches(':popover-open')) popup.showPopover({ source: e.currentTarget });
    const rows = [...popup.querySelectorAll('button:not(:disabled)')];
    const at = rows.indexOf(document.activeElement);
    const back = e.key === 'ArrowUp';
    const target = e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 :
      at < 0 ? (back ? rows.length - 1 : 0) : (at + (back ? -1 : 1) + rows.length) % rows.length;
    rows[target]?.focus({ preventScroll: true });
  }
  function pick(key) {
    const popup = document.getElementById(id);
    popup.hidePopover();
    popup.previousElementSibling.focus({ preventScroll: true });
    choose(key);
  }
  return html`<button type="button" class=${className} popovertarget=${id} aria-label=${label}
    title=${title} @keydown=${move}>${trigger}</button>
    <div id=${id} class="file-menu choice-menu" popover role="group" aria-label=${label} @keydown=${move}>
      ${choices.map(({ key, name, graphic, hint }) => html`<button type="button" class="row-link" aria-label=${name}
        aria-current=${selected === key ? 'true' : nothing} ?disabled=${disabled} @click=${() => pick(key)}>
        ${graphic}<span>${name}${hint ? html`<small>${hint}</small>` : nothing}</span>
        ${selected === key ? icon('Check', 15) : nothing}
      </button>`)}
    </div>`;
}
