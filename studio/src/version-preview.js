import { choose, roleTitle } from './library.js';
import { supportsRole } from './roles.js';
import { html, nothing, toast } from './ui.js';

// Preview against a private library. The saved global and per-device choices
// are touched only by an explicit Apply. A captured call retains its inputs.
export function previewRole(ui, id) {
  const { protocol, role } = ui.lab;
  const p = ui.draft.data;
  const copy = { protocols: structuredClone(p.protocols), programs: p.programs };
  choose(copy, protocol, role, id);
  Object.assign(ui.lab, { preview: { id, protocols: copy.protocols, source: p.protocols },
    original: false, reviewed: false, result: null, device: null });
}

export function discardPreview(lab) {
  Object.assign(lab, { preview: null, original: !!lab.record, reviewed: false, result: null });
}

export function deployment(ui) {
  const lab = ui.lab;
  const { preview, protocol, role } = lab;
  if (!preview) return nothing;
  const targets = ui.data.nodes.filter(n => supportsRole(n, protocol, role) && n.protocolRoles?.[protocol]?.[role] === undefined);
  const apply = () => {
    if (ui.session.active || ui.old || ui.draft.data.protocols !== preview.source) return;
    ui.edit(p => choose(p, protocol, role, preview.id), () => {
      discardPreview(lab);
      lab.original = false;
      toast('已应用到全局角色，本机指定的版本保持不变');
    });
  };
  return deploymentBar(ui, [roleTitle(protocol, role) + '。' + effect(targets)], apply,
    () => { discardPreview(lab); ui.draw(); });
}

export function effect(targets) {
  return targets.length ? '继承设备为 ' + targets.map(n => n.id).join('、') : '仅影响后续继承此角色的设备';
}

export function deploymentBar(ui, details, apply, discard) {
  return html`<div class="role-hint staged-version">
    <div>试用中 · 尚未应用
      ${details.map(text => html`<div>${text}</div>`)}
    </div>
    <div class="row">
      <button ?disabled=${!!ui.session.active} @click=${apply}>应用到全局</button>
      <button class="text" ?disabled=${!!ui.session.active} @click=${discard}>结束试用</button>
    </div>
  </div>`;
}
