import { html, svg, icon, deviceShape, nothing } from './ui.js';
import { courseById } from './course-catalog.js';
import { courseProgress } from './course-progress.js';
import { openSteps } from './steps.js';

export function practiceState(ui) {
  if (!ui.practice) return null;
  const course = courseById.get(ui.practice);
  // Sample replays, imported records and comparisons are never a student's test.
  const run = ui.run && ui.run === ui.practiceRun && ui.live === ui.run &&
    !ui.stale && !ui.old && !ui.recordPreview ? ui.run : null;
  return { course, run, ...courseProgress(course, ui.draft.data, run) };
}

function guide(ui) {
  ui.navigate('topology');
  ui.left = 'guide';
  ui.setPanel(ui.mobile.matches ? 'left' : ui.panel);
  document.querySelector('.left .scroll')?.scrollTo(0, 0);
}

export function practiceBar(ui) {
  const state = ui.guide;
  if (!state) return nothing;
  const { active, course, list, count } = state;
  const other = ui.view !== 'topology' || ui.left !== 'guide' || !ui.sidebarVisible;
  return html`<div class="practice-bar row">
    <button class="text" aria-label="查看本课步骤" @click=${() => guide(ui)}>
      ${icon('BookOpen', 15)}${course.name}<span>${count} / ${list.length}</span>
    </button>
    ${other && active ? html`<span class="practice-current guide-prompt">${active.hint}</span>` :
      html`<span class="practice-current">${active ? active.title : '已完成核对'}</span>`}
    <button class="text right" ?disabled=${!!ui.session.active} @click=${() => openSteps(ui)}>
      ${icon('Play', 13)}重看原理</button>
    <button class="text" ?disabled=${!!ui.session.active} @click=${() => ui.switchMode('free')}>
      ${icon('ArrowLeft', 14)}返回自由实验</button>
  </div>`;
}

function inspect(ui, item) {
  ui.choose('pick');
  ui.select(item.node);
  if (item.port) { ui.port = item.port; ui.draw(); }
}

function action(ui, item) {
  if (ui.old || ui.session.active) return nothing;
  const button = (name, fn) => html`<button class="full guide-action" @click=${fn}>${name}${icon('ArrowRight', 14)}</button>`;
  const { run } = ui.guide;
  if ((item.id === 'test' || item.id === 'first' || item.id === 'observe') && run && !run.atEnd && !item.proof) {
    return button('查看本轮终点', () => ui.seek(run.result.endMs, true));
  }
  if (item.proof) return button('定位事件 #' + item.proof.seq, () => {
    ui.seek(item.proof.seq);
    ui.showDock('events');
  });
  if (item.cable) return button('开始接线', () => {
    if (ui.tool !== 'cable') ui.choose('cable');
    if (ui.mobile.matches) ui.setPanel('');
  });
  if (item.goal) return button('选择本课目标', () => {
    ui.choose('pick');
    ui.chooseGoal({ suggested: item.goal });
  });
  if (item.plan) return button(item.plan === 'clock' ? '编排故障' : '编排输入', () => ui.openPlan(item.plan));
  if (item.node) return button('查看 ' + item.node + (item.port ? ' · ' + item.port : ''), () => inspect(ui, item));
  if (item.link) return button('查看 ' + item.link, () => { ui.choose('pick'); ui.selectLink(item.link); });
  return nothing;
}

function requirementsTable(ui, item) {
  if (!item.details?.length) return nothing;
  return html`<details class="guide-values">
    <summary>${item.id === 'fault' ? '通断时间表' : '端口配置表'}</summary>
    ${item.details.map(row => html`<button class="text" ?disabled=${!row.node || ui.old}
      @click=${() => inspect(ui, row)}>${row.ok ? icon('Check', 14) : nothing}${row.text}</button>`)}
  </details>`;
}

export function practiceGuide(ui, devices) {
  const { list, active, result, paths } = ui.guide;
  return html`<section class="practice-guide" aria-label="本课进度">
    <h3>本课步骤</h3>
    <ol>${list.map((item, i) => {
      const current = active === item || !active && item.proof;
      return html`<li data-step=${item.id} aria-current=${current ? 'step' : nothing}
          class=${item.done ? 'done' : ''}>
        <div class="guide-title"><span>${item.done ? icon('Check', 15) : i + 1}</span>${item.title}
          ${item.count && current ? html`<small>${item.count.join(' / ')}</small>` : nothing}</div>
        ${current ? html`<div class="guide-task">
          <p role="status">${item.hint}</p>
          ${item.id === 'wire' ? html`<div class="guide-paths">${paths.map(p => html`<div>${p.join(' — ')}</div>`)}</div>` : nothing}
          ${requirementsTable(ui, item)}
          ${action(ui, item)}
        </div>` : nothing}
      </li>`;
    })}</ol>
    ${result ? html`<small>本轮结果来自你搭建的网络。</small>` : nothing}
  </section>${active?.batch ? devices : nothing}`;
}

// A non-interactive reference. The canvas underneath contains zero devices.
export function practiceWelcome(ui) {
  const { course, paths, counts } = ui.guide;
  const points = new Map(), segments = [];
  const main = paths[0], columns = main.map((_, i) => i);
  // Reserve one full device column per intermediate hop on the longest bypass.
  for (const path of paths.slice(1)) {
    const a = main.indexOf(path[0]), b = main.indexOf(path.at(-1));
    if (a === -1 || b <= a) continue;
    const extra = Math.max(0, path.length - 1 - (columns[b] - columns[a]));
    for (let i = b; i < columns.length; i++) columns[i] += extra;
  }
  const width = Math.max(310, columns.at(-1) * 99 + 90);
  const middle = paths.length === 3 ? 134 : 48;
  main.forEach((name, i) => points.set(name, [45 + (width - 90) * columns[i] / columns.at(-1), middle]));
  for (const [j, path] of paths.entries()) {
    const first = points.get(path[0]), last = points.get(path.at(-1));
    const y = paths.length === 3 && j === 1 ? 32 : middle + 98;
    for (const [i, id] of path.entries()) {
      if (!points.has(id)) points.set(id, [first ? first[0] + (last[0] - first[0]) * i / (path.length - 1) : last[0], y]);
      if (!i) continue;
      const [x1, y1] = points.get(path[i-1]), [x2, y2] = points.get(id);
      const bend = j && path.length === 2 && first ? ' V' + y + ' H' + x2 : '';
      segments.push(svg`<path d=${'M' + x1 + ' ' + y1 + bend + ' L' + x2 + ' ' + y2} stroke="#888" fill="none" stroke-width="1.5"/>`);
    }
  }
  const height = paths.length === 1 ? 107 : middle + 155;
  return html`<section class="welcome practice-welcome">
    <h2>搭建${course.name}实验</h2>
    <p>${counts}</p>
    <svg viewBox=${'0 0 ' + width + ' ' + height} aria-label="目标接线示意" style=${'width:' + width + 'px'}>
      ${segments}${[...points].map(([name, [x, y]]) => svg`<g transform="translate(${x} ${y})">
        ${deviceShape(name[0] === 'H' ? 'host' : name[0] === 'S' ? 'switch' : 'router')}
        <text y="42" text-anchor="middle" stroke="white" stroke-width="6" paint-order="stroke">${name}</text>
      </g>`)}
    </svg>
    <p>目标接线图 · 请自己放置设备并连线</p>
    ${width > 500 ? html`<div class="reference-paths">${paths.map(path => html`<div>${path.join(' — ')}</div>`)}</div>` : nothing}
    <div class="row"><button class="primary" @click=${() => ui.batch()}>${icon('Plus')}批量添加</button></div>
  </section>`;
}
