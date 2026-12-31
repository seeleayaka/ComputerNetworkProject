import { html, live } from './ui.js';

// Preview never changes the project, inspector selection or undo history.
let frame;
export function clearPreview() {
  cancelAnimationFrame(frame);
  document.querySelectorAll('#surface [data-preview]').forEach(el => el.removeAttribute('data-preview'));
}

export function preview(owner, nodes, link, source) {
  clearPreview();
  const surface = document.querySelector('#surface');
  if (!surface) return;
  for (const el of surface.querySelectorAll('.device, .wire')) {
    if (el.dataset.node && nodes.includes(el.dataset.node) || link && el.dataset.link === link)
      el.dataset.preview = 'main';
    else if (source && el.dataset.node === source) el.dataset.preview = 'source';
  }
  // Native pickers can close without firing change (Escape or clicking outside).
  function check() {
    if (!owner.isConnected || !surface.isConnected ||
        (owner.tagName === 'SELECT' && !owner.matches(':open'))) clearPreview();
    else frame = requestAnimationFrame(check);
  }
  frame = requestAnimationFrame(check);
}

export function topologySelect(label, value, options, change, { links, source } = {}) {
  function show(event) {
    const picker = event.currentTarget;
    const id = event.target.value;
    const link = links?.find(l => l.id === id);
    preview(picker, link ? [link.a.nodeId, link.b.nodeId] : links ? [] : [id], link?.id, source);
  }
  return html`<select class="topology-select grow" title=${label} aria-label=${label}
    @pointerdown=${show} @pointerover=${e => { if (e.target.tagName === 'OPTION') show(e); }}
    @focusin=${show} @change=${e => { clearPreview(); change(e.target.value); }}>
    ${options.map(([id, text]) => html`<option value=${id} .selected=${live(id === value)}>${text}</option>`)}
  </select>`;
}
