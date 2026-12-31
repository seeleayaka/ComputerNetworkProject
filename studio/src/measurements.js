import { html, svg, kv, table, nothing, detail } from './ui.js';
import { arpWait, icmpPath, macChanges, routing, transmission } from './observations.js';
import { endpoint } from './project.js';
import { labels } from './report.js';

const jump = (ui, e) => html`<button class="seq-link" @click=${() => ui.seek(e.seq)}>#${e.seq}</button>`;
const metric = n => n === null ? '无路由' : n === 16 ? '16 · 不可达' : n + ' 跳';

export function routeChart(run, node, prefix) {
  const { points, interruptions } = routing(run, node, prefix);
  const now = run.state.tMs;
  const x = t => 38 + 714 * t / Math.max(now, 1);
  const y = n => 126 - n * 7;
  let path = '';
  for (const [i, p] of points.entries()) {
    if (p.metric === null) continue;
    const connect = i > 0 && points[i - 1].metric !== null;
    path += (connect ? 'V' + y(p.metric) : 'M' + x(p.tMs) + ',' + y(p.metric)) + 'H' + x(points[i + 1]?.tMs ?? now);
  }
  return html`<div class="trend route-trend">
    <div class="row"><strong>${node} · ${prefix}</strong><span>路由度量 (跳)</span><small class="right">截至 #${run.state.seq}</small></div>
    <svg viewBox="0 0 790 154" role="img" aria-label="截至游标的路由度量阶梯图">
      ${[16, 8, 1].map(n => svg`<path d="M38 ${y(n)}H752" fill="none" stroke="#dedede" stroke-dasharray="4 4"/>
        <text x="28" y=${y(n) + 4} font-size="12" text-anchor="end" fill="#555">${n}</text>`)}
      <path d=${path} fill="none" stroke="#303030" stroke-width="2"/>
      ${points.filter(p => p.metric !== null).map(p => svg`<g transform="translate(${x(p.tMs)} ${y(p.metric)})">
        <title>${p.tMs} ms · ${metric(p.metric)}</title>
        ${p.metric === 16 ? svg`<path d="M-5 -5H5V5H-5Z M-5 -5L5 5 M5 -5L-5 5" fill="white" stroke="#111" stroke-width="2"/>` :
          svg`<circle r="4" fill="#303030"/>`}</g>`)}
      <text x="38" y="145" font-size="12">0 ms</text>
      <text x="752" y="145" font-size="12" text-anchor="end">${now} ms</text>
    </svg>
    <div class="route-steps">${points.map(p => html`<span data-hop=${p.metric ?? 'none'}>
      <small>${p.seq === 0 ? '初态' : '#' + p.seq + ' · ' + p.tMs + ' ms'}</small>
      <b class=${p.metric === 16 ? 'bad' : ''}>${metric(p.metric)}</b> ${p.port || ''}</span>`)}</div>
    ${interruptions.map(({ start, end }) => html`<p class="muted">#${start.seq} 起不可达，${
      end ? '#' + end.seq + ' 恢复，历时 ' + (end.tMs - start.tMs) : '已持续 ' + (now - start.tMs)} ms</p>`)}
  </div>`;
}

export function inspectRoute(ui, nodeId, prefix) {
  ui.pause();
  ui.draw();
  return detail('路由变化', routeChart(ui.run, nodeId, prefix), 'wide');
}

export function subnetBits(d) {
  const bits = value => value.split('.').map(n => (+n).toString(2).padStart(8, '0')).join(' ');
  return html`<div class="subnet-bits">
    ${[['本机', d.ip], ['掩码', d.mask], ['网络号', d.localNet]].map(([key, value]) =>
      html`<span>${key}</span><code>${bits(value)}</code>`)}
  </div>`;
}

export function timeBar(ui, event, fcs) {
  const info = transmission(ui.run, event);
  if (!info) return nothing;
  const { tx, status, rate, observed } = info;
  const d = tx.data;
  const parts = [['排队', d.queuedMs], ['发送', d.txMs], ['传播', d.delayMs]];
  const port = ui.run.state.nodes[d.to.nodeId].ports[d.to.portId];
  return html`<div class="frame-timing">
    <div class="section-title"><strong>${rate} kbit/s</strong><span>${status}</span></div>
    <div class="time-bar" aria-label="排队、发送与传播时间">
      ${parts.map(([label, ms]) => ms > 0 ? html`<div title="${label} ${ms} ms" style="flex:${ms}"></div>` : nothing)}
    </div>
    <div class="time-legend">${parts.map(([label, ms]) => html`<span>${label} ${ms} ms</span>`)}</div>
    ${kv('发送时刻', tx.tMs + ' ms')}
    ${kv('计划到达', d.arrivalMs + ' ms')}
    ${kv('对端接口', endpoint(d.to) + (port.up ? ' · 接通' : ' · 断开'))}
    ${observed ? kv('实际结果', html`${jump(ui, observed)} ${labels[observed.kind]} · ${observed.tMs} ms`) : nothing}
    ${fcs == null ? nothing : kv('FCS 字节复核', fcs ? '通过' : '不通过', fcs ? '' : 'bad')}
  </div>`;
}

export function arpTimeline(ui, e) {
  const run = ui.run;
  const steps = run.history(e.traceId).filter(item => item.kind === 'ARP');
  const cache = run.state.nodes[e.nodeId].arp;
  return html`<h3>地址解析 · ${e.data.targetIp}</h3>
    ${table(['事件', '时刻 ms', '设备与端口', '操作', '目标 IP', '结果', '等待 ms'], steps.map(step =>
      [jump(ui, step), step.tMs, step.nodeId + ' · ' + step.data.portId, step.data.op, step.data.targetIp,
        step.data.outcome, arpWait(run, step)?.ms]))}
    <h4>${e.nodeId} · ARP 缓存</h4>
    ${cache.length ? table(['IPv4', 'MAC', '端口', '到期 ms'], cache.map(r => [r.ip, r.mac, r.portId, r.expiresMs])) :
      html`<small>暂无缓存</small>`}`;
}

export function switchDiff(run, e) {
  const changes = macChanges(run, e);
  const fmt = r => r ? r.portId + ' · ' + r.learnedMs + ' ms' : '无';
  const ports = run.state.nodes[e.nodeId].ports;
  return html`<div class="switch-ports">${Object.entries(ports).map(([port, spec]) => {
    const input = port === e.data.ingress, output = e.data.outputs.includes(port);
    const label = input ? '入' : output ? '出' : spec.up ? '空闲' : '断开';
    return html`<span class=${output ? 'output' : input ? 'input' : ''}>${port} · ${label}</span>`;
  })}</div>
  <h4>MAC 表变化</h4>
  ${changes.length ? table(['MAC', '原端口与时间', '新端口与时间'], changes.map(c => [c.mac, fmt(c.from), fmt(c.to)]))
    : html`<small>表项未变化</small>`}`;
}

export function icmpReport(ui, e) {
  const phases = { generated: '生成', received: '收到', undeliverable: '无回送路径' };
  const rows = ui.run.history(e.traceId).filter(item => item.kind === 'ICMP');
  const path = icmpPath(ui.run, e);
  return html`<h3>ICMP 差错</h3>
    ${table(['事件', '时刻 ms', '设备', '类型 / 代码', '阶段', 'MTU (B)'], rows.map(item =>
      [jump(ui, item), item.tMs, item.nodeId, item.data.type + ' / ' + item.data.code, phases[item.data.phase], item.data.mtu]))}
    ${path.length > 1 ? html`<h4>回送路径</h4><div class="chain">${path.map(item =>
      html`<button @click=${() => ui.seek(item.seq)}><small>#${item.seq} · ${item.nodeId}</small>
        ${item.kind === 'ICMP' ? phases[item.data.phase] : labels[item.kind]} · ${item.tMs} ms</button>`)}</div>` : nothing}`;
}
