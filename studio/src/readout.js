import { inspectRoute } from './measurements.js';
import { html, icon, nothing, table, kv, button } from './ui.js';
import { byId, types, endpoint, ends } from './project.js';
import { labels, statuses, summary } from './report.js';
import { portScope } from './scope.js';
import { inScope } from './lab-model.js';
import { nativeRun, serviceReceipts } from './task.js';
import { taskReadout } from './task-view.js';
import { packetView } from './trace.js';
import { echoStatus, dnsStatus, dnsNames, phaseNames, service, direction } from './traffic.js';

export const seconds = ms => (ms / 1000).toFixed(3) + ' s';

const hopNames = { SEND: '发送数据报', SPLIT: 'IPv4 分片', FORWARD: '转发' };
function eventLink(ui, e, name) {
  return html`<button class="event-link" title="#${e.seq} · ${summary(e)}" @click=${() => ui.seek(e.seq)}>
    <span>${e.nodeId || e.data.linkId} · ${name || labels[e.kind]}</span><time>${seconds(e.tMs)}</time></button>`;
}

function splitTable(ui, split, prefix = '') {
  const { headersOut, mtu } = split.data;
  return html`<div class="readout-title"><strong>${prefix}${split.nodeId} 分片</strong>
    <button class="text" title="查看分片事件 #${split.seq}" @click=${() => {
      ui.seek(split.seq); ui.setView('protocol');
    }}>MTU ${mtu} B</button></div>
    <div class="pieces" aria-label="分片载荷">
      ${headersOut.map((h, i) => html`<button style="flex-grow:${h.len - 20}" title="第 ${i + 1} 片，载荷 ${h.len - 20} B"
        @click=${() => { ui.seek(split.seq); ui.fragment = i; ui.setView('protocol'); }}>
        ${h.len - 20} B</button>`)}
    </div>
    ${table(['分片', '总长', '偏移', 'MF'], headersOut.map((h, i) => [i + 1, h.len + ' B', h.offset, Number(h.mf)]))}
    <small>每片首部 20 B，片偏移以 8 B 为单位。</small>`;
}

function startInfo(ui) {
  const { flows, actions } = ui.live.project;
  const changes = actions.filter(a => a.tMs >= 0).sort((a, b) => a.tMs - b.tMs);
  return html`<section><h3>实验输入</h3>
    ${flows.length ? flows.map(f => kv(f.source + ' → ' + f.target, service(f.traffic) + ' · ' + f.count + ' 份' +
      (f.ipBytes === null ? '' : ' · ' + f.ipBytes + ' B'))) : '本轮无主动输入'}
    ${flows.length ? html`<small>游标前尚未发出原报。</small>` : nothing}</section>
    <section><h3>定时动作</h3>${changes.length ? changes.map(a =>
      kv(a.linkId + (a.up ? ' 接通' : ' 断开'), seconds(a.tMs))) : html`<small>本轮没有定时动作</small>`}</section>
    <section><h3>当前事件</h3>${ui.live.current ? eventLink(ui, ui.live.current) : html`<p>初始状态</p>`}
      <button class="text" @click=${() => ui.play()}>${icon(ui.playing ? 'Pause' : 'Play', 13)}${ui.playing ? '暂停回放' : '开始回放'}</button>
    </section>`;
}

export function packetReadout(ui) {
  if (nativeRun(ui.live.project)) return taskReadout(ui, eventLink);
  const view = packetView(ui.live);
  if (!view) return startInfo(ui);
  const { packet, send, hops, split, lastHeader, history } = view;
  const d = send.data, drop = history.findLast(e => e.kind === 'DROP' || e.kind === 'WIRE_DROP');
  const responses = serviceReceipts(send, history).filter(e => e.kind === 'EXTENSION');
  const status = packet.status === 'pending' && split ? '分片传输' : statuses[packet.status];
  const echo = echoStatus(history, ui.live.atEnd), dns = dnsStatus(history, ui.live.atEnd);
  return html`<section>
    <div class="readout-title"><strong>${d.ipBytes === null ?
      ui.live.project.extensions.find(x => x.id === d.traffic.protocol)?.name : 'IPv4 数据报'}</strong>
      <button class="text" title="筛选本次通信" @click=${() => ui.focusTrace(packet.traceId)}>
        #${packet.ordinal} · ${status}</button></div>
    ${kv(d.flowId, service(d.traffic))}
    ${dns ? html`<div data-dns=${dns.phase}>${kv('查询交付', status)}${kv('DNS 结果', dns.text)}</div>` : nothing}
    ${echo ? html`<div data-echo=${echo.phase}>${kv('去程', status)}${kv('回显', echo.label)}
      ${kv('RTT', echo.rttMs === null ? '—' : echo.rttMs + ' ms')}</div>` : nothing}
    ${responses.map(e => kv('发起端收到', eventLink(ui, e, e.data.note)))}
    ${kv('源地址', d.src)}${kv('目的地址', d.dst)}
    ${d.ipBytes === null ? kv('最近动作', history.findLast(e => e.kind === 'EXTENSION')?.data.note ?? '等待调用') :
      kv('总长度', d.ipBytes + ' B')}
    ${kv('TTL', lastHeader && lastHeader.ttl !== d.ttl ? d.ttl + ' → ' + lastHeader.ttl : d.ttl)}
    ${d.df ? kv('DF', '禁止分片') : nothing}
    ${packet.reason || drop ? kv(packet.reason ? '判失原因' : '局部丢弃', packet.reason || drop.data.reason, 'bad') : nothing}
  </section>
  <section>${split ? history.filter(e => e.kind === 'SPLIT').map(e => splitTable(ui, e,
    echo || dns || d.traffic?.kind === 'extension' ?
      direction(e.data.headerIn, d, ui.live.project) === 'reply' ? '应答 · ' : '请求 · ' : '')) : html`<h3>链路传输</h3>
    ${view.legs.size ? table(['发送端', '接收端', '帧长'], [...view.legs.values()].map(tx =>
      [tx.from.nodeId, tx.to.nodeId, tx.frameBytes + ' B'])) :
      html`<small>尚未发送业务数据帧</small>`}
    ${lastHeader ? kv('标识', lastHeader.ident) : nothing}`}
  </section>
  <section><h3>逐跳记录</h3>${hops.map(e => eventLink(ui, e,
    e.kind === 'ECHO' ? phaseNames[e.data.phase] : e.kind === 'DNS' ? dnsNames[e.data.phase] : hopNames[e.kind]))}</section>`;
}

function stateTable(ui, state, node) {
  if (node.type === 'router') return html`<h3>路由表</h3>
    ${state.routes.length ? table(['目的网络', '下一跳', '度量 (跳)'], state.routes.map(r =>
      [html`<button class="text" aria-label="路由变化 ${r.prefix}" @click=${() => inspectRoute(ui, node.id, r.prefix)}>
        ${r.prefix}</button>`, r.direct ? '直连' : r.via, r.metric])) : html`<small>当前无记录</small>`}`;
  if (node.type === 'switch') return html`<h3>MAC 地址表</h3>
    ${state.fdb.length ? table(['MAC 地址', '端口', '学习时间'], state.fdb.map(r =>
      [r.mac, r.vlan ? r.portId + ' · VLAN ' + r.vlan : r.portId, seconds(r.learnedMs)])) : html`<small>当前无记录</small>`}`;
  return html`<h3>ARP 缓存</h3>
    ${state.arp.length ? table(['IPv4', 'MAC', '端口'], state.arp.map(r =>
      [r.ip, r.mac, r.portId])) : html`<small>当前无记录</small>`}`;
}

function recent(run, id) {
  const list = [];
  for (let i = run.state.seq - 1; i >= 0 && list.length < 24; i--) {
    if (run.events[i].nodeId === id) list.push(run.events[i]);
  }
  return list;
}

export function deviceReadout(ui) {
  const run = ui.live;
  const node = byId(ui.data.nodes, ui.selected[0]);
  const link = byId(ui.data.links, ui.link);
  if (!node && link) {
    const state = run.state.links[link.id];
    return html`<section><h3>${link.id}</h3>
      ${kv('状态', state.up ? '接通' : '断开') }${kv('速率', link.rateKbps + ' kbit/s') }${kv('时延', link.delayMs + ' ms')}
    </section>${ends(link).map(end => {
      const port = run.state.nodes[end.nodeId].ports[end.portId];
      const scope = portScope(run.project, byId(run.project.nodes, end.nodeId), port);
      return html`<section><h3>${endpoint(end)}</h3>${kv('端口', port.up ? '接通' : '断开')}
        ${scope.ip ? kv('地址', port.ip || '—') : scope.mac ? kv('MAC 地址', port.mac) : nothing}
        ${scope.mtu ? kv('出口 MTU', port.mtu + ' B') : nothing}</section>`;
    })}`;
  }
  if (!node) return html`<section class="readout-empty">点击拓扑中的设备，查看接口、转发表和设备事件。</section>`;
  const state = run.state.nodes[node.id];
  const list = recent(run, node.id);
  const type = { router: 'routes', switch: 'fdb', host: 'arp' }[node.type];
  const stateVisible = inScope(run.project, { routes: 'ipv4', fdb: 'bridge', arp: 'arp' }[type]);
  const scope = portScope(run.project, node, node.ports[0] ?? {});
  const ip = scope.ip && node.type !== 'switch';
  const mac = !ip && node.type !== 'switch' && inScope(run.project, 'ethernet');
  return html`<section>
    <div class="readout-title"><strong>${node.id}</strong>
      ${button('Settings2', '编辑设备属性', () => ui.setPanel('right'))}</div>
    <p class="muted">${types[node.type]} · ${node.ports.length} 个接口</p>
      <button class="soft" @click=${() => ui.openMeter(node.id)}>查看本机分层仪表</button>
    <h3>设备事件</h3>${list.length ? list.map(e => eventLink(ui, e)) : html`<small>当前无记录</small>`}
  </section>
  <section><h3>接口</h3>
    ${table(['接口', ip ? '地址' : mac ? 'MAC 地址' : '链路', ...(scope.mtu ? ['MTU (B)'] : [])], Object.entries(state.ports).map(([id, port]) => [
      html`<button class="text" aria-label="编辑接口 ${id}" title="编辑接口 ${id}" @click=${() => { ui.port = id; ui.setPanel('right'); }}>${id}</button>`,
      ip ? port.ip : mac ? port.mac : port.up ? '接通' : '断开', ...(scope.mtu ? [port.mtu] : []),
    ]))}
  </section>
  ${stateVisible ? html`<section data-table=${ui.panel === 'right' ? nothing : type}>${stateTable(ui, state, node)}</section>` :
    html`<section><h3>本次实验</h3><button @click=${() => ui.openMeter(node.id)}>查看端口输入与输出</button></section>`}`;
}
