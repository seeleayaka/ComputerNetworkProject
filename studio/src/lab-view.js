import { html, button, field, select, optionGroups, toggle, showDialog, nothing, toast } from './ui.js';
import { Issue, limits, parseJSON } from './contract.js';
import { workspacePlans } from './workspace-plans.js';
import { keepWorkspacePlan } from './workspace-model.js';
import { extractPlan } from './snapshot.js';
import { inputKinds } from './scope.js';
import { unboundServices, bindSelectedDefaults } from './project.js';
import { configureRoles } from './role-view.js';
import { hasPlan, participates, addNative, adjustedPlan, broadcast, choices, endpoints, dependencies, inScope, layerNames, layerOf, names, priorPlan, purposes, protocolsAt as available,
  recall, saveScene, setGoal, snapshot, sources } from './lab-model.js';
import { equalJSON } from './report.js';
import { objectiveSummary, objectiveText } from './objective.js';

const options = (label, value, list, change) =>
  html`<label class="field"><span>${label}</span>${select(label, value, list, change)}</label>`;
const number = (label, value, change, min = 0, max = 90000) =>
  field(label, value, change, { min, max, required: true });
const titles = { bits: '比特', ethernet: '以太网帧', ppp: 'PPP 帧', raw: '完整帧字节', arp: 'ARP 查询' };

function keep(p) {
  if (!p.lab && !p.actions.length && !p.flows.length) return;
  if (p.scenes?.some(s => equalJSON(snapshot(p, s.name), s))) return;
  const label = p.lab ? purposes[p.lab.goal] ?? layerNames[p.lab.layer] : '原整网实验';
  let name = label, i = 1;
  while (p.scenes?.some(s => s.name === name)) name = label + ' ' + ++i;
  saveScene(p, name);
}

function reveal(ui, inputs = false) {
  if (!ui.draft.data.nodes.length && !inputs && ui.view === 'topology') {
    ui.left = 'devices';
    ui.palette = true;
    ui.setPanel('left');
  } else ui.openPlan();
}

export function openInputs(ui) {
  if (ui.old) return;
  ui.pause();
  if (!hasPlan(ui.data)) return chooseGoal(ui, { inputs: true });
  reveal(ui, true);
}

export async function chooseGoal(ui, { inputs = false, start = false, suggested = '' } = {}) {
  if (ui.old || ui.session.active) return;
  ui.pause();
  const p = ui.draft.data, prior = priorPlan(p);
  const existing = prior?.goal;
  const blank = !p.lab && !p.flows.length;
  const defaultEnd = ids => Math.min(90000, Math.max(ids.includes('rip') ? 10000 : 3000,
    ...(blank ? p.actions.map(a => a.tMs + 500) : [])));
  const initial = suggested || existing || (p.nodes.length && !p.nodes.some(n => n.type === 'switch') ? 'ethernet' : 'bridge');
  let goal = initial, layer = layerOf(goal);
  let enabled = dependencies(p, goal === existing ? prior.enabled : suggested ? choices(p, goal) : [goal]);
  const defaults = new Set();
  let showAll = false;
  let customEnd = goal === existing, end = customEnd ? prior.endMs : suggested ? Math.max(defaultEnd(enabled), 6000) : defaultEnd(enabled);
  const original = () => start && !ui.errors.length && !p.lab && !!prior && goal === existing &&
    end === prior.endMs && equalJSON(enabled, prior.enabled);
  const selectProtocols = (ids, refresh) => {
    enabled = ids;
    for (const id of defaults) if (!enabled.includes(id)) defaults.delete(id);
    if (!customEnd) end = defaultEnd(ids);
    refresh();
  };
  const set = (id, refresh) => {
    defaults.clear();
    goal = id;
    layer = layerOf(id);
    enabled = dependencies(p, existing === goal ? prior.enabled : [goal]);
    showAll = false;
    customEnd = existing === goal;
    end = customEnd ? prior.endMs : defaultEnd(enabled);
    refresh();
  };
  const picked = await showDialog('设置实验目标', (done, refresh) => {
    const required = dependencies(p, [goal]);
    const unbound = unboundServices(p, enabled);
    const optional = key => available(key).filter(id => !required.includes(id));
    const compatible = id => !p.nodes.length || enabled.includes(id) || (
      id === 'ppp' || id === 'rip' ? p.nodes.some(n => n.ports.some(port => port.medium === 'ppp')) :
      id === 'vlan' || id === 'bridge' ? p.nodes.some(n => n.type === 'switch') : true);
    const allowed = Object.keys(layerNames).slice(0, Object.keys(layerNames).indexOf(layer) + 1).reverse();
    const hidden = allowed.some(key => optional(key).some(id => !compatible(id) || key === layer && !enabled.includes(id)));
    return html`<div class="lab-editor stack">
      ${p.objective ? objectiveSummary(p) : nothing}
      <div class="fields goal-fields">
        ${options('最高层', layer, Object.entries(layerNames), next =>
          set(next === 'link' ? 'bridge' : next === 'network' ? 'ipv4' : available(next)[0], refresh))}
        ${options('测试目标', goal, available(layer).map(id => [id, purposes[id].includes(names[id]) ? purposes[id] : names[id] + ' · ' + purposes[id]]), id => set(id, refresh))}
      </div>
      ${number('截止时间 (ms)', end, v => { end = v; customEnd = true; refresh(); }, 1)}
      <div class="lab-options"><span>必要协议</span><strong>${required.map(id => names[id]).join('、')}</strong></div>
      ${[...unbound].map(([id, devices]) => html`<div class="lab-options">
        <span>${devices.join('、')} 未选程序</span>
        ${toggle('使用标准' + names[id] + '程序', defaults.has(id), checked => {
          if (checked) defaults.add(id); else defaults.delete(id);
        })}
      </div>`)}
      ${unbound.size ? html`<small>留空可稍后在设备上选择版本。地址和接线保持不变。</small>` : nothing}
      ${['application', 'transport', 'network'].includes(layer) && !['arp', 'rip'].includes(goal) ?
        html`<small>未选的下层采用透明交接。要沿设备和线路观察，可选“推荐组合”。</small>` : nothing}
      ${allowed.some(key => available(key).some(id => !required.includes(id))) ?
        html`<div class="section-title"><h3>选配协议</h3>
          <button class="text" @click=${() => selectProtocols(required, refresh)}>仅保留必要协议</button>
          <button class="text" @click=${() => selectProtocols(choices(p, goal), refresh)}>推荐组合</button></div>` : nothing}
      ${allowed.map(key => {
        const list = optional(key).filter(id => showAll || compatible(id) && (key !== layer || enabled.includes(id)));
        if (!list.length) return nothing;
        return html`<div class="lab-options"><span>${layerNames[key]}</span><div class="row wrap">
          ${list.map(id => toggle(names[id], enabled.includes(id), on => {
            selectProtocols(on ? dependencies(p, [...enabled, id]) :
              enabled.filter(v => !dependencies(p, [v]).includes(id)), refresh);
          }))}</div></div>`;
      })}
      ${hidden || showAll ? html`<button class="text" aria-expanded=${showAll} @click=${() => { showAll = !showAll; refresh(); }}>
        ${showAll ? '只看当前任务' : '展开同层及其他可选协议'}</button>` : nothing}
      ${p.lab?.goal === goal && adjustedPlan(p, enabled).changed ?
        html`<small>未选服务的输入和相应故障会随原编排保存为独立编排，可从“管理编排”恢复。</small>` : nothing}
      ${original() ? html`<small>按原目标运行一次会沿用旧规则，可能自动补齐地址、前缀或网关。</small>` : nothing}
      ${goal === 'rip' ? html`<small>RIP 通告使用 UDP 520，仅交换路由时无需添加业务。</small>` : nothing}
      ${!p.lab?.goal && prior && goal === existing ?
        html`<small>根据原编排建议此目标。应用后保留兼容的输入和时序，原编排另存为独立编排。</small>` :
        existing !== goal && (p.lab || p.flows.length) ?
          html`<small>原编排${p.objective ? '和研究重点' : ''}会另存为独立编排。新目标沿用拓扑和协议版本。</small>` : nothing}
      ${blank && p.actions.length ? html`<small>保留已有通断时序，可不添加主动输入。</small>` : nothing}
    </div>`;
  }, (done, back) => html`<button @click=${back}>取消</button>
    ${original() ? html`<button @click=${() => done('original')}>按原目标运行一次</button>` : nothing}
    <button class="primary" @click=${() => done('apply')}>应用目标</button>`);
  if (!picked || p !== ui.draft.data || ui.old || ui.session.active) return;
  if (picked === 'original' && original()) return 'original';
  const changedGoal = p.lab?.goal ? p.lab.goal !== goal : p.lab?.layer !== layerOf(goal);
  const controls = p.runtime?.controls;
  const compatibleControls = controls?.filter(c => c.kind === 'arpClear' ? enabled.includes('arp') :
    c.kind !== 'protocol' || participates({ enabled }, c.protocol));
  const retain = changedGoal || adjustedPlan(p, enabled).changed || compatibleControls?.length !== controls?.length;
  let workspace;
  if (p.runtime && retain) {
    try {
      workspace = keepWorkspacePlan(p, ui.draft.workspace, layerNames[p.lab?.layer] || '原整网实验');
      if ((workspace?.request.snapshot.plans.length || 0) > (ui.session.workspace?.limits.maxPlans ?? 25))
        return toast('编排数量已达上限，请先移除一份', true);
    } catch (e) { return toast(e.message, true); }
  }
  ui.edit(next => {
    if (!next.runtime && (retain || next.lab?.goal !== goal)) keep(next);
    if (controls) {
      if (changedGoal || !compatibleControls.length) delete next.runtime.controls;
      else next.runtime.controls = structuredClone(compatibleControls);
    }
    setGoal(next, goal, enabled, end);
    if (defaults.size) bindSelectedDefaults(next, defaults);
  }, () => {
    if (ui.practice && ui.view === 'topology' && !inputs && !start) {
      ui.left = 'guide';
      ui.setPanel('left');
    } else reveal(ui, inputs);
  }, workspace);
  return ui.draft.data.lab?.goal === goal ? goal : undefined;
}

async function importPlan(ui, file) {
  if (!file || ui.old || ui.session.active) return;
  const project = ui.draft.data;
  try {
    if (file.size > limits.maxInputBytes) throw new Issue('快照超过工程大小限制');
    const parsed = parseJSON(await file.text(), limits.maxInputBytes);
    if (project !== ui.draft.data || ui.old || ui.session.active) return;
    if (parsed?.format !== 'python-lab') throw new Issue('请选择网络快照或旧版工程文件');
    const choices = [['-1', '当前编排'], ...(Array.isArray(parsed.scenes) ?
      parsed.scenes.map((s, i) => [String(i), s?.name]) : [])];
    let index = '-1', name = '导入的编排', error = '';
    const result = await showDialog('从快照导入编排', (done, refresh) => html`<div class="stack">
      <p>${file.name}</p>
      ${options('选择编排', index, choices, v => {
        index = v;
        name = v === '-1' ? '导入的编排' : parsed.scenes[+v]?.name;
        error = '';
        refresh();
      })}
      ${field('另存为', name, v => { name = v; })}
      <small>只添加编排，保留当前的接线、地址和程序。载入时才应用设置。</small>
      ${error ? html`<p class="bad" role="alert">${error}</p>` : nothing}
    </div>`, (done, back, refresh) => html`<button @click=${back}>取消</button>
      <button class="primary" @click=${() => {
        try { done(extractPlan(project, parsed, +index, name)); }
        catch (e) { error = e.message; refresh(); }
      }}>核对并导入</button>`);
    if (result && project === ui.draft.data && !ui.old && !ui.session.active) {
      ui.edit(p => (p.scenes ??= []).push(result));
      toast('已添加到编排列表，尚未载入');
    }
  } catch (e) { toast(e.message, true); }
}

export async function scenes(ui) {
  if (ui.draft.data.runtime || (ui.online && ui.session.workspace)) return workspacePlans(ui, reveal);
  ui.pause();
  const p = ui.draft.data;
  let name = '', error = '';
  const result = await showDialog('管理编排', (done, refresh) => html`<div class="lab-editor stack">
    ${field('编排名称', name, v => { name = v || ''; })}
    <button @click=${() => {
      try { saveScene(structuredClone(p), name); done({ name }); }
      catch (e) { error = e.message; refresh(); }
    }}>保存当前编排</button>
    ${error ? html`<div role="alert" class="bad">${error}</div>` : nothing}
    <small>编排共用同一张网络，随网络快照保存。载入前会保留当前编排。</small>
    ${(p.scenes || []).map((s, i) => html`<div class="row wrap">
      <button class="grow" @click=${() => done({ load: i })} aria-label=${'载入 ' + s.name}>${s.name}</button>
      <small>${s.objective ? objectiveText(s) : layerNames[s.lab?.layer] || '整网'} · ${s.flows.length + (s.lab?.inputs.length || 0)} 项输入 · ${s.actions.length} 项通断</small>
      ${button('Trash2', '移除编排 ' + s.name, () => done({ remove: i }))}
    </div>`)}
  </div>`, (done, back) => html`<input type="file" hidden accept=".json,application/json" aria-label="选择其他快照"
    @change=${e => { if (e.target.files[0]) done({ file: e.target.files[0] }); }}>
    <button class="push" @click=${e => e.currentTarget.previousElementSibling.click()}>从其他快照导入编排</button>
    <button @click=${back}>关闭</button>`);
  if (!result || p !== ui.draft.data) return;
  if (result.file) return importPlan(ui, result.file);
  ui.edit(next => {
    if (result.name) saveScene(next, result.name);
    else if (result.load != null) { keep(next); recall(next, result.load); }
    else next.scenes.splice(result.remove, 1);
  }, () => {
    if (result.load != null) reveal(ui);
    else toast(result.name ? '已保存到当前工程' : '已移除编排，可撤销');
  });
}

export function condition(ui, item, update) {
  if (!ui.data.lab) return nothing;
  const w = item.when, p = ui.data;
  const edit = (key, value) => update(next => {
    if (value) next.when[key] = value;
    else delete next.when[key];
    if (key === 'nodeId') delete next.when.portId;
  });
  const optionsById = list => [['', '任意'], ...list.map(v => [v.id, v.id])];
  const node = p.nodes.find(n => n.id === w?.nodeId);
  const possible = { learn: 'bridge', RIP_RX: 'rip', ROUTE: 'ipv4', SPLIT: 'ipv4' };
  const relevant = ([key]) => key === w?.event || (!possible[key] || inScope(p, possible[key])) &&
    (key !== 'LAB_OUTPUT' || p.lab.inputs.some(t => t.body.kind !== 'arp')) &&
    (key !== 'DELIVER' || p.flows.length) &&
    (key !== 'RX' || p.lab.enabled.some(id => ['ethernet', 'line', 'ppp'].includes(id)));
  const upstream = p.flows.filter(f => f.id !== item.id &&
    ['dns', 'echo', 'extension'].includes(f.traffic?.kind));
  return html`<div class="stack lab-condition">
    ${options('触发方式', w?.event || '', [['', '定时'],
      ...((upstream.length || w?.event === 'reply') ? [['reply', '发起端收到响应']] : []), ['learn', '学到源 MAC'], ['RX', '收到帧'],
      ['LAB_OUTPUT', '本层交付'], ['LINK', '链路变化'], ['ROUTE', '路由更新'], ['RIP_RX', '收到通告'],
      ['SPLIT', '发生分片'], ['DELIVER', '原报交付'], ['DROP', '设备丢弃']].filter(relevant), value => update(next => {
      if (value) {
        next.when = { event: value, nth: 1 };
        if (value === 'reply') next.when.flowId = upstream[0].id;
        if (next.tMs < 0) next.tMs = 0;
      }
      else delete next.when;
    }))}
    ${w ? html`<div class="fields">
      ${number('第几次', w.nth, v => edit('nth', v), 1, 50000)}
      ${w.event === 'reply' ? options('来源业务', w.flowId, upstream.map(f => [f.id, f.id]), v => edit('flowId', v)) :
        w.event !== 'LINK' ? options('触发设备', w.nodeId || '', optionsById(p.nodes), v => edit('nodeId', v)) : nothing}
      ${node ? options('触发端口', w.portId || '', optionsById(node.ports), v => edit('portId', v)) : nothing}
      ${['LINK', 'RX'].includes(w.event) ? options('触发链路', w.linkId || '', optionsById(p.links), v => edit('linkId', v)) : nothing}
    </div>
    ${w.event === 'learn' ? field('匹配源 MAC', w.mac, v => edit('mac', v), { placeholder: '留空匹配任意地址' }) : nothing}` : nothing}
  </div>`;
}

const endpointKey = e => e.nodeId + '/' + e.portId;
const bytes = s => (s || '').replace(/\s/g, '').toLowerCase();
export function taskEditor(item, count, i, title, contents) {
  if (count < 2) return contents;
  const timing = item.when ? '触发后 ' + item.startMs + ' ms' : item.startMs + ' ms';
  return html`<details class="task-editor" ?open=${i === count - 1}>
    <summary><strong>${item.id} · ${title}</strong><small>${timing} · ${item.count} 次</small></summary>
    ${contents}
  </details>`;
}

function inputForm(ui, task, i) {
  const p = ui.data, b = task.body, ends = sources(p, b.kind);
  const update = fn => ui.edit(q => fn(q.lab.inputs[i]));
  const change = key => value => update(next => { next[key] = value; });
  const data = key => value => update(next => {
    if (value == null) delete next.body[key];
    else next.body[key] = value;
    if (key === 'payload' && b.kind === 'ethernet' && b.etherType <= 1500) {
      next.body.etherType = value.length / 2;
    }
  });
  const own = ends.find(e => endpointKey(e) === endpointKey(task));
  const targets = endpoints(p).filter(e => e.mac && e.type !== 'switch' && e.nodeId !== task.nodeId);
  const preset = targets.find(e => e.mac === b.dst) ? b.dst : b.dst === broadcast ? broadcast : '';
  const destination = targets.find(e => e.mac === b.dst)?.nodeId || b.targetIp || (preset === broadcast ? '广播' : '');
  const title = destination ? task.nodeId + ' → ' + destination : task.nodeId + ' · ' + titles[b.kind];
  return taskEditor(task, p.lab.inputs.length, i, title, html`<div class="config stack" data-native=${task.id}>
    <div class="section-title"><strong>${task.id} · ${titles[b.kind]}</strong>
      ${button('Trash2', '删除输入 ' + task.id, () => ui.edit(q => q.lab.inputs.splice(i, 1)))}</div>
    ${options('发送端口', endpointKey(task), [...(!own ? [[endpointKey(task), '端口已失效']] : []),
      ...ends.map(e => [endpointKey(e), e.nodeId + ' · ' + e.portId])], v => update(next => {
      const source = ends.find(e => endpointKey(e) === v);
      if (b.kind === 'ethernet' && own?.mac && b.dst === source?.mac) next.body.dst = own.mac;
      [next.nodeId, next.portId] = v.split('/');
    }))}
    ${b.kind === 'ethernet' ? html`
      ${options('目标设备', preset, optionGroups([['', '手填 MAC'], [broadcast, '广播']],
        targets.map(e => [e.mac, e.nodeId + ' · ' + e.portId])),
        v => { if (v) data('dst')(v); })}
      ${field('目的 MAC', b.dst, data('dst'), { required: true })}
      ${field('源 MAC', b.src, data('src'), { placeholder: own?.mac || '端口地址' })}
      ${options('帧格式', b.etherType <= 1500 ? 'length' : 'type', [['type', 'Ethernet II'], ['length', 'IEEE 802.3']],
        v => data('etherType')(v === 'length' ? b.payload.length / 2 : 0x88b5))}
      ${b.etherType <= 1500 ? html`<small>长度 ${b.etherType} B，按载荷自动计算，不含填充。</small>` :
        field('类型（十六进制）', b.etherType.toString(16).toUpperCase(), v => {
          const type = parseInt((v || '').replace(/^0x/i, ''), 16);
          if (!/^(?:0x)?[0-9a-f]{1,4}$/i.test(v) || type < 1536) return toast('类型范围为 0600 到 FFFF', true);
          data('etherType')(type);
        }, { required: true })}` : nothing}
    ${b.kind === 'arp' ? field('目标 IPv4', b.targetIp, data('targetIp'), { required: true }) :
      b.kind === 'raw' ? field('完整帧（十六进制）', b.raw, v => data('raw')(bytes(v)), { required: true }) :
      b.kind === 'bits' ? html`
        ${field('比特序列', b.payload.match(/../g).map(x => parseInt(x, 16).toString(2).padStart(8, '0')).join(' '), v => {
          const bits = bytes(v);
          if (!/^([01]{8})+$/.test(bits)) return toast('按 8 位一组输入 0 和 1', true);
          data('payload')(bits.match(/.{8}/g).map(x => parseInt(x, 2).toString(16).padStart(2, '0')).join(''));
        })}
        ${field('直接输入样值（十六进制）', b.levels, v => data('levels')(bytes(v) || null), { placeholder: '留空调用编码器' })}` :
      field('载荷（十六进制）', b.payload, v => data('payload')(bytes(v)))}
    ${condition(ui, task, update)}
    <div class="fields">
      ${number(task.when ? '延时 (ms)' : '起点 (ms)', task.startMs, change('startMs'))}
      ${number('次数', task.count, change('count'), 1, 60)}
      ${number('间隔 (ms)', task.intervalMs, change('intervalMs'), 1)}
    </div>
  </div>`);
}

export function labInputs(ui) {
  const p = ui.data, { lab } = p;
  if (!lab) return nothing;
  const { kinds, primary } = inputKinds(p);
  const secondary = kinds.filter(k => k !== primary);
  const add = kind => html`<button class="full" @click=${() => ui.edit(q => addNative(q, kind))}>添加${titles[kind]}</button>`;
  const switches = p.nodes.filter(n => n.type === 'switch');
  return html`<section class="native-inputs">
    <div class="section-title"><h3>${layerNames[lab.layer]}</h3>
      ${button('Settings2', '设置实验目标', () => chooseGoal(ui))}</div>
    <p>${purposes[lab.goal] || '本层输入'}</p>
    <div class="stack">
      <small>${lab.enabled.map(k => names[k]).join('、')}</small>
      ${number('截止时间 (ms)', lab.endMs, v => ui.edit(q => { q.lab.endMs = v; }), 1)}
      ${lab.goal === 'vlan' ? switches.length ? switches.map(n => html`<button @click=${() => configureRoles(ui, n, 'vlan')}>
        配置 ${n.id} 的 VLAN${n.vlan ? '' : '（未启用）'}</button>`) : html`<small>请先添加交换机。</small>` : nothing}
      ${kinds.includes(primary) ? add(primary) : nothing}
      ${secondary.length ? html`<details class="secondary-inputs"><summary>其他端口输入</summary>
        ${secondary.map(add)}</details>` : nothing}
    </div>
    ${lab.goal === 'rip' ? html`<p class="muted">${p.nodes.filter(n => n.type === 'router').length < 2 ?
      '用 PPP 连接两台路由器即可观察路由通告，无需主机或主动输入。' :
      '路由器会自动通告。可直接运行，或在“实验编排”的“时序与故障”中设置断链和恢复。'}</p>` :
      !lab.inputs.length && !p.flows.length ? html`<p class="muted">主动输入可留空。只观察链路通断时，在“实验编排”的“时序与故障”中添加动作即可。</p>` : nothing}
    ${lab.inputs.map((task, i) => inputForm(ui, task, i))}
  </section>`;
}
