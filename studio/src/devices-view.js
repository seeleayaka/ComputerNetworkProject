import { html, nothing, icon, live, select, button, toast, showDialog } from './ui.js';
import { currentTables, stateTables } from './device-tables.js';
import { decodeLayout, encodeLayout, layoutKey, routePrefixes, slotsPerPage } from './device-layout.js';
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

async function layoutMenu(ui) {
  ui.pause();
  const { meter, live } = ui, { project, state } = live;
  const key = layoutKey(project, ui.practice);
  try {
    const text = localStorage.getItem(key);
    const previous = decodeLayout(text, project.nodes);
    const action = await showDialog('仪表布局', html`
      <p>此浏览器为当前拓扑保留一份设备顺序和表格选择。恢复布局不改变本轮数据和时间。</p>
      <p>当前　${meter.devices.join('、') || '未选择设备'}</p>
      <p>已存　${previous?.devices.join('、') ?? (text ? '无法读取' : '暂无布局')}</p>`,
      done => html`${text ? html`<button class="text" @click=${() => done('delete')}>删除布局</button>` : nothing}
        ${previous ? html`<button @click=${() => done('load')}>恢复布局</button>` : nothing}
        <button class="primary" ?disabled=${!meter.devices.length}
          @click=${() => done('save')}>${text ? '覆盖布局' : '保存布局'}</button>`);
    if (!action || ui.live !== live || ui.meter !== meter) return;
    if (action === 'save') {
      localStorage.setItem(key, encodeLayout(meter));
      toast('已在本机保存布局');
    } else if (action === 'delete') {
      localStorage.removeItem(key);
      toast('已删除本机布局');
    } else {
      let reset = false;
      for (const [id, table] of previous.tables) {
        const node = project.nodes.find(n => n.id === id);
        if (table && !currentTables(state.nodes[id], node.type, project).some(([k]) => k === table)) {
          previous.tables.delete(id);
          reset = true;
        }
      }
      Object.assign(meter, previous);
      ui.draw();
      if (reset) toast('部分表格在本轮不可用，已改为显示该设备的当前状态');
    }
  } catch {
    toast('无法读写本机布局，请检查浏览器存储权限。当前仪表仍可使用。', true);
  }
}

function device(ui, node, latest) {
  const { state, project } = ui.live, meter = ui.meter;
  const id = node.id, data = state.nodes[id], only = meter.tables.get(id) || '';
  const options = currentTables(data, node.type, project).map(([key, name]) => [key, name]);
  const missing = only && !options.some(([k]) => k === only);
  if (missing) options.push([only, '暂无记录']);
  const view = () => {
    ui.pause();
    Object.assign(meter, { multi: false, nodeId: id, trace: '', kind: '', selected: null, entry: 0 });
    ui.draw();
  };
  const remove = () => {
    meter.devices.splice(meter.devices.indexOf(id), 1);
    meter.tables.delete(id);
    meter.focusId = '';
    ui.draw();
  };
  const focused = meter.focusId === id;
  return html`<section class="device-reading" data-instrument=${id}>
    <div class="section-title">
      <h3>${id} <small>${types[node.type]}</small></h3>
      ${options.length > 1 || missing ? select(id + ' 显示表格', only, [['', '全部表格'], ...options],
        k => { meter.tables.set(id, k); ui.draw(); }) : nothing}
      <button class="text" @click=${view}>查看详情${icon('ArrowUpRight', 14)}</button>
      ${meter.devices.length > 1 ? button(focused ? 'LayoutGrid' : 'Maximize', focused ? '还原布局' : '放大仪表 ' + id,
        () => { meter.focusId = focused ? '' : id; ui.draw(); }) : nothing}
      ${button('X', '移除仪表 ' + id, remove)}
    </div>
    ${latest ? html`<button class="row-link observation" data-current=${latest.seq}
      @click=${() => ui.seek(latest.seq)}>
      <span>#${latest.seq} · ${latest.tMs} ms · ${labels[latest.kind] ?? latest.kind}
        <small>${latest.portId || ''} ${summary(latest)}</small></span>${icon('Clock3', 15)}
    </button>` : html`<p>当前游标前暂无设备事件</p>`}
    ${stateTables(data, node.type, project, only, meter.prefix)}
  </section>`;
}

export function devicesView(ui) {
  const run = ui.live, meter = ui.meter;
  const nodes = run.project.nodes, byId = new Map(nodes.map(n => [n.id, n]));
  meter.devices ??= [...new Set([meter.nodeId, ...ui.selected, ...nodes.map(n => n.id)])]
    .filter(id => byId.has(id)).slice(0, 2);
  meter.tables ??= new Map();
  const ids = meter.devices, pages = Math.max(1, Math.ceil(ids.length / slotsPerPage));
  const available = nodes.filter(n => !ids.includes(n.id));
  const update = changes => { Object.assign(meter, changes); ui.draw(); };
  const add = id => {
    if (!id) return;
    const peers = ids.filter(k => byId.get(k).type === 'router');
    if (byId.get(id).type === 'router' && (meter.prefix || (peers.length && peers.every(k => meter.tables.get(k) === 'routes'))))
      meter.tables.set(id, 'routes');
    ids.push(id);
    update({ page: Math.floor((ids.length - 1) / slotsPerPage), focusId: '' });
  };
  const page = meter.page = Math.min(meter.page || 0, pages - 1);
  const shown = meter.focusId ? [meter.focusId] : ids.slice(page * slotsPerPage, (page + 1) * slotsPerPage);
  const recent = latestEvents(run, shown);
  const routers = ids.filter(id => {
    const node = byId.get(id);
    return node.type === 'router' && (!meter.tables.get(id) || meter.tables.get(id) === 'routes') &&
      currentTables(run.state.nodes[id], node.type, run.project).some(([k]) => k === 'routes');
  });
  const prefixes = routePrefixes(run.state.nodes, routers);
  if (meter.prefix && !prefixes.includes(meter.prefix)) prefixes.push(meter.prefix);
  return html`<section class="device-readings" aria-label="多设备仪表">
    <div class="row wrap">
      ${select('添加设备仪表', '', [['', '添加设备…'], ...available.map(n => [n.id, n.id + ' · ' + types[n.type]])],
        add, '', !available.length)}
      ${routers.length ? select('路由前缀', meter.prefix || '', [['', '全部前缀'], ...prefixes.map(p => [p, p])],
        prefix => update({ prefix })) : nothing}
      <label class="seq">游标 <input type="number" min="0" max=${run.events.length} aria-label="事件序号"
        .value=${live(String(run.state.seq))} @change=${e => {
          const n = e.target.valueAsNumber;
          e.target.value = run.state.seq;
          if (Number.isInteger(n)) ui.seek(Math.min(run.events.length, Math.max(0, n)));
        }}></label>
      <small>${run.state.tMs} ms</small>
      ${pages > 1 && !meter.focusId ? html`<div class="row">
        ${button('ArrowLeft', '上一页仪表', () => update({ page: page - 1 }), '', !page)}
        <span>${page + 1} / ${pages}</span>
        ${button('ArrowRight', '下一页仪表', () => update({ page: page + 1 }), '', page + 1 === pages)}
      </div>` : nothing}
      <button class="text right" @click=${() => layoutMenu(ui)}>${icon('LayoutGrid', 15)}仪表布局</button>
    </div>
    <div class="scroll device-grid">
      ${shown.map(id => device(ui, byId.get(id), recent.get(id)))}
      ${ids.length ? nothing : html`<p>选择一台设备查看当前状态。</p>`}
    </div>
  </section>`;
}
