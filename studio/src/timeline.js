import { openSteps } from './steps.js';
import { hasPlan } from './lab-model.js';
import { finishControls, reportMenu } from './record-actions.js';
import { ref } from 'lit-html/directives/ref.js';
import { preview, clearPreview, topologySelect } from './topology-select.js';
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
  if (!el || !ui.run || ui.foldedTimelines.has(ui.run)) return;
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
      ${topologySelect('筛选设备', ui.filter.node, [['', '全部设备'], ...run.project.nodes.map(n => [n.id, n.id])], set('node'))}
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
  const marks = chapters(run);
  if (!marks.length) return nothing;
  const current = marks.findLast(m => m.seq <= run.state.seq);
  return html`<button class="phase-toggle" aria-label="跳转阶段" title="跳转阶段" popovertarget="stage-list">
      ${icon('List', 16)}<span>阶段</span></button>
    <div popover="auto" id="stage-list" @beforetoggle=${e => {
      if (e.newState !== 'open') return;
      const box = e.target.previousElementSibling.getBoundingClientRect();
      e.target.style.right = Math.max(6, innerWidth - box.right) + 'px';
      e.target.style.bottom = innerHeight - box.top + 4 + 'px';
    }}>
      ${marks.map(mark => {
        const name = mark.kind === 'link' ? (ui.lesson && mark.link === primaryLink ? '主路' : mark.link) : '';
        const label = name + mark.label;
        return html`<button aria-label=${label} aria-current=${current === mark} @click=${e => {
          e.currentTarget.closest('[popover]').hidePopover();
          if (mark.kind === 'split' && ui.view === 'topology') {
            ui.dock = 'packet';
            const split = run.events[mark.seq - 1];
            const time = splitMoment(run, split);
            if (ui.playbackMode !== 'event' && time !== split.tMs) return ui.seek(time, true);
          }
          ui.seek(mark.seq);
        }}>${label}<span>${seconds(mark.time)}</span></button>`;
      })}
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
  const byEvent = ui.playbackMode === 'event';
  const position = byEvent ? seq : time;
  const limit = byEvent ? run.events.length : end;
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
      ${ruler(ui, run, byEvent, limit)}
      <div class="track" style="--progress: ${limit ? position * 100 / limit : 0}%">
        <input type="range" aria-label=${byEvent ? '回放事件' : '回放时间'}
          aria-valuetext=${byEvent ? '#' + seq + ' / ' + limit : seconds(time)} min="0" max=${limit || 1}
          .value=${live(String(position))} @input=${e => ui.seek(e.target.valueAsNumber, !byEvent)}>
      </div>
    </div>
    <div class="play-settings">
    <button class="text open-scene" title="分步动画" aria-label="分步动画" @click=${() => openSteps(ui, true)}>${icon('StepForward', 15)}<span>分步动画</span></button>
    ${milestones(ui, run)}
    ${select('播放模式', ui.playbackMode, [['time', '仿真时间'], ['event', '事件步进']], mode => {
      ui.pause();
      clearPreview();
      ui.playbackMode = mode;
      ui.draw();
    }, 'mode')}
    ${select('播放速度', byEvent ? ui.eventSpeed : ui.speed, [0.1, 0.25, 0.5, 1, 2, 4].map(v => [v, v + '×']), v => { if (byEvent) ui.eventSpeed = +v; else ui.speed = +v; ui.draw(); }, 'speed')}</div>
  </div>`;
}

function dockTabs(ui, run) {
  const toggle = ui.logs ? '收起详情' : '展开详情';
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
    <button type="button" class="icon-button dock-toggle" aria-expanded=${ui.logs}
      aria-label=${toggle} title=${toggle + '，保留时间轴'} @click=${() => ui.toggleDock()}>
      ${icon('PanelBottom', 17)}
    </button>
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
  const full = ui.view !== 'layers';
  const folded = ui.foldedTimelines.has(run);
  const label = folded ? '展开底栏' : '收起底栏';
  const toggle = () => {
    if (folded) ui.foldedTimelines.delete(run);
    else ui.foldedTimelines.add(run);
    clearPreview();
    ui.draw();
    if (folded) follow(ui);
  };
  return html`<div class="replay-area">
    <button class="replay-fold" type="button" aria-label=${label} title=${label}
      aria-controls="replay-drawer" aria-expanded=${!folded} @click=${toggle}>
      ${icon(folded ? 'ChevronUp' : 'ChevronDown', 18)}
    </button>
    <section id="replay-drawer" class="timeline ${full && ui.logs ? 'expanded' : ''}" ?hidden=${folded}>
      ${finishControls(ui, run)}${player(ui, run, run.state.seq, run.state.tMs, run.result.endMs)}
      ${full ? dockTabs(ui, run) : nothing}
      ${full && ui.logs ? html`<div class="dock-body">
        ${ui.dock === 'events' ? eventLog(ui, run, run.state.seq) : html`<div class="readout">
          ${ui.dock === 'decision' ? decisionReadout(ui) : ui.dock === 'device' ? deviceReadout(ui) : packetReadout(ui)}
        </div>`}
      </div>` : nothing}
    </section>
  </div>`;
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


// Size the scale from the available track, including sidebar and inspector changes.
const scales = new WeakMap();
function ruler(ui, run, byEvent, limit) {
  if (!scales.has(run)) scales.set(run, new Map());
  const cache = scales.get(run);
  if (cache.has(byEvent)) return cache.get(byEvent);
  // DELIVER is end-to-end. RX may only mean one hop or a single fragment.
  const packets = new Map(run.result.metrics.packets.map(p => [p.traceId, p]));
  const delivered = new Set();
  const markers = run.events.filter(e => {
    if (e.kind !== 'DELIVER') return ['DROP', 'WIRE_DROP', 'LOST', 'BLOCKED', 'PROTOCOL_OFF'].includes(e.kind) ||
      (e.kind === 'LINK' && !e.data.up);
    const packet = packets.get(e.traceId);
    if (!packet || delivered.has(packet.flowId)) return false;
    delivered.add(packet.flowId);
    return true;
  });
  let width = document.querySelector('.scrubber .track')?.clientWidth || 0;
  const observer = new ResizeObserver(([entry]) => {
    const w = Math.round(entry.contentRect.width);
    if (!w || w === width || !entry.target.isConnected) return;
    width = w;
    update();
    ui.draw();
  });
  const observe = el => {
    observer.disconnect();
    if (el) observer.observe(el);
  };
  function update() {
    const groups = [];
    for (const item of width ? markers : []) {
      const at = (byEvent ? item.seq : item.tMs) / (limit || 1);
      const group = groups.at(-1);
      if (group && (at - group.at) * width < 38) group.items.push(item);
      else groups.push({ at, items: [item] });
    }
    const format = v => byEvent ? '#' + v : v / 1000 + 's';
    const raw = Math.max(1, limit * 76 / (width || 1));
    const power = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 5, 10].find(n => n * power >= raw) * power;
    const ticks = [];
    for (let v = step; v < limit && (limit - v) * width / limit > 72; v += step) {
      ticks.push(html`<span style="left:${100 * v / limit}%">${format(v)}</span>`);
    }
    cache.set(byEvent, html`<div class="incidents" ${ref(observe)}>
        ${keyed(groups, groups.map(group => incident(ui, run, group, packets)))}
      </div>
      <div class="scale">
        <button aria-label="开始" @click=${() => ui.seek(0)}>${format(0)}</button>
        ${ticks}
        <button aria-label="跳到终点" @click=${() => ui.seek(run.result.endMs, true)}>${format(limit)}</button>
      </div>`);
  }
  update();
  return cache.get(byEvent);
}

function incident(ui, run, { at, items }, packets) {
  const successes = items.filter(item => item.kind === 'DELIVER').length;
  const mixed = successes && successes < items.length;
  const category = mixed ? 'mixed' : successes ? 'delivery' : 'fault';
  const countLabel = mixed ? items.length + ' 条事件' : successes ? successes + ' 条首次送达' : items.length + ' 条异常';
  const rows = items.map(item => {
    const data = item.data;
    if (item.kind === 'DELIVER') {
      const packet = packets.get(item.traceId);
      return { item, nodes: [item.nodeId],
        label: item.nodeId + ' 首次收到 · ' + packet.flowId + ' 原报 #' + packet.ordinal };
    }
    const link = run.project.links.find(l => l.id === data.linkId ||
      (item.kind === 'WIRE_DROP' && [l.a, l.b].some(p => p.nodeId === item.nodeId && p.portId === item.portId)));
    const nodes = link ? [link.a.nodeId, link.b.nodeId] : [item.nodeId].filter(Boolean);
    const where = link ? nodes.join(' — ') : item.nodeId || item.traceId;
    const what = item.kind === 'LINK' ? '链路断开' : labels[item.kind];
    return { item, nodes, link, label: what + '  ' + where };
  });
  function show(el, row) {
    const menu = el.closest('.incident').querySelector('.fault-list');
    menu.hidden = false;
    const rect = menu.parentElement.getBoundingClientRect();
    menu.style.left = Math.max(6 - rect.left, Math.min(rect.width / 2 - menu.offsetWidth / 2,
      innerWidth - rect.left - menu.offsetWidth - 6)) + 'px';
    preview(menu, row.nodes, row.link?.id);
  }
  function close(el) {
    el.querySelector('.fault-list').hidden = true;
    clearPreview();
  }
  function jump(el, row) {
    close(el.closest('.incident'));
    ui.seek(row.item.seq);
  }
  return html`<div class="incident" style="left:${at * 100}%"
    @pointerleave=${e => close(e.currentTarget)}
    @focusout=${e => { if (!e.currentTarget.contains(e.relatedTarget)) close(e.currentTarget); }}
    @keydown=${e => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        e.currentTarget.firstElementChild.focus();
        close(e.currentTarget);
      }
    }}>
    <button class="fault-pin ${category}" aria-label=${rows.length > 1 ? countLabel : rows[0].label}
      @pointerenter=${e => show(e.currentTarget, rows[0])} @focus=${e => show(e.currentTarget, rows[0])}
      @click=${e => {
        if (rows.length === 1) return jump(e.currentTarget, rows[0]);
        show(e.currentTarget, rows[0]);
        e.currentTarget.nextElementSibling.querySelector('button').focus({preventScroll:true});
      }}>${rows.length > 1 ? rows.length : successes ? '首达' : nothing}</button>
    <div class="fault-list" hidden>
      ${rows.map(row => html`<button class=${row.item.kind === 'DELIVER' ? 'delivery-row' : 'fault-row'} @pointerenter=${e => show(e.currentTarget, row)}
        @focus=${e => show(e.currentTarget, row)} @click=${e => jump(e.currentTarget, row)}>
        <time>${seconds(row.item.tMs)}</time><span>${row.label}</span><small>#${row.item.seq}</small>
      </button>`)}
    </div>
  </div>`;
}
