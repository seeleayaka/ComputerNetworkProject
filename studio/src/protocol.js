import { html, icon, nothing, kv, table } from './ui.js';
import { outputDetail } from './extension-view.js';
import { byKey } from './extension-model.js';
import { labels, summary, displayHex, statuses, dropCondition } from './report.js';
import { endpoint } from './project.js';
import { byte, frameFields, receipts, ipv4Header } from './frames.js';
import { physicalView } from './physical-view.js';
import { header, ipTools, segmentDetails } from './datagram-view.js';
import { captureTools, decisionDetail } from './instruments.js';
import { echoStatus, phaseNames, service, dnsNames, dnsStatus } from './traffic.js';
import { arpTimeline, icmpReport, routeChart, subnetBits, switchDiff, timeBar } from './measurements.js';

const hex = n => n.toString(16).padStart(4, '0').toUpperCase();

const seqButton = (ui, seq, name = '') => seq ?
  html`<button class="seq-link" @click=${() => ui.seek(seq)}>#${seq} ${name}</button>` : '未记录';

const typeField = tag => tag <= 1500 ? kv('802.3 长度', tag + ' B') : kv('类型字段', '0x' + hex(tag));

function frame(ui, event) {
  const d = event.data;
  const tx = event.kind === 'TX' ? event : ui.run.events[event.parentSeq - 1];
  const bits = ui.run.history(event.traceId).some(e => e.kind === 'LAB_INPUT' && e.data.body.kind === 'bits');
  const { fields = [], header: h, datagram, fcs } = !bits && tx?.kind === 'TX' ? frameFields(tx.data) : {};
  return html`<h3>${bits ? '比特' : d.medium === 'ppp' ? 'PPP' : 'Ethernet'} · ${d.frameId}</h3>
    ${kv('收发方向', endpoint(d.from) + ' → ' + endpoint(d.to))}
    ${kv('链路 / 代际', d.linkId + ' / ' + d.epoch)}
    ${kv('帧长', d.frameBytes + ' B')}
    ${fields.map(([label, value]) => kv(label, value))}
    ${tx?.kind === 'TX' ? html`
      ${timeBar(ui, event, fcs)}
      ${ui.view !== 'layers' && (!ui.run.project.lab || ui.run.project.lab.enabled.includes('line')) ? physicalView(ui.run, event) : nothing}
      ${kv('发送事件', seqButton(ui, tx.seq))}
      ${h ? html`${header(h, '帧内 IPv4 首部')}
        <button @click=${() => ipTools(ui, datagram)}>解析报文与判断子网</button>` : nothing}
      <details><summary>完整线上字节</summary><pre class="hex">${displayHex(tx.data.frameHex)}</pre></details>` : nothing}
    ${d.reason ? kv('丢弃原因', d.reason) : nothing}`;
}

function forward(ui, event) {
  const d = event.data;
  const split = event.kind === 'SPLIT';
  const idx = Math.min(ui.fragment || 0, d.headersOut.length - 1);
  const out = d.headersOut[idx];
  return html`<h3>${split ? '分片与出口' : '逐跳转发'}</h3>
    ${kv('匹配前缀', d.route.prefix)}${kv('下一跳', d.route.direct ? '直连' : d.route.via)}
    ${kv('入站 → 出站', d.ingress + ' → ' + d.egress)}${kv('出口 MTU', d.mtu + ' B')}
    ${split ? html`<div class="fragment-picker">
      ${d.headersOut.map((h, i) => html`<button style="flex:${h.len}" class=${i === idx ? 'active' : ''}
        @click=${() => { ui.fragment = i; ui.draw(); }}>第 ${i + 1} 片 · ${h.len} B</button>`)}
    </div>
    ${table(['片', '总长 B', '偏移', 'MF', '载荷字节 [起,止)', '校验和'], d.headersOut.map((h, i) =>
      [i + 1, h.len, h.offset, +h.mf, `[${h.offset * 8}, ${h.offset * 8 + h.len - 20})`, hex(h.checksum)]))}
    <div class="row wrap">
      <button class="soft" ?disabled=${ui.stale} @click=${() => {
        const condition = dropCondition(ui.run, event, idx);
        ui.edit(p => { p.settings.dropOnce = condition; }, () => { ui.openPlan('clock'); });
      }}>${icon('Unplug')}下一轮丢弃第 ${idx + 1} 片</button>
      <button @click=${() => ui.focusTrace(event.traceId)}>查看原报</button>
    </div>` : nothing}
    <div class="headers">${header(d.headerIn, '入站首部')}
      ${header(out, split ? `第 ${idx + 1} 片首部` : '出站首部')}</div>`;
}

function vlanPorts(run, event) {
  const { vlan, ingress, outputs } = event.data;
  if (vlan == null) return nothing;
  const ports = run.project.nodes.find(n => n.id === event.nodeId)?.vlan?.ports;
  if (!ports) return nothing;
  return html`<h3>VLAN ${vlan} · ${event.nodeId}</h3>
    ${table(['端口', '模式', '允许 VLAN', '本帧'], Object.entries(ports).map(([port, config]) =>
      [port, config.mode === 'trunk' ? '中继' : '接入', config.vlans.join('、'),
        port === ingress ? '入口' : outputs.includes(port) ? '转发' : !config.vlans.includes(vlan) ? '未放行' : '未转发']))}`;
}

function vlanDrop(ui, e) {
  if (e.data.reason !== 'vlan_no_egress') return nothing;
  const prior = ui.run.history(e.traceId).findLast(row =>
    row.seq < e.seq && row.kind === 'SWITCH' && row.nodeId === e.nodeId && row.data.vlan != null);
  return prior ? html`${kv('交换决策', seqButton(ui, prior.seq))}${vlanPorts(ui.run, prior)}` : nothing;
}

export function details(ui, e) {
  const d = e.data;
  switch (e.kind) {
    case 'LAB_INPUT': {
      const b = d.body;
      return html`<h3>本层输入 · ${d.inputId} / ${d.ordinal}</h3>
        ${kv('发起端口', e.nodeId + ' / ' + e.portId)}${kv('类型', b.kind)}
        ${b.targetIp ? kv('查询地址', b.targetIp) : nothing}
        ${b.dst ? html`${kv('源 MAC', b.src || ui.live.result.initial.nodes[e.nodeId].ports[e.portId].mac)}
          ${kv('目的 MAC', b.dst)}${typeField(b.etherType)}` : nothing}
        ${b.levels ? kv('直接输入的电平样值', displayHex(b.levels)) : nothing}
        ${b.raw || b.payload != null ? html`<h4>${b.raw ? '完整帧' : b.kind === 'bits' ? '信息位' : '输入载荷'}</h4>
          <pre class="hex">${displayHex(b.raw ?? b.payload) || '空载荷'}</pre>` : nothing}`;
    }
    case 'LAB_OUTPUT': return html`<h3>本层交付 · ${d.inputId} / ${d.ordinal}</h3>
      ${kv('接收端口', e.nodeId + ' / ' + e.portId)}${kv('介质', d.medium)}
      ${d.src ? kv('源 MAC', d.src) : nothing}${d.dst ? kv('目的 MAC', d.dst) : nothing}
      ${d.etherType != null ? typeField(d.etherType) : nothing}
      ${kv('接收事件', seqButton(ui, e.parentSeq))}${kv('长度', d.payload.length / 2 + ' B')}
      <pre class="hex">${displayHex(d.payload) || '空载荷'}</pre>`;
    case 'HANDOFF': return html`<h3>${d.service === 'neighbor' ? '给定邻接关系' : '透明交接'}</h3>
      ${kv('边界', d.service)}${kv('方向', ({send:'发送',receive:'接收',drop:'丢弃',resolve:'解析'})[d.phase])}
      ${kv('对端', d.peer ? endpoint(d.peer) : '没有邻居')}${d.targetIp ? kv('目标 IP', d.targetIp) : nothing}
      ${d.mac ? kv('邻居 MAC', d.mac) : nothing}${d.reason ? kv('原因', d.reason) : nothing}
      ${d.service === 'network' && d.raw?.startsWith('45') && d.raw.length >= 40 ? html`
        ${header(ipv4Header(d.raw.slice(0, 40)), '交接的 IPv4 首部')}
        <button @click=${() => ipTools(ui, d.raw)}>解析报文与判断子网</button>` : nothing}
      ${d.raw ? html`<pre class="hex">${displayHex(d.raw)}</pre>` : nothing}
      <p>当前边界采用仿真服务，未参与的协议没有线路读数。</p>`;
    case 'TRIGGER': return html`<h3>条件已满足</h3>${kv('来源', seqButton(ui, e.parentSeq))}
      ${kv('触发项', summary(e))}${kv('相对延时', d.dueMs - e.tMs + ' ms')}
      ${d.dueMs > ui.live.result.endMs ? html`<small>预定执行时间在观察窗口外</small>` : nothing}`;
    case 'EXTENSION': {
      const spec = byKey(ui.live.project, d.protocol);
      return html`${segmentDetails(ui.live, e, spec)}${outputDetail(spec, d)}`;
    }
    case 'PROTOCOL_OFF': case 'PROTOCOL': return decisionDetail(ui, e);
    case 'TX': case 'RX': case 'WIRE_DROP': return frame(ui, e);
    case 'FORWARD': case 'SPLIT': return forward(ui, e);
    case 'SUBNET':
      return html`<h3>子网掩码按位与</h3>${kv('本机地址', d.ip)}${kv('掩码', d.mask)}
        ${kv('本机网络号', d.localNet)}${kv('目标网络号', d.targetNet)}${kv('下一跳', d.nextHop)}${subnetBits(d)}`;
    case 'RIP_RX': case 'RIP_TX': {
      const rx = e.kind === 'RIP_RX';
      return html`<h3>RIPv2 · ${d.neighborIp}</h3>
        ${kv('命令 / 版本', byte(d.payloadHex, 0) + ' / ' + byte(d.payloadHex, 1))}
        ${table(rx ? ['前缀', '通告', '候选', '动作', '理由', '程序'] : ['前缀', '度量'],
          d.entries.map(r => rx ? [r.prefix, r.advertised, r.candidate, r.action, r.reason, r.programId] : [r.prefix, r.metric]))}
        ${rx ? captureTools(ui, e) : nothing}
        <pre class="hex">${displayHex(d.payloadHex)}</pre>`;
    }
    case 'ROUTE': return html`<h3>路由表变化 · ${d.prefix}</h3>
      ${table(['状态', '下一跳', '端口', '度量', '更新时间 ms'], [d.before, d.after].map((r, i) =>
        [i ? '更新后' : '更新前', r?.direct ? '直连' : r?.via, r?.portId, r?.metric, r?.updatedMs]))}
      ${kv('原因', d.reason)}${kv('触发记录', seqButton(ui, d.causeSeq))}
      ${routeChart(ui.run, e.nodeId, d.prefix)}`;
    case 'SWITCH': return html`<h3>二层转发 · ${d.programId}</h3>
      ${kv('源 MAC', d.srcMac)}${kv('目的 MAC', d.dstMac)}${kv('入端口', d.ingress)}
      ${kv('学习', d.learn ? '是' : '否')}
      ${kv('出端口', d.outputs.join('、') || '无')}
      ${kv('理由', d.reason)}${vlanPorts(ui.run, e)}${switchDiff(ui.run, e)}${captureTools(ui, e)}`;
    case 'ARP': return arpTimeline(ui, e);
    case 'SEND': return html`${kv('流 / 序号', d.flowId + ' / ' + d.ordinal)}${kv('源 → 目的', d.src + ' → ' + d.dst)}
      ${kv('业务', service(d.traffic))}
      ${d.traffic?.kind === 'udp' ? kv('UDP 载荷', d.traffic.payload ?
        html`<pre class="hex">${displayHex(d.traffic.payload)}</pre>` : '自动填充') : nothing}
      ${d.ipBytes === null ? nothing : kv('IP 总长', d.ipBytes + ' B')}
      ${kv('TTL / DF', d.ttl + ' / ' + Number(d.df))}`;
    case 'REASSEMBLED': return html`<h3>目的端重组 · ID ${d.ident}</h3>
      ${kv('有效载荷', d.payloadBytes + ' B')}
      ${kv('区间', d.ranges.map(([a, b]) => `[${a}, ${b})`).join('、'))}
      <div class="row wrap">关联入帧 ${[...(d.relatedSeq ?? []), e.parentSeq].map(seq => seqButton(ui, seq))}</div>`;
    case 'DNS': {
      const history = ui.run.history(e.traceId), dns = dnsStatus(history, ui.run.atEnd);
      return html`<h3>DNS · ${dnsNames[d.phase]}</h3>
        ${kv('查询域名', d.name)}${kv('类型', 'A · IN')}${kv('事务 ID', d.txid)}
        ${['reply','returned'].includes(d.phase) ? kv('应答地址', d.address ?? '名称不存在') : nothing}
        ${kv('DNS 消息长度', d.raw.length / 2 + ' B')}
        <pre class="hex">${displayHex(d.raw)}</pre>
        <h4>截至当前游标</h4>${kv('查询交付', history.some(item => item.kind === 'DELIVER') ? '已交付' : '尚未交付')}
        ${kv('客户端结果', dns?.text)}
        <div class="row wrap">${dns?.events.map(item => seqButton(ui, item.seq, dnsNames[item.data.phase]))}</div>`;
    }
    case 'ECHO': return html`${kv('回显阶段', phaseNames[d.phase] + ' · ' + d.phase)}
      ${kv('标识 / 序号', d.identifier + ' / ' + d.sequence)}${kv('有效载荷', d.payloadBytes + ' B')}`;
    case 'ICMP': return icmpReport(ui, e);
    case 'LINK': return html`${kv('链路', d.linkId)}${kv('代际', d.epoch)}
      ${kv('状态', d.up ? '接通' : '断开')}${kv('切换时间', e.tMs + ' ms')}
      ${kv('在途帧', [...ui.run.state.flights.values()].filter(tx => tx.data.linkId === d.linkId).length + ' 帧')}`;
    case 'DROP': case 'LOST': return html`${kv(e.kind === 'LOST' ? '最终判失时刻' : '局部丢弃时刻', e.tMs + ' ms')}
      ${kv('原因', summary(e))}${vlanDrop(ui, e)}${ui.run.state.packets.has(e.traceId) ? html`<p class="muted">局部丢弃与原报最终判失分别记录。</p>` : nothing}`;
    default: return html`<p>${summary(e)}</p>`;
  }
}

function echoReport(ui, e) {
  const r = ui.run, echo = echoStatus(r.history(e.traceId), r.atEnd);
  if (!echo) return nothing;
  const p = r.state.packets.get(e.traceId);
  return html`<section data-echo=${echo.phase}>
    <h3>${p.flowId} · #${p.ordinal} · ICMP Echo</h3>
    ${kv('去程', statuses[p.status])}${kv('回显', echo.label)}
    ${kv('RTT', echo.rttMs === null ? '—' : echo.rttMs + ' ms')}
    <div class="tags">${echo.events.map(item => seqButton(ui, item.seq,
      phaseNames[item.data.phase] + ' · ' + item.tMs + ' ms'))}</div></section>`;
}

function fragmentReport(ui, e, side) {
  const data = receipts(ui.run, e.traceId, side);
  if (!data) return nothing;
  const { pieces, gaps, length, joined, timeout, split } = data;
  const interval = ([left, right]) => `[${left}, ${right})`;
  return html`<section class="receipts" data-direction=${side}>
    <div class="section-title"><h3>${data.echo ? side === 'reply' ? '应答 · 回程收片' : '请求 · 去程收片' : '目的网卡收片'}</h3>
      <span class="tag">${pieces.length} 帧 · 载荷 ${length} B</span></div>
    ${seqButton(ui, split.seq, split.nodeId + ' · ' + split.data.egress + ' 分片 · 标识 ' + split.data.headerIn.ident)}
    <div class="ranges" aria-label="接收载荷区间">
      ${pieces.map(({ range: [left, right] }) => html`<div title=${interval([left, right])}
        style="left:${100 * left / length}%;width:${100 * (right - left) / length}%"></div>`)}
    </div>
    ${kv('尚未观察到的载荷区间', gaps.map(interval).join('、') || '无')}
    ${kv('协议栈重组', joined ? seqButton(ui, joined.seq, '已完成') :
      timeout ? seqButton(ui, timeout.seq, '已超时') : '尚未记录结果')}
    ${pieces.length ? table(['收帧', '发送', '到达 ms', '偏移', 'MF', '区间 B'], pieces.map(p =>
      [seqButton(ui, p.seq), seqButton(ui, p.txSeq), p.tMs, p.offset, Number(p.mf), interval(p.range)])) : nothing}
    <small>范围由实际到达目的网卡的帧计算。收齐、重组、交付分别以对应事件为准。</small>
  </section>`;
}

function traceChain(ui, e) {
  const chain = ui.run.history(e.traceId);
  const packet = ui.run.state.packets.get(e.traceId);
  const causes = ui.run.causes(e);
  return html`<section><div class="section-title"><h3>同次通信 · ${e.traceId}</h3>
    <button class="text" @click=${() => ui.focusTrace(e.traceId)}>筛选此通信</button></div>
    ${packet ? html`<p>${packet.flowId} · 原报 #${packet.ordinal} · ${statuses[packet.status]} · 生成 ${packet.fragments} 片
      ${packet.reason ? ' · ' + packet.reason : ''}</p>` : nothing}
    <div class="chain" id="trace-events">${chain.slice(-150).map(item => html`<button class=${e.seq === item.seq ? 'active' : ''}
      aria-current=${e.seq === item.seq ? 'step' : 'false'}
      title=${summary(item)} @click=${() => ui.seek(item.seq)}>
      <small>#${item.seq} · ${item.nodeId || '—'}</small>${labels[item.kind]}</button>`)}</div>
    ${chain.length > 150 ? html`<small>显示最近 150 条，完整序列可在下方筛选。</small>` : nothing}
    <div class="row wrap">直接原因 ${seqButton(ui, e.parentSeq)}
      ${causes.length > 1 ? html`<details><summary>向前追溯</summary>
        ${causes.map(item => seqButton(ui, item.seq, labels[item.kind]))}</details>` : nothing}
    </div>
  </section>`;
}

export function protocol(ui) {
  const r = ui.run, e = r?.current;
  if (!e) return html`<div class="empty-center">${icon('Layers3', 34)}
    <h2>${r ? '游标停在初始状态' : '还没有可检查的事件'}</h2>
    <p>${r ? '选择一条事件，查看报文、字段与决策。' : '运行工程，或打开标注过的教学回放。'}</p>
    ${r ? html`<button @click=${() => ui.seek(1)} ?disabled=${!r.events.length}>查看首条事件</button>` :
      html`<button @click=${() => ui.sample()}>打开教学回放</button>`}
  </div>`;
  return html`<div class="scroll details" id="protocol">
    <section><div class="section-title">
      <h2><span class="tag">#${e.seq}</span>${labels[e.kind]} · ${e.kind}</h2>
      <span class="mono">${e.tMs} ms</span></div>
      <p class="muted">${e.nodeId || e.data.linkId || '未记录'} ${e.portId} · ${e.traceId}</p>
      ${details(ui, e)}
    </section>
    ${echoReport(ui, e)}
    ${fragmentReport(ui, e, 'request')}${fragmentReport(ui, e, 'reply')}
    ${traceChain(ui, e)}
    <section><details><summary>原始事件与状态补丁</summary><pre>${JSON.stringify(e, null, 2)}</pre></details></section>
  </div>`;
}
