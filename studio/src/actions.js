import { importedWorkspace, importWorkspace, workspaceFile } from './workspace-api.js';
import { isWorkspaceFile } from './workspace-model.js';
import { networkInputIssue } from './network-inputs.js';
import { html, icon, detail, showDialog, download, table, confirmAction, toast, nothing } from './ui.js';
import { presets, byId, bound, workspaceProject } from './project.js';
import { Issue, checkDraft, parseJSON, limits } from './contract.js';
import { review, editCode } from './editor.js';
import { configureRoles } from './role-view.js';
import { direct as twoHosts, programmable } from './library.js';
import { labState, locateLibrary, replaceLibrary } from './library-view.js';
import { miniGraph } from './canvas.js';
import { previewPlan, scenarioList, readScenario } from './transport.js';
import { wiring } from './snapshot.js';
import { Replay, verifyAssembly } from './replay.js';
import { verifySources } from './capture.js';
import { installChain } from './chain-view.js';
import { lessonMoment } from './trace.js';
import { lessonLayout, lessons, unpack } from './lessons.js';
import recordings from '../examples/recordings.json' with { type: 'json' };
import synthetic from '../../contracts/v1/examples/run.completed.json' with { type: 'json' };
import materials from '../build/materials.json' with { type: 'json' };

const names = {
  services: 'UDP 与回显', traffic: '混合业务校园网',
  'roles-builtin': '两主机 · 内置处理采集', 'roles-lan': '三主机 · 两种 UDP 接收版本',
  'roles-rip': '零业务 · RIP 路由交换', 'roles-dns': 'DNS · 查询与回程分片',
  twoHosts: '两主机直连', programmable: '全协议校园网',
  lan3: '三主机交换', direct: '双网段直连', campus: '校园网故障切换',
  'campus-reject': '拒绝备用路由', 'lan3-flood': '三主机 · 始终泛洪',
};

const topologies = { twoHosts, ...presets };
const localScenarios = { ...presets, twoHosts, programmable, services: materials.services };

export async function switchTopology(ui) {
  ui.pause();
  const key = await showDialog('换用拓扑', done => html`
    <p class="muted">保留当前协议库，替换设备、连线、单机绑定和实验输入。可用 Ctrl Z 撤销。</p>
    <div class="scenes">${Object.entries(topologies).map(([key, p]) =>
      html`<button aria-label=${names[key]} @click=${() => done(key)}>${miniGraph(p)}
        <strong>${names[key]}</strong><small>${p.nodes.length} 台设备 · ${p.links.length} 条链路</small></button>`)}
    </div>`, (done, back) => html`<button @click=${back}>取消</button>`, 'wide');
  if (!key || ui.session.active) return;
  ui.edit(p => {
    const { protocols, settings, extensions } = p;
    for (const name of Object.keys(p)) delete p[name];
    Object.assign(p, structuredClone(workspaceProject(topologies[key])));
    if (settings.captureInputs === false || settings.captureBuiltins === false) {
      p.settings.captureInputs = !!settings.captureInputs;
      p.settings.captureBuiltins = false;
    }
    if (protocols) p.protocols = protocols;
    if (extensions) p.extensions = extensions;
  }, () => {
    ui.view = 'topology';
    ui.name = names[key];
    ui.challenge = null;
    ui.gallery = null;
    ui.panel = '';
    ui.selected = [];
    ui.link = ui.lesson = null;
    ui.left = 'devices';
    ui.palette = false;
  });
  ui.fit();
}

export async function openRecording(ui, key) {
  if (ui.loading || ui.session.active) return;
  ui.pause();
  ui.loading = true;
  const before = ui.data;
  try {
    const { project, message } = await unpack(recordings[key]);
    if (ui.data !== before) return;
    const loaded = await load(ui, project, key === 'arp' ? 'ARP 正常应答' : 'ARP 静默应答', false, message);
    if (!loaded) return;
    const event = ui.run.events.find(e => e.kind === 'PROTOCOL' && e.data.callback === 'on_request');
    if (event) ui.seek(event.seq);
  } catch (error) { ui.error(error); }
  finally { ui.loading = false; }
}

export async function openLesson(ui, id) {
  if (ui.loading || ui.session.active) return;
  ui.pause();
  ui.loading = true;
  const project = ui.data;
  try {
    const [, , title] = lessons.find(([key]) => key === id);
    const { project: input, message } = await unpack(recordings[id]);
    if (project !== ui.data) return;
    const loaded = await load(ui, input, title, false, message, id);
    if (loaded && id === 'five-layers') ui.openMeter('', 'line', true);
  } catch (error) {
    toast('回放载入失败 · ' + error.message, true);
  } finally {
    ui.loading = false;
  }
}

export async function examples(ui) {
  ui.pause();
  let files = [], message = '';
  if (ui.online && ui.session.build !== 'd1-synthetic') {
    files = await scenarioList().catch(() => { message = '暂时无法读取场景目录，仍可使用本地预设。'; return []; });
  }
  const select = await showDialog('选择实验场景', done => html`<p class="muted">场景可以修改。审阅源码并点击运行后才会执行 Python。</p>
    ${files.length ? html`<h3>本机服务 · ${files.length} 个工程</h3>
      <div class="scenario-list">${files.map(file => html`<button @click=${() => done({ file })}>
        ${icon('FileJson2', 20)}<span>${names[file.file.replace('.project.json', '')] || file.file.replace(/\.project\.json$/, '')}
        <small>${file.file}</small></span>${icon('ChevronRight')}</button>`)}</div>` : nothing}
    <h3>离线预设</h3>
    <div class="scenes">${Object.entries(localScenarios).map(([id, p]) => html`<button @click=${() => done({ id })}>
      ${miniGraph(p)}<strong>${names[id]}</strong><small>${id} · ${p.nodes.length} 台设备</small></button>`)}
    </div>
    ${message ? html`<p class="muted">${message}</p>` : nothing}`,
  (done, back) => html`<button class="push" @click=${() => done({ sample: true })}>${icon('History')}D1 教学回放 · 合成</button>
    <button @click=${back}>取消</button>`, 'wide');
  if (!select) return;
  if (select.sample) return ui.sample();
  try {
    const project = select.file ? await readScenario(select.file.url) : localScenarios[select.id];
    const id = select.file ? select.file.file.replace(/\.project\.json$/, '') : select.id;
    await load(ui, workspaceProject(checkDraft(project)), names[id] || id, !!select.file);
  } catch (err) {
    toast('未载入场景，已保留草稿 · ' + err.message, true);
  }
}

async function importedReplay(ui, project, message) {
  const replay = new Replay(project, message);
  await verifySources(replay.project, replay.result);
  const plan = ui.online ? await previewPlan(project) : null;
  replay.unverified = !verifyAssembly(replay, plan);
  return replay;
}

export async function load(ui, p, name, importing, message = null, lesson = null, current = () => true) {
  checkDraft(p);
  if (ui.session.active) {
    toast('请等待本轮结束或先取消', true);
    return false;
  }
  const replay = !message ? null : importing ? await importedReplay(ui, p, message) : new Replay(p, message);
  if (!current()) return false;
  if (ui.draft.dirty && !await confirmAction('替换未保存的草稿？', '未保存的修改将丢失。可先取消并保存工程。', '替换草稿', true)) return false;
  if (!current()) return false;
  const choice = importing ? await review(p, ui.draft.data, true) : 'draft';
  if (!choice || !current()) return false;
  ui.pause();
  ui.draft.reset(lesson ? lessonLayout(p) : p);
  ui.importedKey = importing && p.lab?.goal ? ui.draft.key : null;
  if (ui.chain) ui.chain.captureOrigin = null;
  ui.documentId++;
  ui.planTab = 'flows';
  ui.selectionPanel = ui.objectQuery = '';
  ui.meter = ui.quick = ui.planSelection = ui.transient = ui.pendingTask = null;
  ui.stepSearch = '';
  ui.study = null;
  ui.challenge = null;
  ui.contrastEdit = ui.comparison = null;
  ui.gallery = null;
  ui.draft.trusted = choice === 'trust';
  ui.name = name;
  ui.lesson = lesson;
  document.querySelector('.left .scroll')?.scrollTo(0, 0);
  ui.palette = !p.nodes.length || !message;
  ui.dock = replay && p.protocols ? 'decision' : 'packet';
  ui.lab = labState();
  ui.extension = null;
  ui.picked = false;
  ui.recordPreview = null;
  ui.editing = false;
  ui.run = replay;
  ui.beforePreview = null;
  ui.runName = name;
  if (lesson) {
    lessonMoment(replay, lesson);
    ui.speed = 0.1;
  }
  ui.old = false;
  ui.failure = null;
  ui.plan = null;
  ui.tool = 'pick';
  ui.wire = null;
  ui.drag = null;
  ui.logs = true;
  ui.panel = '';
  ui.left = 'devices';
  ui.leftMode = 'open';
  ui.view = 'topology';
  ui.selected = [];
  ui.link = null;
  ui.port = '';
  ui.logScroll = ui.fragment = 0;
  ui.filter = { node: '', trace: '', kind: '' };
  ui.changed();
  if (replay?.unverified) ui.showPrevious();
  else ui.fit();
  if (replay && !lesson) toast(replay.result.build === 'd1-synthetic' ? 'D1 合成回放，仅用于教学' : '已打开回放，未执行 Python');
  return true;
}

export async function recordCopy(ui, run) {
  try {
    const workspace = run.request && importedWorkspace(run.project, run.request);
    const current = () => ui.run === run && !!ui.recordPreview && !ui.session.active;
    if (!await load(ui, run.project, ui.runName + ' 副本', true, null, null, current)) return;
    if (workspace) {
      ui.draft.workspace = workspace;
      ui.draft.markSaved();
      ui.draw();
    }
  } catch (error) { toast(error.message, true); }
}

export async function importFile(ui, file) {
  if (!file) return;
  if (ui.session.active) return toast('请等待本轮结束或先取消', true);
  ui.pause();
  const token = ui.pendingImport = Symbol();
  const { data } = ui.draft, { run, documentId } = ui;
  const current = () => token === ui.pendingImport && data === ui.draft.data && documentId === ui.documentId &&
    run === ui.run && !ui.session.active;
  try {
    const max = limits.maxResultBytes + 2 * limits.maxInputBytes + 8192;
    if (file.size > max) throw new Issue('文件过大');
    const input = parseJSON(new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()), max);
    if (!current()) return;
    const name = file.name.replace(/(\.project|\.snapshot|\.replay)?\.json$/i, '');
    if (isWorkspaceFile(input)) {
      await importWorkspace(ui, input, name, current, load, importedReplay);
    } else if (input?.format === 'python-lab-experiment') {
      await installChain(ui, input, name.replace(/\.experiment$/i, ''), current);
    } else if (input?.format === 'python-lab-library' && input.version === 1 && Array.isArray(input.extensions)) {
      await replaceLibrary(ui, input.protocols, input.extensions);
    } else if (input?.format === 'python-lab-protocols') {
      await replaceLibrary(ui, input);
    } else if (input?.format === 'python-lab-replay') {
      if (input.version !== 1 || !input.message) throw new Issue('回放文件版本不符或缺少完整消息');
      const replay = await importedReplay(ui, input.project, input.message);
      if (current()) ui.importRecord(name, replay);
    } else if (input?.type === 'run.completed') {
      if (!ui.draft.data.nodes.length) throw new Issue('原始事件不含工程，请先打开对应的 .project.json 文件');
      const replay = await importedReplay(ui, data, input);
      if (!current()) return;
      const ok = replay.unverified ? await confirmAction('仅回看原始事件？',
        '离线时无法核验自动装配的地址。可只读回看，不能参与对比。连接本机服务后请重新导入。', '只读回看') :
        await confirmAction('将原始事件与当前工程配对？', html`
          <p>已核对设备、报文计划和事件引用。原始事件不含 Python 源码，无法确认是否来自同一份程序。</p>
          <p>请确认工程「${ui.name}」对应运行 <code>${replay.runId}</code>。配对保留草稿和审阅状态，不会执行程序。</p>`, '确认配对');
      if (ok && current()) ui.openReplay(replay, replay.unverified ? '只读回看' : '已配对原始事件');
    } else {
      await load(ui, input, name, true, null, null, current);
    }
  } catch (e) {
    if (current()) ui.error(e);
  }
}

export const sample = ui => load(ui, presets.lan3, '三主机 · 教学回放', false, synthetic);
export async function save(ui, type = 'snapshot') {
  try {
    const draft = ui.draft, current = draft.data, name = ui.name;
    if (current.runtime) {
      const file = await workspaceFile(ui, type, current);
      if (draft !== ui.draft || current !== draft.data) return toast('保存期间草稿已改变，请重新保存');
      download(name + (type === 'wiring' ? '.project.json' : '.snapshot.json'), file);
      if (type !== 'wiring') {
        draft.markSaved();
        ui.draw();
      }
      toast(type === 'wiring' ? '已保存接线工程' : '已保存网络快照及编排');
      return;
    }
    if (type === 'wiring') {
      download(ui.name + '.project.json', wiring(ui.draft.data));
      toast('已保存接线，配置与编排仍在当前草稿中');
      return;
    }
    const p = checkDraft(ui.draft.data);
    download(ui.name + '.snapshot.json', p);
    ui.draft.markSaved();
    ui.draw();
    toast('网络快照已保存，包括配置、程序版本和编排');
  } catch (err) { ui.error(err); }
}

export function saveMenu(ui) {
  const choose = type => {
    document.querySelector('#save-menu').hidePopover();
    save(ui, type);
  };
  return html`<button class="icon-button" title="保存 · Ctrl+S 保存网络快照" aria-label="保存" popovertarget="save-menu">
    ${icon('Save', 17)}</button>
    <div id="save-menu" class="file-menu" popover>
      <button class="row-link" aria-label="保存网络快照" @click=${() => choose('snapshot')}>
        ${icon('Boxes')}<span>保存网络快照<small>接线、配置、版本和编排 · Ctrl+S</small></span></button>
      <button class="row-link" aria-label="保存工程" @click=${() => choose('wiring')}>
        ${icon('Network')}<span>保存工程<small>只保存设备、端口、接线和布局</small></span></button>
    </div>`;
}

export function locate(ui, error, test) {
  if (error.path?.startsWith('/protocols/')) return locateLibrary(ui, error, test);
  ui.showDraft();
  const [, group, index, child, portIndex] = (error.path || '').split('/');
  const p = ui.draft.data;
  const node = group !== 'flows' && (byId(p.nodes, error.nodeId) || (group === 'nodes' ? p.nodes[+index] : null));
  if (node) {
    ui.select(node.id);
    ui.panel = 'right';
    if (child === 'ports') ui.port = node.ports[+portIndex]?.id ?? '';
    if (child === 'protocolRoles') configureRoles(ui, node, portIndex);
    else if (error.programId && error.programId === bound(p, node)?.id) editCode(ui, node.id, false, error);
  } else if (group === 'links' && p.links[+index]) ui.selectLink(p.links[+index].id);
  else {
    if (['flows', 'lab'].includes(group)) ui.openPlan();
    else if (['settings', 'actions'].includes(group)) ui.openPlan('clock');
    else { ui.left = 'devices'; ui.setPanel('left'); }
  }
  ui.draw();
  if (group === 'flows' && p.flows[+index]) {
    const row = document.querySelector(`[data-flow="${+index}"]`);
    row?.closest('details')?.setAttribute('open', '');
    row?.scrollIntoView({ block: 'nearest' });
    const label = { payload: '十六进制载荷', srcPort: '源端口', dstPort: '目的端口' }[portIndex] ?? '业务类型';
    row?.querySelector(`[aria-label="${label}"]`)?.focus();
  }
}

export async function check(ui) {
  ui.pause();
  if (ui.errors.length) {
    const issue = await showDialog('工程检查 · ' + ui.errors.length + ' 项待修正', done => html`
      <div class="scenario-list">${ui.errors.map(e => html`<button @click=${() => done(e)}>
        ${icon('CircleAlert')}<span>${e.message}<small>${e.path}</small></span>${icon('ChevronRight')}</button>`)}</div>`);
    if (issue) locate(ui, issue);
    return;
  }
  const missing = networkInputIssue(ui.draft.data);
  if (missing) return ui.error(missing);
  if (!ui.online || ui.session.build === 'd1-synthetic') {
    return detail('本地检查通过', '已检查 v1 结构、预算、绑定与接线。完整地址装配需要连接支持预检的本机服务。此次未执行 Python。');
  }
  const key = ui.draft.key;
  try {
    const plan = await previewPlan(ui.draft.data);
    if (key !== ui.draft.key) return toast('工程已修改，请重新检查');
    ui.plan = plan;
    ui.draw();
    const ports = Object.entries(plan.nodes).flatMap(([id, n]) => Object.entries(n.ports).map(([port, d]) =>
      [id, port, d.ip == null ? null : d.ip + '/' + d.bits, d.mac, d.gateway, d.mtu, d.linkId, d.up ? '通' : '断']));
    return detail('工程预检通过', html`<p>${Object.keys(plan.nodes).length} 台设备 · ${Object.keys(plan.links).length} 条链路 ·
      ${plan.packets.length} 份原报 · 观察到至少 ${plan.minEndMs} ms</p>
      <p class="muted">以下为旧版服务的预检结果，可能自动补齐空缺地址和网关。预检未执行程序，未改动工程。</p>
      ${plan.warnings.map(w => html`<p class="warning">${w}</p>`)}
      ${table(['设备', '端口', 'IPv4', 'MAC', '网关', 'MTU', '链路', '状态'], ports)}
      ${plan.changes.length ? table(['时刻 ms', '链路', '状态', '代际'],
        plan.changes.map(a => [a.tMs, a.linkId, a.up ? '接通' : '断开', a.epoch])) : nothing}`, 'wide');
  } catch (e) { if (key === ui.draft.key) ui.error(e); }
}

export function help(ui) {
  ui.pause();
  return detail('操作指南', html`<div class="tips">
    <h3>搭网与试发</h3>
    <p>拖入设备或批量添加。按 C，点两台设备并选择端口。点主机，选“发送数据”，在图中选择目标。发送以太网帧不需要 IP。</p>
    <p>用“立即发送”试发，或点“加入编排”留作后续步骤。每次追加动作都从头计算，回放时只读取记录。</p>
    <h3>编排与运行</h3>
    <p>在“实验编排”选择实验目标、输入和时序。只观察 RIP 通告时可以不发业务。点“管理编排”在同一网络保存多种安排。</p>
    <p>在“协议库”重写版本或做单层测试。点设备的“本机协议”选择具体实现。核对代码再运行，陌生 Python 程序可能访问本机文件。</p>
    <h3>观察与对比</h3>
    <p>拖动时间轴或逐步移动，点“仪表查看”跟踪任务。选“协议详情”可核对分片、偏移和校验和。在分片事件上可指定下一轮丢片。</p>
    <p>点“保存实验记录”下载可回放的文件。在“仪表查看”选“实验记录”，勾选两份再对比。只需阅读时，在“更多”导出 PDF。</p>
    <h3>保存与教学</h3>
    <p>保存工程只保留设备和接线。网络快照还包括配置、协议版本和编排。旧工程可直接导入。</p>
    <p>点左上角 NetLab 切换到教学场景。返回后继续原实验。</p>
    <h3>快捷键</h3>
    ${table(['按键', '操作'], [['V / C / F', '选择 / 接线 / 适应画布'], ['Delete / Esc', '删除所选 / 取消操作'],
      ['Ctrl Z / Ctrl Y', '撤销 / 重做'], ['Ctrl S', '保存网络快照'], ['空格 / ← / →', '播放暂停 / 前后单步']])}
    <h3>本机连接</h3><p>${ui.online ? ui.session.build : '当前离线，可编辑、保存和查看教学回放。'}</p>
    <p class="muted">完整计算需要本机仿真服务。按启动提示打开 127.0.0.1 上的页面，默认端口 8792，备用端口可用 serve --port 指定。</p>
    <pre>python -m netsim serve --trusted-local --stack protocols</pre>
  </div>`, 'wide');
}
