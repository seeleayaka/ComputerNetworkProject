import { hasPlan } from './lab-model.js';
import { experiments } from './contrast-view.js';
import { html, icon, nothing } from './ui.js';
import { flows, clock } from './setup.js';
import { chooseGoal, scenes } from './lab-view.js';
import { openStudy } from './study-view.js';
import { stepsOf, reschedule } from './plan-model.js';
import { layerNames, names } from './lab-model.js';

function focusStep(ui, item) {
  ui.planSelection = item.key;
  ui.planTab = ['action', 'control'].includes(item.kind) ? 'clock' : 'flows';
  ui.draw();
  const selector = { control: '[data-control]', action: '[data-action]', native: '[data-native]', flow: '[data-flow]' }[item.kind];
  const row = document.querySelectorAll('.plan-fields ' + selector)[item.index];
  if (!row) return;
  const detail = row.closest('details');
  if (detail) detail.open = true;
  row.scrollIntoView({ block: 'nearest' });
  row.querySelector('select, input')?.focus({ preventScroll: true });
}

function ruler(ui, steps, current) {
  const timed = steps.filter(t => t.time != null);
  if (!timed.length) return nothing;
  const min = Math.min(0, timed[0].time), max = Math.max(1, ui.data.lab?.endMs ?? 10000, timed.at(-1).time);
  const markers = new Map();
  for (const item of timed) {
    if (!markers.has(item.time)) markers.set(item.time, []);
    markers.get(item.time).push(item);
  }
  return html`<div class="plan-ruler">
    <div class="section-title"><h3>时间轴</h3><small>${min} – ${max} ms</small></div>
    <div class="plan-track">
      ${[...markers].map(([time, group]) => html`<button class="time-mark"
        style=${'left:' + 100 * (time - min) / (max - min) + '%'} aria-pressed=${group.includes(current)}
        aria-label=${'定位 ' + time + ' ms'} title=${group.map(t => t.title).join('、') + ' · ' + time + ' ms'}
        @click=${() => focusStep(ui, group[(group.indexOf(current) + 1) % group.length])}></button>`)}
    </div>
    ${current?.time != null ? html`<label class="row">
      <span>${current.title} · ${current.time} ms</span>
      <input aria-label="调整步骤时刻" type="range" min=${current.kind === 'action' ? min : 0} max=${max}
        .value=${String(current.time)} @change=${e => ui.edit(p => reschedule(p, current, e.target.valueAsNumber))}>
    </label>` : nothing}
  </div>`;
}

export function planner(ui, actions) {
  const p = ui.data, busy = !!ui.session.active;
  const request = ui.draft.workspace?.request;
  const name = request?.snapshot.plans?.find(item => item.id === request.planId)?.name;
  const all = stepsOf(p), term = ui.stepSearch?.trim().toLowerCase() || '';
  const rows = all.filter(t => (t.title + ' ' + t.detail).toLowerCase().includes(term));
  const current = all.find(t => t.key === ui.planSelection);
  const canStudy = ui.online && p.nodes.length && ui.session.build !== 'd1-synthetic' && !busy;
  return html`<div class="planner">
    <section class="plan-main" aria-label="实验步骤">
      <div class="row plan-head">
        <h2>${p.lab ? layerNames[p.lab.layer] + (p.lab.goal ? ' · ' + names[p.lab.goal] : '') : '当前编排'}${name ? ' · ' + name : ''}</h2>
        <button @click=${() => scenes(ui)} ?disabled=${busy}>${icon('FolderOpen')}管理编排</button>
        <button @click=${() => openStudy(ui)} ?disabled=${!canStudy}
          title=${canStudy ? '改变一个参数，逐组实验' : '连接本机服务并搭好网络后可用'}>${icon('GitCompareArrows')}批量实验</button>
        ${actions}
      </div>
      ${all.length ? html`<div class="plan-search row">
        <b>${all.length} 个步骤</b>
        <input type="search" placeholder="搜索步骤、设备、端口或链路" aria-label="搜索步骤"
          .value=${ui.stepSearch || ''} @input=${e => { ui.stepSearch = e.target.value; ui.draw(); }}>
      </div>` : nothing}
      <div class="scroll plan-steps">
        ${!all.length ? html`<div class="empty-center">
          ${icon('Clock3', 30)}<h3>还没有添加步骤</h3>
          <p>可添加实验输入，也可只安排断链和恢复。RIP 通告无需主机发包。</p>
          ${!p.nodes.length ? html`<button @click=${() => ui.navigate('topology')}>回到网络工作台</button>` :
            html`<button @click=${() => ui.openPlan('clock')}>安排链路通断</button>`}
        </div>` : !rows.length ? html`<p>没有匹配的步骤</p>` : rows.map(t => html`
          <button class="step-line" aria-pressed=${current === t} @click=${() => focusStep(ui, t)}>
            <span>${t.when ? '待定' : t.time + ' ms'}</span><span><strong>${t.title}</strong>
              <small>${t.detail}${t.when ? ' · ' + t.when.event + ' 第 ' + t.when.nth + ' 次后 ' + t.offset + ' ms' : ''}</small>
            </span><small>${t.count} 次</small>${icon('ChevronRight', 15)}
          </button>`)}
      </div>
      ${ruler(ui, all, current)}
    </section>
    <aside class="plan-fields">
      <nav class="tabs" aria-label="编排参数">
        ${[['flows', '实验输入'], ['clock', '时序与故障']].map(([key, title]) => html`<button
          aria-pressed=${ui.planTab === key} @click=${() => ui.openPlan(key)}>${title}</button>`)}
      </nav>
      <div class="scroll">${ui.planTab === 'clock' ? html`${clock(ui)}${experiments(ui)}` : flows(ui)}
        ${!hasPlan(p) && ui.planTab === 'clock' ? html`<button @click=${() => chooseGoal(ui)}>选择实验目标</button>` : nothing}
      </div>
    </aside>
  </div>`;
}
