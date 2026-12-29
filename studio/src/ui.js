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
    stroke="currentColor" stroke-width="1.85" fill="none" stroke-linejoin="round"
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
      .value=${live(String(value ?? ''))}
      @change=${event => {
        const input = event.target;
        if (!change) return;
        if (!input.checkValidity()) {
          input.reportValidity();
          input.value = value ?? '';
          return;
        }
        change(input.value === '' ? null : type === 'number' ? input.valueAsNumber : input.value);
      }} />
    ${unit ? html`<small>${unit}</small>` : nothing}
  </span></label>`;
};

export function select(label, value, options, change, cls = '', disabled = false) {
  return html`<select title=${label} aria-label=${label} class=${cls} ?disabled=${disabled}
    @change=${e => change(e.target.value)}>
    ${options.map(([id, text]) => html`<option value=${id} .selected=${live(String(id) === String(value))}>${text}</option>`)}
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
  const text = typeof content === 'string' ? content : JSON.stringify(content);
  link.href = URL.createObjectURL(new Blob([text], { type: type + ';charset=utf-8' }));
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
    const body = typeof content === 'function' ? content(done) : content;
    render(html`<header><h2>${title}</h2>${button('X', '关闭', back)}</header>
      <div class="modal-body">${body}</div>
      ${footer ? html`<footer>${footer(done, back)}</footer>` : nothing}`, el);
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
  if (type === 'host') return svg`<g stroke="currentColor" stroke-width="2.2" stroke-linejoin="round">
    <rect x="-23" y="-18" width="46" height="32" rx="4.5" fill="white"/>
    <rect x="-18.5" y="-13.5" width="37" height="22" rx="1" fill="currentColor" stroke="none" opacity=".15"/>
    <path d="M-5 14 -7 20H7L5 14M-13 20H13" fill="white" stroke-linecap="round"/>
    <path d="m-11 -7 5 4-5 4m8 0h9" stroke-linecap="round" fill="none"/></g>`;
  if (type === 'switch') return svg`<g stroke="currentColor" stroke-width="2.1" stroke-linejoin="round">
    <path d="M-25 -1 -16 -14 H16 L25 -1 V12 H-25Z" fill="white"/>
    <path d="M-25 -1H25V12H-25Z" fill="currentColor" opacity=".18"/>
    <path d="M-25 -1H25 M-10 -6 H10 L6 -9 M9 -11H-7L-11 -8" fill="none"/>
    ${[-19, -12, -5, 2, 9, 16].map(x => svg`<rect x=${x} y="4" width="3.5" height="3" stroke-width="1" fill="currentColor"/>`)}</g>`;
  return svg`<g stroke="currentColor" stroke-width="2.2" stroke-linejoin="round">
    <path d="M-24 -6 V7 A24 11 0 0 0 24 7V-6Z" fill="white"/>
    <path d="M-24 -6 V7 A24 11 0 0 0 24 7V-6Z" fill="currentColor" opacity=".14"/>
    <ellipse cy="-6" rx="24" ry="11" fill="white"/>
    <path d="m-13 -11 26 10m-26 0 26-10m-22 0h-4v3m22 7h4v-3M-9-1h-4v-3m22-7h4v3" fill="none" stroke-linecap="round"/>
  </g>`;
}
export const deviceIcon = (type, size = 36) => svg`<svg class="device-icon ${type}" viewBox="-30 -25 60 50"
  aria-hidden="true" width=${size} height=${size}>${deviceShape(type)}</svg>`;
