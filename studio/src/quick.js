import { networkInputIssue } from './network-inputs.js';
import { html, icon, button, field, select, toggle, nothing, toast } from './ui.js';
import { endpoint, sourceKey } from './project.js';
import { broadcast, sources } from './lab-model.js';
import { labels, summary } from './report.js';
import { review } from './editor.js';
import { actionBase, actionForm, actionNames, sendTypes, targets, endId, chooseTarget,
  appendAction, actionEvidence, appendLinkChange, lastTime } from './quick-model.js';

export function currentSequence(ui) {
  return !ui.old && ui.transient?.run === ui.live && ui.transient?.baseKey === ui.draft.key ? ui.transient : null;
}

function base(ui, form = ui.quick) {
  return actionBase(ui.draft.data, form?.restart ? null : currentSequence(ui));
}

function change(ui, values) {
  Object.assign(ui.quick, { error: '' }, values);
  ui.draw();
}

function backToSource(ui) {
  ui.panel = 'right';
  ui.draw();
  document.querySelector('#inspector')?.scrollTo(0, 0);
}

export function stopPicking(ui) {
  if (!ui.quick?.picking) return;
  ui.quick.picking = false;
  backToSource(ui);
}

export function pickDestination(ui, id) {
  const form = ui.quick;
  const options = targets(base(ui), form.from, form.kind).filter(e => e.nodeId === id);
  if (!options.length) return toast('请选择另一台支持此操作的设备', true);
  if (options.length > 1) {
    form.picking = false;
    form.targetNode = id;
    form.to = form.dst = form.targetIp = '';
  } else {
    form.targetNode = '';
    chooseTarget(form, options[0]);
  }
  backToSource(ui);
  document.querySelector('.quick-form select[aria-label="目标设备"]')?.focus();
}

function addToPlan(ui, project, task) {
  ui.edit(p => {
    p.lab = project.lab;
    p.flows = project.flows;
    p.actions = project.actions;
    p.settings = project.settings;
  }, () => {
    const i = project.lab.inputs.findIndex(t => t.id === task.taskId);
    ui.planSelection = task.kind === 'link' ? 'action' + task.index :
      i < 0 ? 'flow' + project.flows.findIndex(t => t.id === task.taskId) : 'native' + i;
    ui.quick = null;
    ui.transient = null;
    ui.openPlan(task.kind === 'link' ? 'clock' : 'flows');
  });
}

async function submit(ui, plan) {
  const form = ui.quick, draft = ui.draft.data;
  if (!form || ui.old || ui.session.active) return;
  try {
    const { project, ...task } = form.kind === 'link' ?
      appendLinkChange(base(ui), form.linkId, form.up, form.tMs, ui.session.budget) :
      appendAction(base(ui), form, ui.session.budget);
    if (plan) return addToPlan(ui, project, task);
    const issue = networkInputIssue(project);
    if (issue) throw issue;
    const unchanged = sourceKey(project) === sourceKey(draft);
    if (!ui.draft.trusted || !unchanged) {
      if (await review(project, ui.run?.project || { programs: [] }, false, true) !== 'trust') return;
      if (ui.draft.data !== draft || form !== ui.quick || ui.old || ui.session.active) return;
      if (unchanged) ui.draft.trusted = true;
    }
    ui.failure = null;
    ui.session.start(project, true);
    if (ui.session.active) ui.pendingTask = { ...task, runId: ui.session.active.runId, baseKey: ui.draft.key,
      count: form.restart ? 1 : (currentSequence(ui)?.count ?? 0) + 1 };
  } catch (e) {
    if (ui.quick === form) change(ui, { error: e.message, errorNode: e.nodeId, errorPort: e.portId });
    else toast(e.message, true);
  }
}

function destination(ui, p, f) {
  if (f.kind === 'bits') return nothing;
  const ends = targets(p, f.from, f.kind);
  const options = f.targetNode ? ends.filter(e => e.nodeId === f.targetNode) : ends;
  const setTarget = key => {
    f.targetNode = '';
    chooseTarget(f, ends.find(e => endId(e) === key));
    if (key === 'broadcast') f.dst = broadcast;
    ui.draw();
  };
  return html`<div>
    <div class="section-title"><strong>${f.targetNode ? f.targetNode + ' · 选择接收端口' : '目标设备'}</strong>
      <button class="text" @click=${() => {
        if (ui.mobile.matches && !f.picking) ui.panel = '';
        change(ui, { picking: !f.picking });
      }} ?disabled=${!ends.length}>${icon('Focus', 15)}${f.picking ? '取消选取' : '在图中选'}</button></div>
    ${select('目标设备', f.dst === broadcast ? 'broadcast' : f.to, [
      ['', f.targetNode ? '请选择端口' : '选择接收设备'], ...options.map(e => [endId(e), endpoint(e)]),
      ...(f.kind === 'ethernet' ? [['broadcast', '广播']] : []),
    ], setTarget, 'full')}
    ${f.targetNode ? html`<button class="text" @click=${() => setTarget('')}>重新选设备</button>` : nothing}
    ${f.kind === 'ethernet' ? field('目的 MAC', f.dst, value => change(ui, { dst: value || '', to: '', targetNode: '' }),
      { placeholder: '选择设备或手动输入' }) : nothing}
    ${f.kind === 'arp' ? field('查询 IPv4 地址', f.targetIp, value => change(ui, { targetIp: value || '', to: '', targetNode: '' })) : nothing}
    ${f.kind === 'udp' && f.to ? html`<small>${p.lab && !p.lab.enabled.includes('ipv4') ? '透明交接' :
      options.find(e => endId(e) === f.to)?.ip || '目标尚未配置 IPv4'}</small>` : nothing}
  </div>`;
}

function content(ui, f, network) {
  if (f.kind === 'arp') return nothing;
  const update = key => v => change(ui, { [key]: v });
  const udp = f.kind === 'udp', frame = f.kind === 'ethernet';
  const port = (key, name) => field(name, f[key], update(key), { min: 1, max: 65535, required: true });
  const changed = [frame ? f.etherType !== '88B5' : f.ttl !== 64, f.df, f.encoding !== 'text'].filter(Boolean).length;
  return html`
    ${udp ? html`<div class="fields">${port('srcPort', '源端口')}${port('dstPort', '目的端口')}</div>` : nothing}
    <label class="field"><span>${f.kind === 'bits' ? '比特内容（十六进制）' : '发送内容'}</span>
      <input aria-label="发送内容" .value=${f.content} maxlength="4500"
        @input=${e => { f.content = e.target.value; }}></label>
    ${f.kind === 'bits' ? nothing : html`<details class="packet-options">
      <summary>报文封装 · ${changed ? '已修改 ' + changed + ' 项' : '自动'}</summary>
      <div class="stack">
        ${select('内容格式', f.encoding, [['text', '文字 · UTF-8'], ['hex', '十六进制字节']], update('encoding'))}
        ${frame ? field('EtherType（十六进制）', f.etherType, v => update('etherType')(v || '')) :
          network ? html`${field('TTL', f.ttl, update('ttl'), { min: 1, max: 255, required: true })}
            ${toggle('禁止分片 DF', f.df, update('df'))}
            <small>按已有配置选路，下一跳由运行结果确定。</small>` : nothing}
        <button class="text" @click=${() => change(ui, { etherType: '88B5', ttl: 64, df: false, encoding: 'text' })}>
          ${icon('RotateCcw', 14)}恢复默认封装</button>
      </div>
    </details>`}
  `;
}

function openForm(ui, node, kind) {
  ui.pause();
  const sequence = base(ui, null);
  const drafts = ui.quick?.from === node.id ? ui.quick.drafts : new Map();
  if (ui.quick?.from === node.id) drafts.set(ui.quick.kind, { ...ui.quick, drafts: undefined });
  const restart = kind && !sendTypes(sequence, node).includes(kind);
  ui.quick = drafts.has(kind) ? { ...drafts.get(kind) } : actionForm(restart ? ui.draft.data : sequence, node, ui.port, kind);
  Object.assign(ui.quick, { drafts, picking: false, error: '' });
  ui.quick.restart = !!restart;
  ui.tool = 'pick';
  ui.wire = null;
  backToSource(ui);
}

export function actionEditor(ui, node) {
  const f = ui.quick, p = base(ui), kinds = sendTypes(ui.draft.data, node);
  const ports = sources(p, f.kind).filter(e => e.nodeId === node.id);
  const busy = !!ui.session.active;
  return html`<section class="quick-form">
    <div class="section-title"><button class="text" @click=${() => { ui.quick = null; ui.draw(); }}>
      ${icon('ArrowLeft')}${node.id}</button><h3>发送数据</h3></div>
    <div class="stack">
      <label class="field">发送类型
        ${select('发送类型', f.kind, kinds.map(id => [id, actionNames[id]]), id => openForm(ui, node, id))}
      </label>
      ${ports.length > 1 ? select('发送端口', f.portId, ports.map(e => [e.portId, endpoint(e)]),
        v => change(ui, { portId: v })) : nothing}
      ${destination(ui, p, f)}
      ${content(ui, f, !p.lab || p.lab.enabled.includes('ipv4'))}
      ${f.error ? html`<p role="alert" class="bad">${f.error}</p>
        ${f.errorNode ? html`<button class="text" @click=${() => { ui.select(f.errorNode); ui.port = f.errorPort; ui.draw(); }}>配置 ${f.errorNode} 端口</button>` : nothing}` : nothing}
      ${!ui.online ? html`<small>离线时可先加入编排。</small>` : nothing}
      ${f.restart ? html`<small>更换实验层将另起一轮，不带入先前的临时动作。</small>` :
        currentSequence(ui) ? html`<small>含前 ${ui.transient.count} 个临时动作。立即发送会从头重算。</small>` : nothing}
      <div class="row">
        <button class="primary grow" ?disabled=${busy || !ui.online || f.picking}
          @click=${() => submit(ui, false)}>${icon('Send', 15)}立即发送</button>
        <button ?disabled=${busy || f.picking} @click=${() => submit(ui, true)}>加入编排</button>
      </div>
    </div>
  </section>`;
}

function result(ui, task) {
  const run = task.run, info = actionEvidence(run, task);
  const follow = e => { ui.seek(e.seq); ui.focusTrace(e.traceId); };
  return html`<div class="quick-result">
    <div class="section-title"><strong>${task.taskId} · ${actionNames[task.kind]}</strong><span>${info.status}</span></div>
    ${info.switches.map(e => html`<button class="row-link" @click=${() => ui.select(e.nodeId)}>
      ${e.nodeId} · ${e.data.outputs?.length ? '转发到 ' + e.data.outputs.join('、') : '未转发'}${icon('ChevronRight', 14)}</button>`)}
    ${[...info.receipts, ...(info.drops ?? [])].map(e => html`<button class="row-link" @click=${() => follow(e)}>
      #${e.seq} · ${e.nodeId || e.data.linkId} · ${e.kind === 'DROP' ? summary(e) : labels[e.kind]} <small>${e.tMs} ms</small></button>`)}
    <div class="row wrap">
      ${info.root ? html`<button @click=${() => ui.openMeter(task.kind === 'arp' ? task.from : task.to || '', 'link', false, info.root.traceId)}>
        ${icon('Waypoints', 15)}${task.kind === 'ethernet' ? '追踪此帧' : '追踪任务'}</button>` : nothing}
      <button class="text" @click=${() => addToPlan(ui, run.project, task)}>加入编排</button>
    </div>
  </div>`;
}

export function deviceActions(ui, node) {
  const task = currentSequence(ui);
  const canSend = !ui.old && sendTypes(ui.draft.data, node).length > 0;
  return html`
    ${task?.from === node.id ? result(ui, task) : nothing}
    <div class="row wrap device-actions">
      ${canSend ? html`<button class="primary" ?disabled=${!!ui.session.active}
        @click=${() => openForm(ui, node)}>${icon('Send', 15)}发送数据</button>` : nothing}
      ${ui.live ? html`<button @click=${() => ui.openMeter(node.id, node.type === 'switch' ? 'link' : 'network')}>
        ${icon('Activity', 15)}查看仪表</button>` : nothing}
    </div>
  `;
}

export function linkActions(ui, link) {
  const f = ui.quick, task = currentSequence(ui), disabled = !!ui.session.active;
  const action = task?.linkId === link.id && task;
  const event = action && action.run.events.find(e => e.seq <= action.run.state.seq && e.kind === 'LINK' &&
    e.data.linkId === link.id && e.tMs === action.startMs && e.data.up === action.up);
  if (f?.linkId !== link.id) return html`
    ${action ? html`<div class="quick-result">
      <strong>${action.startMs} ms · ${action.up ? '恢复' : '断开'}</strong>
      ${event ? html`<button class="text" @click=${() => ui.seek(event.seq)}>定位事件 #${event.seq}</button>` :
        html`<span>${action.run.atEnd ? '未观察到链路变化' : '尚无对应事件'}</span>`}
      <button class="text" ?disabled=${disabled} @click=${() => addToPlan(ui, action.run.project, action)}>加入编排</button>
    </div>` : nothing}
    <button ?disabled=${disabled} @click=${() => {
      ui.pause();
      const p = base(ui, null);
      const last = p.actions.filter(a => a.linkId === link.id && !a.when).sort((a,b) => a.tMs - b.tMs).at(-1);
      ui.quick = { kind: 'link', linkId: link.id, up: !(last?.up ?? link.up), tMs: lastTime(p) + 100 };
      ui.draw();
    }}>${icon('Timer')}模拟故障</button>`;
  return html`<div class="quick-form stack">
    <div class="section-title"><h3>链路通断</h3>${button('X', '取消设置', () => { ui.quick = null; ui.draw(); })}</div>
    <div class="fields">
      ${field('通断时刻', f.tMs, tMs => change(ui, { tMs }), { unit: 'ms', min: 0, max: 90000, required: true })}
      <label class="field">状态${select('链路状态', String(f.up), [['false', '断开'], ['true', '恢复']], v => change(ui, { up: v === 'true' }))}</label>
    </div>
    <small>${!base(ui).lab && !ui.data.flows.length ? '仅测试物理链路。' : ''}立即执行会从起点重算，草稿不变。</small>
    ${f.error ? html`<p role="alert" class="bad">${f.error}</p>` : nothing}
    <div class="row">
      <button class="primary" ?disabled=${disabled || !ui.online} @click=${() => submit(ui, false)}>立即执行</button>
      <button ?disabled=${disabled} @click=${() => submit(ui, true)}>加入编排</button>
    </div>
  </div>`;
}
