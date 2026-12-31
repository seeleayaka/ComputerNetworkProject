import { hasPlan } from './workspace-model.js';
import { finishControls, reportMenu } from './record-actions.js';
import { html, button, select, icon, live, nothing } from './ui.js';
import { openInputs } from './lab-view.js';
import { primaryLink } from './lessons.js';
import { chapters, splitMoment } from './trace.js';
import { packetReadout, deviceReadout, seconds } from './readout.js';
import { keyed } from 'lit-html/directives/keyed.js';
import { labels, summary } from './report.js';
import { taskCounts, taskMetrics, nativeRun } from './task.js';
import { decisionReadout } from './instruments.js';

export const metricNames = { sent: '已发送', delivered: '已交付', lost: '已判失', pending: '待决', fragments: '生成片数' };
export function metrics(counts, fields = metricNames) {
  return html`<div class="metrics">${Object.entries(fields).map(([k, name]) =>
    html`<div class=${k}><span>${name}</span><b data-metric=${k}>${counts?.[k] ?? '—'}</b></div>`)}</div>`;
}

const height = 31;
let listRun, query, matches = [], traces = [], kinds = [];
function filter(ui, run) {
  const { node, trace, kind } = ui.filter;
  const signature = JSON.stringify([node, trace, kind]);
  if (listRun !== run) {
    query = null;
    listRun = run;
    const business = run.events.filter(e => e.kind === 'SEND');
    traces = business.map(e => [e.traceId, e.data.flowId + ' · #' + e.data.ordinal]);
    kinds = [...new Set(run.events.map(e => e.kind))].map(key => [key, key + ' · ' + labels[key]]);
  }
  if (query !== signature) {
    query = signature;
    matches = run.events.filter(e => (!node || e.nodeId === node) &&
      (!trace || e.traceId === trace) && (!kind || e.kind === kind));
    ui.logScroll = 0;
  }
}

export function follow(ui) {
  const el = document.querySelector('#event-scroll');
  if (!el || !ui.run) return;
  const seq = ui.run.state.seq;
  let lo = 0, hi = matches.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (matches[mid].seq < seq) lo = mid + 1;
    else hi = mid;
  }
  const top = Math.max(0, (lo + 1) * height - el.clientHeight * 0.6);
  if (lo * height < el.scrollTop || (lo + 1) * height > el.scrollTop + el.clientHeight || !seq) {
    el.scrollTop = seq ? top : 0;
  }
  if (ui.logScroll !== el.scrollTop) {
    ui.logScroll = el.scrollTop;
    ui.draw();
  }
}

function eventRows(ui, run) {
  const start = Math.max(0, Math.floor(ui.logScroll / height) - 4);
  const end = start + 30;
  return html`<div class="event-list" id="event-scroll" @scroll=${e => {
    const position = e.currentTarget.scrollTop;
    if (Math.floor(ui.logScroll / height) !== Math.floor(position / height)) {
      ui.logScroll = position;
      ui.draw();
    }
  }}>
    ${matches.length ? html`<div style="height:${matches.length * height}px">
      <div style="transform:translateY(${start * height}px)">
      ${matches.slice(start, end).map(e => {
        const seen = e.seq <= run.state.seq;
        return html`<button class="event-row ${e.seq === run.state.seq ? 'active' : ''} ${seen ? '' : 'future'}"
          data-seq=${e.seq} @click=${() => ui.seek(e.seq)}>
          <span>#${e.seq}</span><span>${e.tMs} ms</span><span>${e.nodeId || e.data.linkId || '—'} ${e.portId}</span>
          <b class="kind ${e.kind}">${e.kind}</b><span>${e.traceId}</span>
          <span>${seen ? summary(e) : '定位到此事件'}</span>
        </button>`;
      })}</div></div>` : html`<div class="empty-log">当前筛选没有事件</div>`}
    </div>`;
}

function eventLog(ui, run, seq) {
  const set = key => value => {
    ui.filter[key] = value;
    ui.logScroll = 0;
    ui.draw();
    const list = document.querySelector('#event-scroll');
    if (list) list.scrollTop = 0;
  };
  filter(ui, run);
  const traceOptions = [['', '全部通信'], ...traces];
  if (ui.filter.trace && !traceOptions.some(([id]) => id === ui.filter.trace)) {
    traceOptions.push([ui.filter.trace, ui.filter.trace]);
  }
  return html`<div class="log-tools">
      <strong>共 ${matches.length} 条</strong>
      ${select('筛选设备', ui.filter.node, [['', '全部设备'], ...run.project.nodes.map(n => [n.id, n.id])], set('node'))}
      ${select('筛选通信', ui.filter.trace, traceOptions, set('trace'))}
      ${select('筛选事件类型', ui.filter.kind, [['', '全部类型'], ...kinds], set('kind'))}
      ${button('RotateCcw', '清除筛选', () => ui.clearFilter())}
      ${button('ArrowRight', '下一条匹配', () => {
        const e = matches.find(item => item.seq > seq) || matches[0];
        if (e) ui.seek(e.seq);
      }, '', !matches.length)}

    </div>${keyed(run, eventRows(ui, run))}`;
}

function milestones(ui, run) {
  const end = run.result.endMs;
  const marks = chapters(run).map(item => {
    if (item.kind !== 'link') return item;
    const name = ui.lesson && item.link === primaryLink ? '主路' : item.link;
    return { ...item, label: name + item.label };
  });
  const current = marks.findLast(item => item.seq <= run.state.seq);
  const visible = marks.length <= 4 ? marks : marks.filter(item => item.kind === 'split' || item === current);
  const aligned = visible.every((item, i) => item.time >= (visible[i - 1]?.time ?? 0) + end * .08 &&
    item.time <= end * .92 && item.label.length <= 9);
  return html`<div class="chapters ${aligned ? 'aligned' : ''}">
    <button class="text ${!current && !run.atEnd ? 'current' : ''}" @click=${() => ui.seek(0)}>开始</button>
    ${visible.map(mark => html`<button class="text bookmark ${current === mark && !run.atEnd ? 'current' : ''}"
      title="${mark.label} · ${seconds(mark.time)} · #${mark.seq}" style="--at:${100 * mark.time / (end || 1)}%"
      @click=${() => {
        if (mark.kind === 'split' && ui.view === 'topology') {
          ui.dock = 'packet';
          const split = run.events[mark.seq - 1];
          const time = splitMoment(run, split);
          if (time !== split.tMs) return ui.seek(time, true);
        }
        ui.seek(mark.seq);
      }}>${mark.label}</button>`)}
    <button class="text ${run.atEnd ? 'current' : ''}" aria-label="跳到终点" title="跳到终点" @click=${() => ui.seek(end, true)}>结束</button>
  </div>`;
}

function finishJump(e, original) {
  if (e.isComposing || !['Enter', 'Escape'].includes(e.key)) return;
  e.preventDefault();
  if (e.key === 'Escape') e.target.value = original;
  e.target.blur();
}

function player(ui, run, seq, time, end) {
  const displayed = (time / 1000).toFixed(3);
  return html`<div class="player">
    <div class="row playback">
      ${button('RotateCcw', '回到初态', () => ui.seek(0))}
      ${button('StepBack', '上一步 (←)', () => ui.seek(seq - 1), '', !seq)}
      ${button(ui.playing ? 'Pause' : 'Play', ui.playing ? '暂停' : '播放', () => ui.play(), 'play primary')}
      ${button('StepForward', '下一步 (→)', () => ui.seek(seq + 1), '', seq === run.events.length)}
    </div>
    <div class="time" title="${time} / ${end} ms">
      <label><input aria-label="跳转到秒" type="text" inputmode="decimal" autocomplete="off"
        title="输入秒数，按回车跳转" .value=${displayed}
        @focus=${e => e.target.select()}
        @keydown=${e => finishJump(e, displayed)}
        @change=${e => {
          const value = e.target.value.trim();
          e.target.value = displayed;
          if (value !== displayed && /^(?:\d+\.?\d*|\.\d+)$/.test(value)) ui.seek(Number(value) * 1000, true);
        }}> s</label><span>/ ${seconds(end)}</span>
    </div>
    <div class="scrubber">
      <div class="track" style="--progress: ${end ? time * 100 / end : 0}%">
        <input type="range" aria-label="回放时间" aria-valuetext=${seconds(time)} min="0" max=${end || 1}
          .value=${live(String(time))} @input=${e => ui.seek(e.target.valueAsNumber, true)}>
      </div>
      ${milestones(ui, run)}
    </div>
    ${select('播放速度', ui.speed, [0.1, 0.25, 0.5, 1, 2, 4].map(v => [v, v + '×']), v => { ui.speed = +v; ui.draw(); }, 'speed')}
  </div>`;
}

function dockTabs(ui, run) {
  const tabs = [['packet', nativeRun(run.project) ? '任务记录' : '数据报'], ['device', '设备详情'], ['events', '事件记录']];
  const showDecisions = run.project.protocols || run.result.deviceRoles || run.result.captureBuiltins;
  if (showDecisions) tabs.splice(1, 0, ['decision', '协议决策']);
  return html`<div class="dock-bar ${showDecisions ? 'has-decisions' : ''}">
    <nav class="tabs" aria-label="回放详情">
      ${tabs.map(([key, title]) =>
        html`<button aria-pressed=${ui.logs && ui.dock === key} @click=${() => ui.showDock(key)}>${title}</button>`)}
    </nav>
    <div class="row document-actions">
      ${ui.view === 'topology' ? html`<button class="text" title="协议详情" aria-label="协议详情"
        @click=${() => ui.setView('protocol')}>${icon('Layers3', 15)}<span>协议详情</span></button>` : nothing}
      ${!run.unverified && !ui.old && !run.atEnd ? button('Save', '保存实验记录', () => ui.exportRun()) : nothing}
      ${!run.unverified ? reportMenu(ui, [{ name: ui.runName, run }]) : nothing}
      ${button('Package', nativeRun(run.project) ? '查看任务统计' : '逐包记录', () => ui.packets())}
    </div>
    <label class="seq" title="输入事件序号，按回车跳转">#<input aria-label="事件序号" type="number" min="0" max=${run.events.length}
      @focus=${e => e.target.select()} @keydown=${e => finishJump(e, run.state.seq)}
      .value=${String(run.state.seq)} @change=${e => {
        const seq = e.target.valueAsNumber;
        e.target.value = run.state.seq;
        if (Number.isInteger(seq) && seq !== run.state.seq) ui.seek(seq);
      }}>
      <span>/ ${run.events.length}</span></label>
    ${run.state.blocked?.length ? html`<button class="text bad" @click=${() => ui.seek(run.state.blocked.at(-1).seq)}>输入受阻 ${run.state.blocked.length}</button>` : nothing}
    ${nativeRun(run.project) ? metrics(taskCounts(run), taskMetrics(run.project)) : metrics(run.state.counts)}
  </div>`;
}

export function timeline(ui) {
  const run = ui.live;
  if (!run) return html`<footer class="draft-bar">
    <span>设备 ${ui.data.nodes.length} / ${ui.session.budget.maxNodes}</span>
    <span>链路 ${ui.data.links.length} / ${ui.session.budget.maxLinks}</span>
    <button class="text" @click=${() => openInputs(ui)}>
      ${icon('Layers3', 14)}${ui.data.nodes.length && !hasPlan(ui.data) && ui.left !== 'roles' ? '选择实验目标' :
        '实验输入 ' + (ui.data.flows.length + (ui.data.lab?.inputs.length ?? 0))}</button>
    <button class="text" @click=${() => { ui.openPlan('clock'); }}>
      ${icon('Clock3', 14)}定时动作 ${ui.data.actions.length + (ui.data.runtime?.controls?.length || 0)}</button>
    ${ui.editing && ui.run && !ui.stale ? html`<button class="text right"
      @click=${() => { ui.editing = false; ui.draw(); }}>回看本轮</button>` : nothing}
  </footer>`;
  if (ui.view === 'layers') return html`<section class="timeline">
    ${finishControls(ui, run)}${player(ui, run, run.state.seq, run.state.tMs, run.result.endMs)}</section>`;
  return html`<section class="timeline ${ui.logs ? 'expanded' : ''}">
    ${finishControls(ui, run)}${player(ui, run, run.state.seq, run.state.tMs, run.result.endMs)}
    ${dockTabs(ui, run)}
    ${ui.logs ? html`<div class="dock-body">
      ${ui.dock === 'events' ? eventLog(ui, run, run.state.seq) : html`<div class="readout">
        ${ui.dock === 'decision' ? decisionReadout(ui) : ui.dock === 'device' ? deviceReadout(ui) : packetReadout(ui)}
      </div>`}
    </div>` : nothing}
  </section>`;
}

export function compareTimeline(replay, update) {
  const current = replay.current;
  return html`<div class="compare-timeline">
    <div class="row">
      ${button('StepBack', '对照上一步', () => { replay.seek(replay.state.seq - 1); update(); })}
      <input type="range" aria-label="独立时间轴" min="0" max=${replay.result.endMs || 1}
        .value=${live(String(replay.state.tMs))} @input=${e => { replay.seekTime(+e.target.value); update(); }}>
      ${button('StepForward', '对照下一步', () => { replay.seek(replay.state.seq + 1); update(); })}
      <b>${replay.state.tMs} ms</b>
    </div>
    <p>${current ? `#${current.seq} · ${current.nodeId ?? ''} ${labels[current.kind]} · ${summary(current)}` : '初始状态'}</p>
    ${nativeRun(replay.project) ? metrics(taskCounts(replay), taskMetrics(replay.project)) : metrics(replay.state.counts)}
  </div>`;
}
