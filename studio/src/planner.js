import { experiments } from './contrast-view.js';
import { html, icon, nothing } from './ui.js';
import { flows, clock } from './setup.js';
import { scenes } from './lab-view.js';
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
  const showSearch = all.length > 5 || (all.length > 0 && !!ui.stepSearch);
  const rows = all.filter(t => (t.title + ' ' + t.detail).toLowerCase().includes(term));
  const current = all.find(t => t.key === ui.planSelection);
  const canStudy = ui.online && ui.session.build !== 'd1-synthetic';
  const title = [p.lab ? layerNames[p.lab.layer] + (p.lab.goal ? ' · ' + names[p.lab.goal] : '') : '当前编排',
    name && name !== '当前编排' ? name : ''].filter(Boolean).join(' · ');
  return html`<div class="planner">
    <section class="plan-main" aria-label="实验步骤">
      <div class="row plan-head">
        <h2 title=${title}>${title}</h2>
        <button class="text" title="管理编排" aria-label="管理编排" @click=${() => scenes(ui)} ?disabled=${busy}>${icon('FolderOpen')}<span>管理编排</span></button>
        ${p.nodes.length ? html`<button class="text" aria-label="批量实验" @click=${() => openStudy(ui)} ?disabled=${busy || !canStudy}
          title=${canStudy ? '改变一个参数，逐组实验' : '连接本机服务后可用'}>${icon('GitCompareArrows')}<span>批量实验</span></button>` : nothing}
        ${actions}
      </div>
      ${showSearch ? html`<div class="plan-search row">
        <b>${all.length} 个步骤</b>
        <input type="search" placeholder="搜索步骤、设备、端口或链路" aria-label="搜索步骤"
          .value=${ui.stepSearch || ''} @input=${e => { ui.stepSearch = e.target.value; ui.draw(); }}>
      </div>` : nothing}
      <div class="scroll plan-steps">
        ${!all.length ? html`<div class="empty-center">
          ${icon('Clock3', 26)}<h3>还没有添加步骤</h3>
          ${!p.nodes.length ? html`<p>先搭建网络，再添加输入或安排故障。</p>
            <button @click=${() => ui.navigate('topology')}>去搭建网络</button>` :
            html`<p>${p.lab?.goal === 'rip' ? '只观察 RIP 通告时，可以直接运行。' :
              '可添加实验输入，也可只观察协议运行或链路通断。'}</p>
              ${p.links.length && ui.planTab !== 'clock' ? html`
                <button @click=${() => ui.openPlan('clock')}>安排链路通断</button>` : nothing}`}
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
      <div class="scroll">${ui.planTab === 'clock' ? html`${clock(ui)}${experiments(ui)}` : flows(ui)}</div>
    </aside>
  </div>`;
}
