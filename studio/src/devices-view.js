import { html, nothing, icon, live, select, button } from './ui.js';
import { stateTables } from './inspect.js';
import { labels, summary } from './report.js';
import { types } from './project.js';

// This is a view of the very same replay. Backward seeks must drop every
// event after the cursor, including later observations in the same millisecond.
export function latestEvents(run, ids) {
  const wanted = new Set(ids), recent = new Map();
  for (let i = run.state.seq - 1; i >= 0 && wanted.size; i--) {
    const event = run.events[i];
    if (wanted.delete(event.nodeId)) recent.set(event.nodeId, event);
  }
  return recent;
}

function device(ui, node, latest, i) {
  const { state, project } = ui.live, meter = ui.meter;
  const tables = stateTables(state.nodes[node.id], node.type, project);
  const view = () => {
    ui.pause();
    Object.assign(meter, { multi: false, nodeId: node.id, trace: '', kind: '', selected: null, entry: 0 });
    ui.draw();
  };
  return html`<section class="device-reading" data-instrument=${node.id}>
    <div class="section-title">
      <h3>${node.id} <small>${types[node.type]}</small></h3>
      <button class="text" @click=${view}>查看详情${icon('ArrowUpRight', 14)}</button>
      ${button('X', '移除仪表 ' + node.id, () => { meter.devices.splice(i, 1); ui.draw(); })}
    </div>
    ${latest ? html`<button class="row-link observation" data-current=${latest.seq}
      @click=${() => ui.seek(latest.seq)}>
      <span>#${latest.seq} · ${latest.tMs} ms · ${labels[latest.kind] ?? latest.kind}
        <small>${latest.portId || ''} ${summary(latest)}</small></span>${icon('Clock3', 15)}
    </button>` : html`<p>当前游标前暂无设备事件</p>`}
    ${tables}
  </section>`;
}

export function devicesView(ui) {
  const run = ui.live, meter = ui.meter;
  const nodes = run.project.nodes, byId = new Map(nodes.map(n => [n.id, n]));
  meter.devices ??= [...new Set([meter.nodeId, ...ui.selected, ...nodes.map(n => n.id)])]
    .filter(id => byId.has(id)).slice(0, 2);
  const ids = meter.devices;
  const available = nodes.filter(n => !ids.includes(n.id));
  const recent = latestEvents(run, ids);
  return html`<section class="device-readings" aria-label="多设备仪表">
    <div class="row wrap">
      ${select('添加设备仪表', '', [['', '添加设备…'], ...available.map(n => [n.id, n.id + ' · ' + types[n.type]])],
        id => { if (id) { ids.push(id); ui.draw(); } }, '', !available.length)}
      <label class="seq">游标 <input type="number" min="0" max=${run.events.length} aria-label="事件序号"
        .value=${live(String(run.state.seq))} @change=${e => {
          const n = e.target.valueAsNumber;
          e.target.value = run.state.seq;
          if (Number.isInteger(n)) ui.seek(Math.min(run.events.length, Math.max(0, n)));
        }}></label>
      <small>${run.state.tMs} ms · 各设备最近事件和当前表项</small>
    </div>
    <div class="scroll device-grid">
      ${ids.map((id, i) => device(ui, byId.get(id), recent.get(id), i))}
      ${ids.length ? nothing : html`<p>选择一台设备查看当前状态。</p>`}
    </div>
  </section>`;
}
