import { html, svg, icon, deviceShape, nothing, button, showDialog, toast } from './ui.js';
import { types, presets, byId, portAt, linkAt, connect, ends, endpoint } from './project.js';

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
      return svg`<line x1=${a.x} y1=${a.y} x2=${b.x} y2=${b.y} stroke="#95abcd" stroke-width="7"/>`;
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
    const k = Math.min(1.2, clamp(Math.min((width - 60) / (w + 100), (height - 88) / (h + 94))));
    ui.camera = { x: width / 2 - (x + w / 2) * k, y: height / 2 - (y + h / 2 + 10) * k, k };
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
    ui.tool = 'pick';
  });
}

function down(ui, e) {
  if (e.button > 1 || ui.drag) return;
  const id = e.target.closest('[data-node]')?.dataset.node;
  const linkId = e.target.closest('[data-link]')?.dataset.link;
  const p = local(e);
  const at = world(ui.camera, p);
  const pan = e.button === 1 || ui.tool === 'pan' || ui.space;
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

function edge(ui, link) {
  const [a, b] = ends(link).map(e => byId(ui.data.nodes, e.nodeId));
  if (!a || !b) return nothing;
  const start = position(ui, a), end = position(ui, b);
  const on = ui.live?.state.links[link.id]?.up ?? link.up;
  const selected = ui.link === link.id;
  const current = ui.live?.current?.data.linkId === link.id;
  const ppp = portAt(ui.data, link.a)?.medium === 'ppp';
  const path = `M${start.x} ${start.y} L${end.x} ${end.y}`;
  const length = Math.hypot(end.x - start.x, end.y - start.y);
  const caption = !on ? '断开' : ppp ? 'PPP' : link.rateKbps + ' k';
  const mx = (start.x + end.x) / 2, my = (start.y + end.y) / 2;
  return svg`<g data-link=${link.id} role="button" tabindex="0"
    aria-label="链路 ${link.id}" class="wire ${on ? '' : 'off'} ${selected || current ? 'highlight' : ''}"
    @keydown=${e => { if (e.key === 'Enter') ui.selectLink(link.id); }}>
    <title>${link.id} · ${endpoint(link.a)} ↔ ${endpoint(link.b)} · ${link.rateKbps} kbit/s · ${link.delayMs} ms</title>
    <path d=${path} class="hit"/><path d=${path} class="line"/>
    ${(!on || ui.showLabels && length > 145) ? svg`<g transform="translate(${mx} ${my})">
      <rect x="-26" y="-10" width="52" height="20" rx="5" fill="#fff"/><text y="4">${caption}</text></g>` : nothing}
  </g>`;
}

function frames(ui) {
  const state = ui.live?.state;
  if (!state) return nothing;
  return [...state.flights.values()].map(({ tMs, traceId, data: d }) => {
    const a = position(ui, byId(ui.data.nodes, d.from.nodeId));
    const b = position(ui, byId(ui.data.nodes, d.to.nodeId));
    const t = Math.min(1, Math.max(0, (state.tMs - tMs) / (d.arrivalMs - tMs)));
    const x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t;
    return svg`<g transform="translate(${x} ${y - 5})" class="frame" pointer-events="none">
      <circle fill=${state.packets.has(traceId) ? '#f28a24' : '#8a65e9'} r="7" stroke="white" stroke-width="2"/>
      <title>${d.frameId}</title></g>`;
  });
}

function device(ui, n) {
  const { x, y } = position(ui, n);
  const selected = ui.selected.includes(n.id);
  const e = ui.live?.current;
  const active = e?.nodeId === n.id;
  const name = n.id.length > 13 ? n.id.slice(0, 12) + '…' : n.id;
  const address = n.type === 'host' && (ui.live?.state.nodes[n.id].ports[n.ports[0]?.id]?.ip ||
    ui.plan?.nodes[n.id]?.ports[n.ports[0]?.id]?.ip || n.ports[0]?.ip);
  return svg`<g transform="translate(${x} ${y})" role="button" tabindex="0"
    class="device ${n.type} ${selected ? 'selected' : ''} ${active ? 'active' : ''}"
    aria-label="${types[n.type]} ${n.id}" data-node=${n.id}
    @keydown=${ev => { if (ev.key === 'Enter') ui.tool === 'cable' ? wireNode(ui, n.id) : ui.select(n.id); }}>
    <title>${types[n.type]} · ${n.id} · ${n.ports.length} 个端口</title>
    <rect class="node-hit" x="-39" y="-35" width="78" height="94" fill="transparent"/>
    <rect class="plate" x="-34" y="-30" width="68" height="59" rx="14"/>
    ${deviceShape(n.type)}
    ${active ? svg`<circle cx="28" cy="-24" r="5" stroke="#fff" stroke-width="2" fill="#ee8625"/>` : nothing}
    <text class="name" y="48">${name}</text>
    ${ui.showLabels && address ? svg`<text class="ip" y="65">${address}</text>` : nothing}
    ${active && e.portId ? svg`<text class="port-id" y="-42">${e.portId}</text>` : nothing}
  </g>`;
}

export function canvas(ui) {
  const { x, y, k } = ui.camera;
  const empty = !ui.data.nodes.length;
  const source = ui.wire && byId(ui.data.nodes, ui.wire.nodeId);
  const instruction = ui.wire ? `已选 ${endpoint(ui.wire)}，选择另一台设备` :
    ui.tool === 'cable' ? '选择起点设备或空闲端口' :
      types[ui.tool] ? `点击画布放置${types[ui.tool]}` : null;
  return html`<div class="canvas-wrap">
    <svg id="surface" aria-label="网络拓扑画布" class="tool-${ui.tool} ${ui.drag?.moved ? 'dragging' : ''}"
      style="background-position: ${x}px ${y}px; background-size: ${Math.max(12, 20 * k)}px ${Math.max(12, 20 * k)}px"
      @wheel=${e => { e.preventDefault(); zoom(ui, e.deltaY > 0 ? 0.89 : 1.12, local(e)); }}
      @pointerdown=${e => down(ui, e)} @pointermove=${e => movePointer(ui, e)}
      @pointerup=${e => up(ui, e)} @pointercancel=${e => up(ui, e)}
      @dragover=${e => e.preventDefault()} @drop=${e => {
        e.preventDefault();
        const type = e.dataTransfer.getData('application/x-lab-node');
        if (Object.hasOwn(types, type) && !ui.old) ui.add({ [type]: 1 }, round(world(ui.camera, local(e))));
      }}>
      <g transform="translate(${x} ${y}) scale(${k})">
        ${ui.data.links.map(l => edge(ui, l))}
        ${source && ui.pointer ? svg`<line x1=${source.x} y1=${source.y} x2=${ui.pointer.x} y2=${ui.pointer.y}
          stroke="#2863e8" pointer-events="none" stroke-width="2" stroke-dasharray="6 4"/>` : nothing}
        ${ui.data.nodes.map(n => device(ui, n))}
        ${frames(ui)}
      </g>
    </svg>
    <div class="float tools">
      ${button('MousePointer2', '选择 (V)', () => ui.choose('pick'), ui.tool === 'pick' ? 'active' : '')}
      ${button('Hand', '平移 (空格拖动)', () => ui.choose('pan'), ui.tool === 'pan' ? 'active' : '')}
      <i></i>
      ${button('Cable', '连接设备 (C)', () => ui.choose('cable'), ui.tool === 'cable' ? 'active' : '', ui.old)}
      ${button('Trash2', '删除选中项 (Del)', () => ui.deleteSelection(), '', ui.old || !ui.link && !ui.selected.length)}
    </div>
    ${empty && !instruction ? html`<section class="welcome">
      <div class="blueprint">${miniGraph(presets.lan3)}</div><h2>从一张空白画布开始</h2>
      <p>拖入设备，自由接线，或载入可编辑的实验场景。</p>
      <div class="row"><button class="primary" @click=${() => ui.examples()}>${icon('LayoutGrid')}选择场景</button>
        <button @click=${() => ui.batch()}>${icon('Plus')}批量添加</button></div>
    </section>` : nothing}
    ${instruction ? html`<div class="float hint">${instruction}${button('X', '取消操作', () => ui.choose('pick'))}</div>` : nothing}
    <div class="float zoom">
      ${button('Minus', '缩小', () => zoom(ui, 0.8))}
      <button class="percent" title="还原至 100%" @click=${() => zoom(ui, 1 / k)}>${Math.round(k * 100)}%</button>
      ${button('Plus', '放大', () => zoom(ui, 1.25))}<i></i>
      ${button('Maximize', '适应画布 (F)', () => fit(ui))}
    </div>
    ${!empty ? html`<button class="float label-toggle ${ui.showLabels ? 'active' : ''}"
      @click=${() => { ui.showLabels = !ui.showLabels; ui.draw(); }}>${icon('Layers3')}标签</button>` : nothing}
  </div>`;
}
