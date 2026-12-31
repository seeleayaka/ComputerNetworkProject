import { html, nothing } from './ui.js';

const storageKey = 'netlab.panel-widths.v1';
const railWidth = 50, defaultLeft = 214;
const limits = { left: [180, 480], right: [260, 600] };
const clamp = (n, min, max) => Math.min(max, Math.max(min, Math.round(n)));

function readWidths() {
  const result = {};
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    for (const side of Object.keys(limits)) {
      if (Number.isFinite(saved?.[side])) result[side] = clamp(saved[side], ...limits[side]);
    }
  } catch { /* Local storage may be disabled for offline files. */ }
  return result;
}

function remember() {
  try { localStorage.setItem(storageKey, JSON.stringify(widths)); }
  catch { /* The in-memory widths still work. */ }
}

const widths = readWidths();

// Shrink to fit only for this viewport. Keep the user's preferred widths
// when a panel is hidden or the window is temporarily narrow.
export function panelLayout(viewport, left, right, rail, preferred = widths) {
  const room = viewport - rail;
  const minimum = (left ? limits.left[0] : 0) + (right ? limits.right[0] : 0);
  const budget = Math.max(minimum, room - Math.min(420, Math.round(room * .36)));
  const bound = (side, other) => Math.min(limits[side][1], budget - other);
  const defaultRight = clamp((viewport - railWidth - defaultLeft) * .27, 302, 355);
  const l = left ? clamp(preferred.left ?? defaultLeft, limits.left[0], bound('left', right ? limits.right[0] : 0)) : 0;
  const r = right ? clamp(preferred.right ?? defaultRight, limits.right[0], bound('right', l)) : 0;
  return {
    left: left && { width: l, min: limits.left[0], max: bound('left', r) },
    right: right && { width: r, min: limits.right[0], max: bound('right', l) },
  };
}

function divider(ui, side, size) {
  if (!size) return nothing;
  const left = side === 'left';
  const label = left ? '左栏' : '右栏';
  const direction = left ? 1 : -1;
  const apply = width => {
    if (width === undefined) delete widths[side];
    else widths[side] = clamp(width, size.min, size.max);
    ui.draw();
  };

  function down(e) {
    if (!e.isPrimary || e.button !== 0) return;
    const el = e.currentTarget;
    const original = widths[side];
    el.focus({ preventScroll: true });
    el.setPointerCapture(e.pointerId);
    el.classList.add('dragging');
    const move = event => {
      if (event.pointerId === e.pointerId) apply(size.width + (event.clientX - e.clientX) * direction);
    };
    const end = event => {
      if (event.pointerId !== e.pointerId) return;
      el.classList.remove('dragging');
      el.onpointermove = el.onpointercancel = el.onlostpointercapture = null;
      if (event.type === 'pointercancel') {
        widths[side] = original;
        ui.draw();
      } else remember();
    };
    el.onpointermove = move;
    el.onpointercancel = el.onlostpointercapture = end;
  }

  function key(e) {
    const steps = { ArrowLeft: size.width - 16 * direction, ArrowRight: size.width + 16 * direction,
      Home: size.min, End: size.max, Enter: undefined };
    if (!Object.hasOwn(steps, e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    apply(steps[e.key]);
    remember();
  }

  return html`<div role="separator" class="panel-divider ${side}-divider" tabindex="0"
    aria-label=${'调整' + label + '宽度'} aria-orientation="vertical" aria-valuemin=${size.min}
    aria-valuemax=${size.max} aria-valuenow=${size.width} aria-valuetext=${size.width + ' 像素'}
    title=${'拖动调整' + label + '宽度，双击恢复默认'} @pointerdown=${down} @keydown=${key}
    @dblclick=${() => { apply(undefined); remember(); }}></div>`;
}

export function sidePanels(ui) {
  if (ui.mobile.matches || ui.view !== 'topology') return {};
  const { left, right } = panelLayout(window.innerWidth, ui.sidebarVisible, ui.panel === 'right',
    ui.leftMode === 'hidden' ? 0 : railWidth);
  return {
    style: '--rail:' + (left?.width ?? 0) + 'px;--inspector:' + (right?.width ?? 0) + 'px',
    left: divider(ui, 'left', left), right: divider(ui, 'right', right),
  };
}
