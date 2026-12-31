import { html, icon, kv, select, nothing, button, live } from './ui.js';
import { layers, framePair, meterSlice, allMeters } from './layers.js';
import { openPeer, presets } from './chain-view.js';
import { roleTitle, titles, specFor, program } from './library.js';
import { captureTools } from './instruments.js';
import { parts } from './capture.js';
import { sourceFor } from './roles.js';
import { labels, summary } from './report.js';
import { details } from './protocol.js';
import { switchDiff } from './measurements.js';
import { inputRows, outputRows } from './decision-fields.js';
import { readingControl } from './signal-view.js';
import { byKey } from './extension-model.js';
import { meterChart, overview } from './meter-chart.js';
import { byId, endpoint } from './project.js';
import { taskScope, selectedLayers } from './task.js';
import { taskHeader } from './task-view.js';

const hints = {
  line: '按位观察数字编码与还原。整网可核对传输时间和在途丢帧。',
  link: '输入一段载荷，核对对端解出的字节。整网也可看 MAC 学习与交换出口。',
  network: '给出路由、TTL 和载荷，观察转发与分片。整网可跟踪 ARP、ICMP 和 RIP 选路。RIP 使用 UDP。',
  transport: '直接输入端口和载荷，检查 UDP 封装与校验，无需建立网络。',
  app: '直接交换 DNS 消息，核对名称、事务 ID 和应答地址。整网还可对照业务交付。',
};
function peerTools(ui, layer) {
  const ids = layers.find(([key]) => key === layer).slice(3);
  return html`<div class="peer-tools">
    <div><strong>测试单层协议</strong><small>${hints[layer]}</small></div>
    ${ids.map(id => html`<button data-peer=${id} ?disabled=${!!ui.session.active}
      @click=${() => openPeer(ui, id)}>${icon('FlaskConical')}${presets[id]}</button>`)}
  </div>`;
}

function decision(ui, e, change) {
  const run = ui.live, d = e.data;
  if (e.kind === 'PROTOCOL_OFF') return details(ui, e);
  const rip = e.kind === 'RIP_RX', entry = rip ? ui.meter.entry ?? 0 : undefined;
  const row = rip ? d.entries[entry] || d.entries[0] : d;
  if (!row) return details(ui, e);
  const call = parts(e, row);
  const { protocol, role, callback, inputs, result, programId } = call;
  const binding = sourceFor(run.project, byId(run.project.nodes, e.nodeId), protocol, role);
  const version = program(run.project.protocols, programId) || byId(run.project.programs, programId);
  return html`<div class="row wrap"><strong>${roleTitle(protocol, role)}</strong><code>${callback}</code>
      <span class="origin-tag">${d.builtin ? '内置处理' : programId === null ? '全局静默' :
        binding.origin + ' · ' + programId}</span></div>
    ${version ? html`<details><summary>本轮源码 · ${version.name} · v${version.revision}</summary>
      <pre>${version.source}</pre></details>` : nothing}
    ${rip ? html`<div class="row wrap">
      ${select('RIP 通告条目', d.entries.indexOf(row), d.entries.map((r, i) => [i, '#' + i + ' · ' + r.prefix]),
        i => change({ selected: e.seq, entry: Number(i) }))}
      <span>通告 ${row.advertised} → 候选 ${row.candidate} 跳</span></div>` : nothing}
    <div class="io-pair">
      <section><h4>输入</h4>${programId === null && !d.builtin ? '静默，未调用程序' : inputRows(inputs)}</section>
      <section><h4>输出</h4>${outputRows(specFor(call).outputs, result)}</section>
    </div>
    ${e.kind === 'SWITCH' ? html`${kv('入端口', d.ingress)}${kv('源 MAC', d.srcMac)}
      ${kv('目的 MAC', d.dstMac)}${switchDiff(run, e)}` : nothing}
    ${captureTools(ui, e, rip ? d.entries.indexOf(row) : undefined)}`;
}

function inspection(ui, scope, change) {
  const run = ui.live, e = scope.event, d = e.data;
  const wire = ['TX', 'RX', 'WIRE_DROP'].includes(e.kind);
  const { tx, end } = wire ? framePair(run, e) : {};
  const call = ['PROTOCOL', 'PROTOCOL_OFF', 'SWITCH', 'RIP_RX'].includes(e.kind);
  return html`<div class="meter-detail scroll" data-observation=${e.seq}>
    <div class="section-title wrap">
      <h3>${e.nodeId || d.linkId}${e.portId ? ' / ' + e.portId : ''} · ${e.kind === 'PROTOCOL' ?
        roleTitle(d.protocol, d.role) : e.kind === 'EXTENSION' ? d.name : labels[e.kind]}</h3>
      <code>${e.tMs} ms</code>
      <button class="text right" @click=${() => ui.seek(e.seq)}>回到事件 #${e.seq}</button>
    </div>
    ${meterChart(ui, scope)}
    ${ui.meter.list ? html`<div class="row wrap">
      ${e.traceId ? html`<button class="text" @click=${() => change({ nodeId: '', trace: e.traceId,
        selected: e.seq, kind: '' })}>${icon('Waypoints', 14)}跨设备追踪 ${e.traceId}</button>` : nothing}</div>` : nothing}
    ${wire ? html`<div class="wire-pair">
      <span>${endpoint(d.from)}<small>${tx ? '#' + tx.seq + ' · ' + tx.tMs + ' ms' : '无可见发送记录'}</small></span>
      ${icon('ArrowRight')}
      <span>${endpoint(d.to)}<small data-arrival>${end ? labels[end.kind] + ' #' + end.seq + ' · ' + end.tMs + ' ms' : '尚无到达记录'}</small></span>
    </div>` : nothing}
    ${ui.meter.list ? html`${call ? decision(ui, e, change) : details(ui, e)}
    <details><summary>原始事件 · ${e.kind}</summary><pre>${JSON.stringify(e, null, 2)}</pre></details>` : nothing}
  </div>`;
}

function list(ui, { rows, event, position, next }, change) {
  const take = 24, start = Math.max(0, Math.min(position - 8, rows.length - take));
  const pick = i => {
    if (!rows[i]) return;
    change({ selected: rows[i].seq });
    document.querySelector('.meter-list [aria-pressed=true]')?.scrollIntoView({ block: 'nearest' });
  };
  return html`<section class="meter-log">
    <div class="row">
      <strong>${position + 1} / ${rows.length}</strong>
      ${button('ChevronUp', '上一条记录', () => pick(position - 1), '', position < 1)}
      ${button('ChevronDown', '下一条记录', () => pick(position + 1), '', position >= rows.length - 1)}
      <button class="text right follow-meter" aria-pressed=${!ui.meter.selected} @click=${() => change({})}>
        ${icon(ui.meter.selected ? 'Pin' : 'Activity', 14)}跟随游标</button>
    </div>
    <div class="meter-list scroll" aria-label="可见事件">
      ${rows.slice(start, start + take).map((e, i) => html`<button aria-pressed=${event === e}
        data-observe=${e.seq} @click=${() => pick(start + i)}>
        <span><code>#${e.seq}</code> ${e.nodeId || '链路'} · ${labels[e.kind]} <small>${e.tMs} ms</small></span>
        <small>${summary(e)}</small></button>`)}
    </div>
    ${next ? html`<button @click=${() => { ui.meter.selected = null; ui.seek(next); }}>定位下次事件</button>` : nothing}
  </section>`;
}

export function layerView(ui) {
  const m = ui.meter, run = ui.live;
  const change = patch => {
    if (patch.selected != null) ui.pause();
    Object.assign(m, { selected: null, entry: 0 }, patch);
    ui.draw();
    document.querySelector('.meter-detail')?.scrollTo(0, 0);
  };
  if (run && m.selected > run.state.seq) m.selected = null;
  const visible = selectedLayers(run?.project ?? ui.data);
  if (!visible.some(([key]) => key === m.layer)) m.layer = visible.at(-1)?.[0] ?? 'line';
  const read = () => m.task ? taskScope(run, { ...m, anchor: m.selected }) :
    m.all ? allMeters(run, m) : meterSlice(run, m);
  let scope = run && read();
  if (scope && m.trace && !scope.traces.includes(m.trace) &&
      !run.events.some(e => e.seq <= run.state.seq && e.traceId === m.trace)) {
    m.trace = m.kind = '';
    scope = read();
  }
  const showLayer = layer => {
    const observed = m.task && scope.meters.find(r => r.layer === layer)?.scope.event;
    change({ layer, kind: '', all: false, task: false,
      ...(observed ? { trace: observed.traceId || '', selected: observed.seq, list: true } : {}) });
  };
  return html`<section class="meter" aria-label="五层观察">
    <nav aria-label="选择层次" class=${run ? 'playing-layers' : ''}
      style=${`grid-template-columns:repeat(${visible.length}, minmax(0,1fr))`}>${visible.map(([key, label, subtitle]) =>
      html`<button data-layer=${key} aria-label=${label} aria-pressed=${!m.all && !m.task && m.layer === key}
        @click=${() => showLayer(key)}>
        <span>${layers.findIndex(([k]) => k === key) + 1}</span><strong>${label}</strong>${run ? nothing : html`<small>${subtitle}</small>`}</button>`)}</nav>
    ${run ? nothing : peerTools(ui, m.layer)}
    ${!run ? html`<div class="empty-center">
      ${icon('Activity', 32)}<h3>整网记录</h3>
      <p>上方可独立测试本层。${ui.data.settings.captureBuiltins ? '完整记录已开启，运行后点播放即可观察所选层。' :
        '本工程未开启完整记录，可在“实验编排”的“时序与故障”中开启后运行。'}</p>
      <div class="row wrap">
        <button class="primary" ?disabled=${!!ui.session.active} @click=${() => ui.openLesson('five-layers')}>回放五层联动记录</button>
        ${ui.data.settings.captureBuiltins ? nothing : html`<button @click=${() => {
          ui.openPlan('clock');
          const settings = document.querySelector('.plan-fields .time-setup');
          if (settings) { settings.open = true; settings.querySelector('summary')?.focus(); }
        }}>配置采集</button>`}
      </div>
    </div>` : html`<div class="meter-filters">
      <button class="toggle-overview" aria-pressed=${!!m.task}
        @click=${() => change({ task: !m.task, all: false, kind: '' })}>${icon('Waypoints', 15)}跟踪任务</button>
      ${run.project.lab ? nothing : html`<button class="toggle-overview" aria-pressed=${m.all}
        @click=${() => change({ all: !m.all, task: false, kind: '' })}>${icon('Activity', 15)}五层同看</button>`}
      <strong>${m.selected ? '已选 #' + m.selected : '随回放更新'}</strong>
      ${select('观察设备', m.nodeId, [['', '全部设备'], ...run.project.nodes.map(n => [n.id, n.id])],
        nodeId => change({ nodeId, kind: '' }))}
      ${m.all || m.task ? nothing : html`${readingControl(ui, scope)}
        <button @click=${() => {
          change({ list: !m.list, kind: '' });
          document.querySelector('.meter-list [aria-pressed=true]')?.scrollIntoView({ block: 'nearest' });
        }}>${icon('List', 15)}${m.list ? '收起事件' : '查看事件'}</button>`}
      ${m.task ? select('跟踪输入', m.trace, [['', '跟随当前任务'], ...scope.traces.map(t =>
        [t, scope.titles.get(t) || t])], trace => change({ trace, kind: '' })) :
        !m.all && !m.list && !m.trace ? nothing : select('跟踪业务', m.trace, [['', '全部业务与控制流'], ...[...new Set([...scope.traces, m.trace].filter(Boolean))]
        .map(t => [t, t])], trace => change({ trace, kind: '' }))}
      ${m.all || m.task || !m.list ? nothing : select('观察类型', m.kind, [['', '全部事件'], ...[...new Set([...scope.types, m.kind].filter(Boolean))]
        .map(k => [k, titles[k] || labels[k] || byKey(run.project, k.slice(4))?.name || k])], kind => change({ kind }))}
      ${!run.result.captureBuiltins ? html`<small>未记录内置处理 · 可在“实验编排”的“时序与故障”打开完整记录重跑</small>` : nothing}
      <label class="seq right">游标
        <input aria-label="事件序号" type="number" min="0" max=${run.events.length}
          .value=${live(String(run.state.seq))} @change=${e => {
            const seq = e.target.valueAsNumber;
            e.target.value = run.state.seq;
            if (Number.isInteger(seq) && seq >= 0 && seq <= run.events.length) {
              m.selected = null;
              ui.seek(seq);
            }
          }}>
        <span>/ ${run.events.length}</span></label>
    </div>
    ${m.task ? taskHeader(ui, scope, change) : nothing}
    ${m.all || m.task ? overview(run, scope.meters, showLayer, ui) : html`<div class=${m.list ? 'meter-grid' : 'meter-grid focused'}>
      ${m.list ? list(ui, scope, change) : nothing}
      ${scope.event ? inspection(ui, scope, change) : html`<div class="empty-center">
        <h3>当前游标内没有匹配记录</h3>
        <p>${scope.next ? '点击下方播放，或定位下次事件。' : '请检查筛选条件、角色是否触发及采集设置。'}</p>
        ${scope.next && !m.list ? html`<button @click=${() => ui.seek(scope.next)}>定位下次事件</button>` : nothing}
      </div>`}
    </div>`}`}
  </section>`;
}
