import { html, icon, nothing } from './ui.js';
import { presets, workspaceProject } from './project.js';
import { choices, setGoal } from './lab-model.js';

export const exercises = {
  lan: { device: 'switch', name: '交换机学习', hint: '从 A 发帧给 B，再从 B 回复 A。点击 S1 查看出口和 MAC 地址表。' },
  rip: { device: 'router', name: 'RIP 路由收敛', hint: '运行后查看 R1 的路由表。试着断开 R1-R4，观察下一跳怎样变化。' },
};

// An exercise starts from an explicit teaching network. The user's wiring,
// source approvals, records and cursor belong to the other workbench.
export function practiceProject(id) {
  const lan = id === 'lan';
  const p = structuredClone(workspaceProject(lan ? presets.lan3 : presets.campus));
  p.flows = [];
  p.actions = [];
  if (lan) {
    for (const n of p.nodes) for (const port of n.ports) Object.assign(port, { ip: null, bits: null, gateway: null });
  }
  const goal = lan ? 'ethernet' : 'rip';
  setGoal(p, goal, [...choices(p, goal), 'line'], lan ? 3000 : 10000);
  return p;
}

export function practiceBar(ui) {
  if (!ui.practice) return nothing;
  return html`<div class="practice-bar row">
    <strong>教学练习</strong>
    ${ui.documentId === 0 && ui.view === 'topology' && !ui.old ?
      html`<span>${exercises[ui.practice].hint}</span>` : nothing}
    <button class="text right" ?disabled=${!!ui.session.active} @click=${() => ui.switchMode('free')}>
      ${icon('ArrowLeft', 14)}返回自由实验</button>
  </div>`;
}
