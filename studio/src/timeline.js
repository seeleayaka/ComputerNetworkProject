import { html, button, select, icon, live } from './ui.js';
import { keyed } from 'lit-html/directives/keyed.js';
import { labels, summary } from './report.js';

export const metricNames = { sent: '已发送', delivered: '已交付', lost: '已判失', pending: '待决', fragments: '生成片数' };
export function metrics(counts) {
  return html`<div class="metrics">${Object.entries(metricNames).map(([k, name]) =>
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

export function timeline(ui) {
  const run = ui.run;
  const seq = run?.state.seq ?? 0, time = run?.state.tMs ?? 0, end = run?.result.endMs ?? 0;
  const set = key => value => {
    ui.filter[key] = value;
    ui.logScroll = 0;
    ui.draw();
    const list = document.querySelector('#event-scroll');
    if (list) list.scrollTop = 0;
  };
  if (run) filter(ui, run);
  const traceOptions = [['', '全部通信'], ...traces];
  if (ui.filter.trace && !traceOptions.some(([id]) => id === ui.filter.trace)) {
    traceOptions.push([ui.filter.trace, ui.filter.trace]);
  }
  return html`<section class="timeline ${ui.logs && run ? 'expanded' : ''}">
    <div class="player">
      <div class="row playback">
        ${button('SkipBack', '回到初态', () => ui.seek(0), '', !run)}
        ${button('StepBack', '上一步 (←)', () => ui.seek(seq - 1), '', !run || seq === 0)}
        ${button(ui.playing ? 'Pause' : 'Play', ui.playing ? '暂停' : '播放', () => ui.play(), 'play primary', !run)}
        ${button('StepForward', '下一步 (→)', () => ui.seek(seq + 1), '', !run || seq === run.events.length)}
        ${button('SkipForward', '跳到终点', () => ui.seek(end, true), '', !run)}
      </div>
      ${select('播放速度', ui.speed, [0.1, 0.25, 0.5, 1, 2, 4].map(v => [v, v + '×']), v => { ui.speed = +v; ui.draw(); }, 'speed')}
      <div class="time"><b>${time}</b> / ${end} ms</div>
      <input type="range" aria-label="回放时间" min="0" max=${end || 1} .value=${live(String(time))}
        ?disabled=${!run} @input=${e => ui.seek(e.target.valueAsNumber, true)}
        style="--progress: ${end ? time * 100 / end : 0}%">
      <label class="seq">#<input aria-label="事件序号" type="number" min="0" max=${run?.events.length ?? 0}
        .value=${live(String(seq))} ?disabled=${!run}
        @change=${e => ui.seek(e.target.valueAsNumber || 0)}> / ${run?.events.length ?? 0}</label>
      <button class="log-button" title="查看逐包记录和在途帧" aria-label="逐包记录" ?disabled=${!run}
        @click=${() => ui.packets()}>${icon('Package')}<span>逐包</span></button>
      <button class="log-button ${ui.logs && run ? 'active' : ''}" ?disabled=${!run} @click=${() => {
        ui.logs = !ui.logs; ui.draw(); follow(ui);
      }}>${icon('List')}<span>事件</span>${icon(ui.logs && run ? 'ChevronDown' : 'ChevronUp', 13)}</button>
    </div>
    ${run && ui.logs ? html`<div class="log-tools">
      <strong>事件记录 <small>${matches.length}</small></strong>
      ${select('筛选设备', ui.filter.node, [['', '全部设备'], ...run.project.nodes.map(n => [n.id, n.id])], set('node'))}
      ${select('筛选通信', ui.filter.trace, traceOptions, set('trace'))}
      ${select('筛选事件类型', ui.filter.kind, [['', '全部类型'], ...kinds], set('kind'))}
      ${button('RotateCcw', '清除筛选', () => ui.clearFilter())}
      ${button('ArrowRight', '下一条匹配', () => {
        const e = matches.find(item => item.seq > seq) || matches[0];
        if (e) ui.seek(e.seq);
      }, '', !matches.length)}
      ${metrics(run.state.counts)}
    </div>${keyed(run, eventRows(ui, run))}` : html`<div class="summary-bar">
      <span>${icon('Activity')}${run ? run.current ? '#' + run.current.seq + ' · ' + labels[run.current.kind] : '初始状态' :
        '尚无回放记录'}</span>${metrics(run?.state.counts)}
    </div>`}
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
    ${metrics(replay.state.counts)}
  </div>`;
}
