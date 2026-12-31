import { html, icon, kv, nothing } from './ui.js';
import { labels, summary } from './report.js';
import { taskScope, labLayer } from './task.js';
import { names, layerNames } from './lab-model.js';

// Display only records available at the cursor. Selecting an earlier branch
// keeps the playback position; "定位" explicitly moves the clock.
export function taskHeader(ui, scope, change) {
  const { trail, siblings, label, flags, end } = scope;
  const rows = (list, related = false) => list.slice().reverse().map(e => html`
    <button class="task-row" data-step=${e.seq} @click=${() => change({ selected: e.seq, trace: e.traceId || '' })}>
      <code>#${e.seq}</code><span>${e.nodeId || e.data.linkId || '系统'} · ${labels[e.kind]}</span>
      <span>${summary(e)}${e.data.programId ? ' · ' + e.data.programId : ''}</span>
      <small>${e.tMs} ms${related ? ' · 分支' : ''}</small>
    </button>`);
  const lab = ui.live.project.lab;
  const branches = [...scope.receipts, ...scope.branchTips].sort((a, b) => a.seq - b.seq);
  const destinations = root => root?.kind === 'LAB_INPUT' && branches.length ?
    html`<div class="row wrap task-branches">${branches.map(e => html`<button class="text"
      data-branch=${e.seq} aria-pressed=${e.seq === end?.seq} @click=${() => change({ selected: e.seq, trace: e.traceId, nodeId: '' })}>
      ${e.nodeId || e.data.linkId} · ${e.kind === 'LAB_OUTPUT' ? '已交付' : e.kind === 'ARP' ? '已解析' :
        e.data.reason === 'mac_filter' ? '目的 MAC 不匹配' : '丢弃 · ' + e.data.reason} #${e.seq}
    </button>`)}</div>` : nothing;
  const boundary = trail.findLast(e => e.kind === 'HANDOFF' && e.data.service !== 'neighbor');
  return html`<section class="task-details" aria-label="任务路径">
    <div class="row wrap">
      <strong>${label}</strong>${flags.map(flag => html`<span>${flag}</span>`)}
      ${boundary ? html`<span>透明交接 · ${boundary.data.service}</span>` : nothing}
      ${lab?.enabled.includes('rip') && trail.some(e => e.data.protocol === 'udp') ?
        html`<span>必要承载 · UDP 520</span>` : nothing}
      ${end ? html`<button class="text right" @click=${() => ui.seek(end.seq)}>定位 #${end.seq}</button>` :
        html`<small>游标前暂无任务事件</small>`}
      ${ui.meter.selected ? html`<button @click=${() => change({})}>继续跟随</button>` : nothing}
    </div>
    ${destinations(scope.root)}
    ${end ? html`<details>
      <summary>查看因果路径 · ${trail.length} 条${siblings.length ? '，另有 ' + siblings.length + ' 条分支记录' : ''}</summary>
      <div class="task-path scroll">${rows(trail)}${siblings.length ?
        html`<strong>同一任务的其他分支</strong>${rows(siblings, true)}` : nothing}</div>
    </details>` : nothing}
  </section>`;
}

const nativeNames = { bits: '比特序列', ethernet: '以太网帧', ppp: 'PPP 帧', raw: '原始帧', arp: '地址解析' };
export function taskReadout(ui, eventLink) {
  const run = ui.live, { lab } = run.project;
  const { root, events, label, receipts: delivered } = taskScope(run);
  const active = root?.kind === 'LAB_INPUT', body = active ? root.data.body : null;
  const steps = events.filter(e => ['TX', 'SWITCH', 'WIRE_DROP', 'DROP', 'RIP_TX', 'RIP_RX', 'ROUTE',
    'ARP', 'LAB_OUTPUT', 'HANDOFF', 'DELIVER', 'LOST', 'PROTOCOL_OFF', 'FORWARD', 'SPLIT', 'REASSEMBLED', 'DNS', 'ECHO'].includes(e.kind)
    || (e.kind === 'EXTENSION' && !['wait', 'cancel'].includes(e.data.action)));
  const control = !root && !lab.inputs.length && !run.project.flows.length;
  const shows = control ? run.events.slice(0, run.state.seq).filter(e =>
    ['RIP_RX', 'RIP_TX', 'ROUTE', 'LINK', 'TRIGGER', 'DROP', 'PROTOCOL_OFF'].includes(e.kind)) : steps;
  return html`<section>
    <div class="readout-title"><strong>${root ? label : layerNames[lab.layer] + ' · ' + (names[lab.goal] || '实验')}</strong>
      <button class="text" @click=${() => ui.openMeter('', labLayer(lab), false, root?.traceId || '')}>
        ${icon('Activity', 14)}追踪各层</button></div>
    ${active ? html`${kv('本层输入', nativeNames[body.kind])}${kv('源端口', root.nodeId + ' / ' + root.portId)}
      ${body.dst ? kv('目的 MAC', body.dst) : nothing}${body.targetIp ? kv('目标 IP', body.targetIp) : nothing}
      ${body.payload != null || body.raw ? kv('输入长度', body.kind === 'bits' ? body.payload.length * 4 + ' bit' :
        (body.payload ?? body.raw).length / 2 + ' B') : nothing}` :
      root ? eventLink(ui, root, summary(root)) : html`<p>${control ? '本轮仅观察控制事件' : '等待输入'}</p>
        ${run.project.flows.map(f => kv(f.id, f.source + ' → ' + f.target + ' × ' + f.count))}
        ${lab.inputs.map(i => kv(i.id, i.nodeId + ' · ' + nativeNames[i.body.kind] + ' × ' + i.count))}`}
  </section><section><h3>${control ? '控制事件' : '经过与决策'}</h3>
    ${shows.length ? shows.map(e => eventLink(ui, e, summary(e))) : html`<small>当前游标内暂无记录</small>`}
  </section><section><h3>${control ? '观察窗口' : '接收结果'}</h3>
    ${control ? kv('截止时间', lab.endMs + ' ms') : delivered.length ?
      delivered.map(e => eventLink(ui, e, summary(e))) : html`<small>${body?.kind === 'arp' ? run.atEnd ? '观察结束，未解析' : '等待解析' : run.atEnd ? '观察结束，未见交付' : '尚未交付'}</small>`}
    ${run.current ? html`<h3>当前事件</h3>${eventLink(ui, run.current)}` : nothing}
  </section>`;
}
