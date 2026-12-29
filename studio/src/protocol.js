import { html, button, icon, nothing, kv, table } from './ui.js';
import { labels, summary, displayHex, checksum, statuses, dropCondition } from './report.js';
import { endpoint } from './project.js';

const hex = n => n.toString(16).padStart(4, '0').toUpperCase();
const phase = { generated: '生成', received: '收到', undeliverable: '无回送路径' };
const byte = (h, at, n = 1) => parseInt(h.slice(2 * at, 2 * (at + n)), 16);
const ip = (h, at) => [0, 1, 2, 3].map(i => byte(h, at + i)).join('.');
const mac = h => h.match(/../g)?.join(':') || '未记录';
const seqButton = (ui, seq, name = '') => seq ?
  html`<button class="seq-link" @click=${() => ui.seek(seq)}>#${seq} ${name}</button>` : '未记录';

// Read only bytes actually recorded by a TX event. No packet is generated here.
export function frameFields(d) {
  const raw = d.frameHex?.toLowerCase();
  if (!raw) return {};
  let payload = '', fields = [];
  if (d.medium === 'ethernet' && raw.length >= 28) {
    const tag = raw.slice(24, 28);
    fields = [['源 MAC', mac(raw.slice(12, 24))], ['目的 MAC', mac(raw.slice(0, 12))],
      ['类型', tag + (tag === '0800' ? ' · IPv4' : tag === '0806' ? ' · ARP' : '')]];
    if (tag === '0800') payload = raw.slice(28);
  }
  if (d.medium === 'ppp' && raw.startsWith('7e') && raw.endsWith('7e')) {
    const bytes = raw.slice(2, -2).match(/../g) ?? [];
    let body = '';
    for (let i = 0; i < bytes.length; i++) {
      const next = bytes[i];
      if (next === '7d') {
        if (++i === bytes.length) return {};
        body += (parseInt(bytes[i], 16) ^ 32).toString(16).padStart(2, '0');
      } else body += next;
    }
    if (body.startsWith('ff030021')) {
      fields = [['地址 / 控制', 'FF 03'], ['协议', '0021 · IPv4'], ['FCS（线上顺序）', displayHex(body.slice(-4))]];
      payload = body.slice(8, -4);
    }
  }
  if (!payload.startsWith('45') || payload.length < 40) return { fields };
  const h = payload.slice(0, 40);
  const flags = byte(h, 6, 2);
  return { fields, header: {
    hex: h, src: ip(h, 12), dst: ip(h, 16), ttl: byte(h, 8), protocol: byte(h, 9),
    ident: byte(h, 4, 2), len: byte(h, 2, 2), df: !!(flags & 0x4000), mf: !!(flags & 0x2000),
    offset: flags & 8191, checksum: byte(h, 10, 2),
  } };
}

function header(h, title) {
  const sum = checksum(h.hex);
  return html`<div class="ip-block"><h4>${title} <span class="tag">${h.len} B</span></h4>
    <div class="ip-grid">
      <span>版本 / IHL <b>${byte(h.hex, 0) >> 4} / ${byte(h.hex, 0) & 15}</b></span>
      <span>总长 <b>${h.len} B</b></span>
      <span>标识 <b>${h.ident}</b></span>
      <span>偏移 <b>${h.offset} × 8 B</b></span>
      <span>DF / MF <b>${+h.df} / ${+h.mf}</b></span>
      <span>TTL <b>${h.ttl}</b></span>
      <span>协议 <b>${h.protocol}</b></span>
      <span>校验和 <b>${hex(h.checksum)}</b></span>
    </div>
    <p class="mono">${h.src} → ${h.dst}</p>
    <pre class="hex">${displayHex(h.hex)}</pre>
    <small class=${sum === 'FFFF' ? 'good' : 'bad'}>含校验和的 16 位反码和为 0x${sum}</small>
  </div>`;
}

function frame(ui, event) {
  const d = event.data;
  const tx = event.kind === 'TX' ? event : ui.run.events[event.parentSeq - 1];
  const { fields = [], header: h } = tx?.kind === 'TX' ? frameFields(tx.data) : {};
  return html`<h3>${d.medium === 'ppp' ? 'PPP' : 'Ethernet'} · ${d.frameId}</h3>
    ${kv('收发方向', endpoint(d.from) + ' → ' + endpoint(d.to))}
    ${kv('链路 / 代际', d.linkId + ' / ' + d.epoch)}
    ${kv('帧长', d.frameBytes + ' B')}
    ${fields.map(([label, value]) => kv(label, value))}
    ${tx?.kind === 'TX' ? html`
      ${kv('排队 / 串行化 / 传播', [tx.data.queuedMs, tx.data.txMs, tx.data.delayMs].join(' / ') + ' ms')}
      ${kv('发送事件', seqButton(ui, tx.seq))}
      ${h ? header(h, '帧内 IPv4 首部') : nothing}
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
    ${split ? html`<div class="fragments">
      ${d.headersOut.map((h, i) => html`<button style="flex:${h.len}" class=${i === idx ? 'active' : ''}
        @click=${() => { ui.fragment = i; ui.draw(); }}>第 ${i + 1} 片 · ${h.len} B</button>`)}
    </div>
    ${table(['片', '总长 B', '偏移', 'MF', '载荷字节 [起,止)', '校验和'], d.headersOut.map((h, i) =>
      [i + 1, h.len, h.offset, +h.mf, `[${h.offset * 8}, ${h.offset * 8 + h.len - 20})`, hex(h.checksum)]))}
    <div class="row wrap">
      <button class="soft" ?disabled=${ui.stale} @click=${() => {
        const condition = dropCondition(ui.run, event, idx);
        ui.edit(p => { p.settings.dropOnce = condition; }, () => { ui.left = 'clock'; ui.view = 'topology'; });
      }}>${icon('Unplug')}下一轮丢弃第 ${idx + 1} 片</button>
      <button @click=${() => ui.focusTrace(event.traceId)}>查看原报</button>
    </div>` : nothing}
    <div class="headers">${header(d.headerIn, '入站首部')}
      ${header(out, split ? `第 ${idx + 1} 片首部` : '出站首部')}</div>`;
}

function details(ui, e) {
  const d = e.data;
  switch (e.kind) {
    case 'TX': case 'RX': case 'WIRE_DROP': return frame(ui, e);
    case 'FORWARD': case 'SPLIT': return forward(ui, e);
    case 'SUBNET':
      return html`<h3>子网掩码按位与</h3>${kv('本机地址', d.ip)}${kv('掩码', d.mask)}
        ${kv('本机网络号', d.localNet)}${kv('目标网络号', d.targetNet)}${kv('下一跳', d.nextHop)}`;
    case 'RIP_RX': case 'RIP_TX': {
      const rx = e.kind === 'RIP_RX';
      return html`<h3>RIPv2 · ${d.neighborIp}</h3>
        ${kv('命令 / 版本', byte(d.payloadHex, 0) + ' / ' + byte(d.payloadHex, 1))}
        ${table(rx ? ['前缀', '通告', '候选', '动作', '理由', '程序'] : ['前缀', '度量'],
          d.entries.map(r => rx ? [r.prefix, r.advertised, r.candidate, r.action, r.reason, r.programId] : [r.prefix, r.metric]))}
        <pre class="hex">${displayHex(d.payloadHex)}</pre>`;
    }
    case 'ROUTE': return html`<h3>路由表变化 · ${d.prefix}</h3>
      ${table(['状态', '下一跳', '端口', '度量', '更新时间 ms'], [d.before, d.after].map((r, i) =>
        [i ? '更新后' : '更新前', r?.direct ? '直连' : r?.via, r?.portId, r?.metric, r?.updatedMs]))}
      ${kv('原因', d.reason)}${kv('触发记录', seqButton(ui, d.causeSeq))}`;
    case 'SWITCH': return html`<h3>二层转发 · ${d.programId}</h3>
      ${kv('源 MAC', d.srcMac)}${kv('目的 MAC', d.dstMac)}${kv('入端口', d.ingress)}
      ${kv('学习', d.learn ? '是' : '否')}
      ${kv('出端口', d.outputs.join('、') || '无')}
      ${kv('理由', d.reason)}`;
    case 'ARP': return html`${kv('操作', d.op)}${kv('目标 IP', d.targetIp)}${kv('端口', d.portId)}${kv('结果', d.outcome)}`;
    case 'SEND': return html`${kv('流 / 序号', d.flowId + ' / ' + d.ordinal)}${kv('源 → 目的', d.src + ' → ' + d.dst)}
      ${kv('IP 总长', d.ipBytes + ' B')}
      ${kv('TTL / DF', d.ttl + ' / ' + Number(d.df))}`;
    case 'REASSEMBLED': return html`<h3>目的端重组 · ID ${d.ident}</h3>
      ${kv('有效载荷', d.payloadBytes + ' B')}
      ${kv('区间', d.ranges.map(([a, b]) => `[${a}, ${b})`).join('、'))}
      <div class="row wrap">关联入帧 ${[...(d.relatedSeq ?? []), e.parentSeq].map(seq => seqButton(ui, seq))}</div>`;
    case 'ICMP': return html`${kv('类型 / 代码', d.type + ' / ' + d.code)}${kv('阶段', phase[d.phase])}${kv('MTU', d.mtu)}`;
    case 'DROP': case 'LOST': return html`${kv(e.kind === 'LOST' ? '最终判失时刻' : '局部丢弃时刻', e.tMs + ' ms')}
      ${kv('原因', d.reason)}<p class="muted">局部丢弃与原报最终判失分别记录。</p>`;
    default: return html`<p>${summary(e)}</p>`;
  }
}

function traceChain(ui, e) {
  const chain = ui.run.history(e.traceId);
  const packet = ui.run.state.packets.get(e.traceId);
  const causes = ui.run.causes(e);
  return html`<section><div class="section-title"><h3>同次通信 · ${e.traceId}</h3>
    <button class="text" @click=${() => ui.focusTrace(e.traceId)}>筛选此通信</button></div>
    ${packet ? html`<p>${packet.flowId} · 原报 #${packet.ordinal} · ${statuses[packet.status]} · 生成 ${packet.fragments} 片
      ${packet.reason ? ' · ' + packet.reason : ''}</p>` : nothing}
    <div class="chain">${chain.slice(-150).map(item => html`<button class=${e.seq === item.seq ? 'active' : ''}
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
    ${traceChain(ui, e)}
    <section><details><summary>原始事件与状态补丁</summary><pre>${JSON.stringify(e, null, 2)}</pre></details></section>
  </div>`;
}
