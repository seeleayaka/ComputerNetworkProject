import { practiceWelcome } from './practice.js';
import { html, svg, icon, deviceShape, nothing, button, showDialog, toast } from './ui.js';
import { primaryLink } from './lessons.js';
import { packetView, sentHeader } from './trace.js';
import { direction } from './traffic.js';
import { types, byId, portAt, linkAt, connect, ends, endpoint } from './project.js';

const position = (ui, node) => ui.drag?.positions?.get(node.id) ?? node;
const clamp = v => Math.max(0.08, Math.min(3, v));
const round = p => ({ x: Math.round(p.x), y: Math.round(p.y) });

function bounds(nodes) {
  const xs = nodes.map(n => n.x), ys = nodes.map(n => n.y);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

export function miniGraph(p) {
  const { x, y, w, h } = bounds(p.nodes);
  return svg`<svg aria-hidden="true" viewBox=${[x - 65, y - 70, w + 130, h + 140].join(' ')}>
    ${p.links.map(l => {
      const [a, b] = ends(l).map(e => byId(p.nodes, e.nodeId));
      if (!a || !b) return nothing;
      return svg`<line x1=${a.x} y1=${a.y} x2=${b.x} y2=${b.y} stroke="#787878" stroke-width="7"/>`;
    })}
    ${p.nodes.map(n => svg`<g class=${n.type} transform="translate(${n.x} ${n.y}) scale(1.9)">${deviceShape(n.type)}</g>`)}
  </svg>`;
}

export function fit(ui) {
  const el = document.querySelector('#surface');
  if (!el) return;
  const { clientWidth: width, clientHeight: height } = el;
  const nodes = ui.data.nodes;
  if (!nodes.length) ui.camera = { x: 0, y: 0, k: 1 };
  else {
    const { x, y, w, h } = bounds(nodes);
    const pad = width < 650 ? 96 : width < 1000 ? 120 : 194;
    // Reserve room for host addresses and labels even when glyphs stop shrinking.
    const upperHost = nodes.some(node => node.y === y && node.type === 'host');
    const top = upperHost ? 74 : 58;
    // The replay handle sits inside the lower edge of the drawing area.
    const inset = ui.live ? Math.min(height * 0.2, 28) : 0;
    const bottom = 74 + inset;
    const usable = Math.max((height - inset) * 0.35, height - top - bottom);
    const k = Math.min(1.32, clamp(Math.min((width - pad) / Math.max(w, 1),
      (height - inset - 44) / (h + 126), usable / Math.max(1, h))));
    ui.camera = { x: width / 2 - (x + w / 2) * k, y: (height + top - bottom) / 2 - (y + h / 2) * k, k };
  }
  ui.draw();
}

function local(e) {
  const rect = document.querySelector('#surface').getBoundingClientRect();
  return { x: e.clientX - rect.left, y: e.clientY - rect.top };
}

function world(camera, point) {
  return { x: (point.x - camera.x) / camera.k, y: (point.y - camera.y) / camera.k };
}

function zoom(ui, factor, point) {
  const el = document.querySelector('#surface');
  point ||= { x: el.clientWidth / 2, y: el.clientHeight / 2 };
  const { x, y } = world(ui.camera, point);
  const k = clamp(ui.camera.k * factor);
  ui.cameraManual = true;
  ui.camera = { x: point.x - x * k, y: point.y - y * k, k };
  ui.draw();
}

async function wireNode(ui, id) {
  const p = ui.data;
  const node = byId(p.nodes, id);
  const start = ui.wire;
  if (start?.nodeId === id) return toast('请在另一台设备上选择端口', true);
  const ports = node.ports.filter(port => !linkAt(p, { nodeId: id, portId: port.id }) &&
    (!start || port.medium === portAt(p, start)?.medium));
  if (!ports.length) return toast(`${id} 没有兼容的空闲端口`, true);
  const choice = ports.length === 1 ? ports[0].id :
    await showDialog(`${id} · 选择${start ? '终点' : '起点'}端口`, done => html`
      <div class="port-options">${ports.map(port => html`<button @click=${() => done(port.id)}>
        ${icon('Cable')}${port.id} <small>${port.medium.toUpperCase()} · ${port.mtu} B</small></button>`)}</div>`);
  if (!choice || ui.data !== p) return;
  attach(ui, { nodeId: id, portId: choice });
}

export function attach(ui, end) {
  if (!ui.wire) {
    ui.wire = end;
    ui.tool = 'cable';
    ui.select(end.nodeId, false, false);
    ui.port = end.portId;
    ui.panel = '';
    ui.draw();
    return;
  }
  let id;
  ui.edit(p => { id = connect(p, ui.wire, end, ui.session.budget); }, () => {
    ui.wire = null;
    ui.pointer = null;
    ui.link = id;
    ui.selected = [];
    ui.port = '';
  });
}

function down(ui, e) {
  if (e.button > 1 || ui.drag) return;
  const id = e.target.closest('[data-node]')?.dataset.node;
  const linkId = e.target.closest('[data-link]')?.dataset.link;
  const p = local(e);
  const at = world(ui.camera, p);
  const pan = e.button === 1 || ui.tool === 'pan' || ui.space;
  if (!pan && ui.quick?.picking) {
    if (id) ui.select(id);
    return;
  }
  if (!pan && types[ui.tool] && !ui.old) {
    if (!id && !linkId) ui.add({ [ui.tool]: 1 }, round(at));
    return;
  }
  if (!pan && ui.tool === 'cable' && !ui.old) {
    if (id) wireNode(ui, id);
    return;
  }
  if (!pan && linkId) return ui.selectLink(linkId);
  const extend = e.ctrlKey || e.metaKey || e.shiftKey;
  if (!pan && id && extend) return ui.select(id, true);
  const move = !pan && id && !ui.old;
  if (!pan && id) {
    ui.pause();
    if (!ui.selected.includes(id)) ui.select(id, false, false);
  }
  e.currentTarget.setPointerCapture(e.pointerId);
  ui.drag = { id: e.pointerId, at: p, camera: ui.camera, moved: false, node: pan ? null : id,
    kind: move ? 'move' : 'pan', clear: !pan && !id };
}

function movePointer(ui, e) {
  const drag = ui.drag;
  if (!drag) {
    if (ui.wire) {
      ui.pointer = world(ui.camera, local(e));
      ui.draw();
    }
    return;
  }
  if (drag.id !== e.pointerId) return;
  const point = local(e);
  const dx = point.x - drag.at.x, dy = point.y - drag.at.y;
  if (!drag.moved && Math.hypot(dx, dy) < 4) return;
  drag.moved = true;
  if (drag.kind === 'move') {
    drag.positions = new Map();
    for (const id of ui.selected) {
      const n = byId(ui.data.nodes, id);
      if (n) drag.positions.set(id, round({ x: n.x + dx / ui.camera.k, y: n.y + dy / ui.camera.k }));
    }
  } else {
    if (ui.space) ui.didPan = true;
    ui.cameraManual = true;
    ui.camera = { x: drag.camera.x + dx, y: drag.camera.y + dy, k: drag.camera.k };
  }
  ui.draw();
}

function up(ui, e) {
  const drag = ui.drag;
  if (!drag || e.pointerId !== drag.id) return;
  ui.drag = null;
  if (e.type === 'pointercancel') return ui.draw();
  if (drag.positions) {
    ui.edit(p => {
      for (const n of p.nodes) if (drag.positions.has(n.id)) Object.assign(n, drag.positions.get(n.id));
    });
  } else if (!drag.moved && drag.clear) ui.clear();
  else if (!drag.moved && drag.node) ui.select(drag.node);
  else ui.draw();
}

const size = ui => Math.min(1.4, Math.max(1, 0.82 / ui.camera.k));
const annotation = ui => Math.min(2.15, Math.max(1, 0.93 / ui.camera.k));

function edge(ui, link, trace, occupied) {
  const [a, b] = ends(link).map(e => byId(ui.data.nodes, e.nodeId));
  if (!a || !b) return nothing;
  const start = position(ui, a), end = position(ui, b);
  const on = ui.live?.state.links[link.id]?.up ?? link.up;
  const selected = ui.link === link.id && (!ui.live || ui.panel === 'right');
  const tx = on && trace?.legs.get(link.id);
  const dx = end.x - start.x, dy = end.y - start.y;
  const path = `M${start.x} ${start.y} L${end.x} ${end.y}`;
  const length = Math.hypot(dx, dy);
  const mx = (start.x + end.x) / 2, my = (start.y + end.y) / 2;
  const angle = Math.atan2(dy, dx) * 180 / Math.PI + (tx && tx.from.nodeId !== a.id ? 180 : 0);
  const scheduled = ui.lesson && !ui.stale && link.id === primaryLink;
  const endsMtu = ends(link).map(e => portAt(ui.data, e)?.mtu);
  const mtu = tx ? endsMtu[tx.from.nodeId === a.id ? 0 : 1] : Math.min(...endsMtu);
  const splitting = trace?.split && ends(link).some(e => e.nodeId === trace.split.nodeId &&
    e.portId === trace.split.data.egress);
  const forwarding = ui.live?.current;
  const showExit = forwarding?.kind === 'FORWARD' && ends(link).some(end =>
    end.nodeId === forwarding.nodeId && end.portId === forwarding.data.egress);
  let caption = '';
  if (!on) caption = scheduled ? '主链路断开' : '断开';
  else if (scheduled) caption = '主链路';
  else if (splitting) caption = 'MTU ' + trace.split.data.mtu + ' B';
  else if (showExit) caption = 'MTU ' + forwarding.data.mtu + ' B';
  else if (mtu < 1500 && (tx || !ui.live)) caption = 'MTU ' + mtu + ' B';
  return svg`<g data-link=${link.id} role="button" tabindex="0"
    aria-label="链路 ${link.id}" class="wire ${on ? '' : 'off'} ${tx ? 'carrying' : ''} ${selected ? 'highlight' : ''}"
    @keydown=${e => { if (e.key === 'Enter') ui.selectLink(link.id); }}>
    <title>${link.id} · ${endpoint(link.a)} ↔ ${endpoint(link.b)} · ${link.rateKbps} kbit/s · ${link.delayMs} ms · MTU ${endsMtu.join(' / ')} B</title>
    <path d=${path} class="hit"/><path d=${path} class="line"/>
    <g transform="translate(${mx} ${my}) scale(${annotation(ui)})">
      ${tx && !occupied.has(link.id) && length > 81 * size(ui) ? svg`<path class="chevron" transform="rotate(${angle})" d="m-3 -5 5 5-5 5"/>` : nothing}
      ${!on ? svg`<g class="cut"><circle r="16"/><path d="m-5-5 10 10m0-10-10 10"/></g>` : nothing}
      ${caption && (ui.showLabels || !on) && length > 106 * annotation(ui) ?
        svg`<text y=${!on ? 40 : scheduled ? 33 : -30}>${caption}</text>` : nothing}
    </g>
  </g>`;
}

function frames(ui, trace) {
  const state = ui.live?.state;
  if (!state) return nothing;
  const pieces = trace?.split?.data.headersOut;
  return [...state.flights.values()].map(event => {
    const { tMs, traceId, data: d } = event;
    const a = position(ui, byId(ui.data.nodes, d.from.nodeId));
    const b = position(ui, byId(ui.data.nodes, d.to.nodeId));
    const dx = b.x - a.x, dy = b.y - a.y;
    const distance = Math.hypot(dx, dy);
    const fraction = Math.min(1, Math.max(0, (state.tMs - tMs) / (d.arrivalMs - tMs || 1)));
    const h = sentHeader(event);
    const packet = state.packets.get(traceId);
    const business = packet && direction(h, ui.live.events[packet.seq - 1].data, ui.live.project);
    const sequence = business && pieces && trace.packet.traceId === traceId ?
      pieces.findIndex(piece => piece.offset === h.offset && piece.ident === h.ident &&
        piece.src === h.src && piece.dst === h.dst && (h.mf || h.offset)) + 1 : 0;
    const factor = Math.min(size(ui), Math.max(0.45, (distance - 64 * size(ui)) / 38));
    const margin = Math.min(0.5, (30 * size(ui) + 17 * factor) / (distance || 1));
    const t = margin + (1 - 2 * margin) * fraction;
    const x = a.x + dx * t, y = a.y + dy * t;
    return svg`<g transform="translate(${x} ${y}) scale(${factor})" class="frame" pointer-events="none"
      data-frame=${d.frameId} data-piece=${sequence || nothing}>
      <title>${d.frameId} · ${d.from.nodeId} → ${d.to.nodeId}</title>
      ${business ? svg`<rect x="-16.5" y="-12" width="33" height="24" rx="5"
        fill=${['#242424', '#343434', '#555555', '#6c6c6c'][sequence] || '#353535'} stroke="white" stroke-width="2.2"/>
        <path d="M-15 -9 0 1.5 15 -9" fill="none" stroke="white" stroke-width="2.2"/>
        ${sequence ? svg`<text y="31">${sequence}</text>` : nothing}` :
        svg`<path d="M0-7 7 0 0 7-7 0Z" fill="white" stroke="#565656" stroke-width="1.8"/>`}
    </g>`;
  });
}

function device(ui, n) {
  const { x, y } = position(ui, n);
  const selected = ui.selected.includes(n.id) && (!ui.live || ui.picked || ui.dock === 'device' || ui.panel === 'right');
  const name = n.id.length > 13 ? n.id.slice(0, 12) + '…' : n.id;
  const address = n.type === 'host' && (ui.live?.state.nodes[n.id].ports[n.ports[0]?.id]?.ip ||
    ui.plan?.nodes[n.id]?.ports[n.ports[0]?.id]?.ip || n.ports[0]?.ip);
  const above = n.type !== 'switch' && ui.data.links.some(link => {
    const other = link.a.nodeId === n.id ? link.b : link.b.nodeId === n.id ? link.a : null;
    const neighbor = other && byId(ui.data.nodes, other.nodeId);
    return neighbor && position(ui, neighbor).y > y + 70;
  });
  const offset = 29 * size(ui) + 17 * annotation(ui);
  const labelY = above ? 10 - offset : offset;
  return svg`<g transform="translate(${x} ${y})" role="button" tabindex="0"
    class="device ${n.type} ${selected ? 'selected' : ''}" aria-pressed=${selected}
    aria-label="${types[n.type]} ${n.id}" data-node=${n.id}
    @dblclick=${() => { if (ui.tool === 'pick') ui.setPanel('right'); }}
    @keydown=${ev => { if (ev.key === 'Enter') ui.tool === 'cable' ? wireNode(ui, n.id) : ui.select(n.id); }}>
    <title>${types[n.type]} · ${n.id} · ${n.ports.length} 个端口</title>
    <g transform="scale(${size(ui)})">
      <rect class="plate" x="-41" y="-29" width="82" height="58" rx="12"/>
      ${deviceShape(n.type)}
    </g>
    <rect x="-16" y=${Math.min(0, labelY)} width="32" height=${Math.abs(labelY)} fill="transparent"/>
    <g transform="translate(0 ${labelY}) scale(${annotation(ui)})">
      <text class="name">${name}</text>
      ${ui.showLabels && address ? svg`<text class="ip" y=${above ? -20 : 21}>${address}</text>` : nothing}
    </g>
  </g>`;
}

export function zoomTools(ui) {
  const k = ui.camera.k;
  return html`<div class="zoom">
    ${button('Minus', '缩小', () => zoom(ui, 0.8))}
    <button class="percent" title="还原至 100%" @click=${() => zoom(ui, 1 / k)}>${Math.round(k * 100)}%</button>
    ${button('Plus', '放大', () => zoom(ui, 1.25))}
    ${button('Maximize', '适应画布 (F)', () => ui.fit())}
  </div>`;
}

function editTools(ui) {
  const exitCable = () => {
    if (ui.tool === 'cable') ui.choose('pick');
  };
  return html`<div class="tools">
    ${button('MousePointer2', '选择 (V)', () => ui.choose('pick'), ui.tool === 'pick' ? 'active' : '')}
    ${button('Hand', '平移 (空格拖动)', () => ui.choose('pan'), ui.tool === 'pan' ? 'active' : '')}
    ${button('Cable', '连接设备 (C)', () => ui.choose('cable'), ui.tool === 'cable' ? 'active' : '', ui.old)}
    ${button('Trash2', '删除选中项 (Del)', () => { exitCable(); ui.deleteSelection(); }, '', ui.old || !ui.link && !ui.selected.length)}
    <i class="divider"></i>
    ${button('Layers3', '标签', () => { exitCable(); ui.showLabels = !ui.showLabels; ui.draw(); }, ui.showLabels ? 'active' : '')}
  </div>`;
}

export function canvas(ui, actions) {
  const { x, y, k } = ui.camera;
  const empty = !ui.data.nodes.length;
  const source = ui.wire && byId(ui.data.nodes, ui.wire.nodeId);
  const instruction = ui.quick?.picking ? '点选接收设备，按 Esc 取消' : ui.wire ? `已选 ${endpoint(ui.wire)}，选择另一台设备` :
    ui.tool === 'cable' ? '选择起点设备或空闲端口' :
      types[ui.tool] ? `点击画布放置${types[ui.tool]}` : null;
  const trace = packetView(ui.live);
  const occupied = new Set(Array.from(ui.live?.state.flights.values() ?? [], e => e.data.linkId));
  return html`<div class="canvas-wrap">
    <div class="canvas-controls">
      ${!ui.live || ui.palette || ui.tool !== 'pick' || ui.panel === 'right' ? editTools(ui) : nothing}
      ${actions}
    </div>
    <div class="drawing-area">
    <svg id="surface" aria-label="网络拓扑画布" class="tool-${ui.tool} ${ui.drag?.moved ? 'dragging' : ''}"
      @wheel=${e => { e.preventDefault(); zoom(ui, e.deltaY > 0 ? 0.89 : 1.12, local(e)); }}
      @pointerdown=${e => down(ui, e)} @pointermove=${e => movePointer(ui, e)}
      @pointerup=${e => up(ui, e)} @pointercancel=${e => up(ui, e)}
      @dragover=${e => e.preventDefault()} @drop=${e => {
        e.preventDefault();
        const type = e.dataTransfer.getData('application/x-lab-node');
        if (Object.hasOwn(types, type) && !ui.old) ui.add({ [type]: 1 }, round(world(ui.camera, local(e))));
      }}>
      <g transform="translate(${x} ${y}) scale(${k})">
        ${ui.data.links.map(l => edge(ui, l, trace, occupied))}
        ${source && ui.pointer ? svg`<line x1=${source.x} y1=${source.y} x2=${ui.pointer.x} y2=${ui.pointer.y}
          stroke="currentColor" pointer-events="none" stroke-width="2" stroke-dasharray="6 4"/>` : nothing}
        ${ui.data.nodes.map(n => device(ui, n))}
        ${frames(ui, trace)}
      </g>
    </svg>
    ${empty && !instruction ? ui.guide ? practiceWelcome(ui) : html`<section class="welcome">
      <svg viewBox="0 0 232 56" aria-hidden="true">
        <path d="M50 28H181" stroke="#898989" stroke-width="1.5" stroke-dasharray="4 4"/>
        ${['host', 'switch', 'router'].map((type, i) => svg`<g transform="translate(${32 + i * 84} 28) scale(.81)">${deviceShape(type)}</g>`)}
      </svg>
      <h2>搭建网络拓扑</h2>
      <p>拖入设备，连接端口。点主机就能发送数据。</p>
      <div class="row">
        <button class="primary" @click=${() => ui.batch()}>${icon('Plus')}批量添加</button>
        <button @click=${() => ui.quickSelect()}>${icon('FolderOpen')}快速选择</button>
      </div>
      ${!ui.data.lab?.goal && ui.left !== 'roles' ? html`<button class="text start-goal" @click=${() => ui.chooseGoal()}>选择实验目标</button>` : nothing}
    </section>` : nothing}
    ${instruction ? html`<div class="hint">${instruction}${button('X', '取消操作', () => ui.quick?.picking ? ui.clear() : ui.choose('pick'))}</div>` : nothing}
    </div>
  </div>`;
}
