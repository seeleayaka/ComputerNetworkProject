import { importedWorkspace, importWorkspace, supportsWorkspace, workspaceFile } from './workspace-api.js';
import { isWorkspaceFile } from './workspace-model.js';
import { networkInputIssue } from './network-inputs.js';
import { html, icon, detail, showDialog, download, table, confirmAction, toast, nothing } from './ui.js';
import { presets, byId, bound, workspaceProject } from './project.js';
import { Issue, checkDraft } from './contract.js';
import { describe, documentName, indexFiles, readDocument } from './file-import.js';
import { review, editCode } from './editor.js';
import { configureRoles } from './role-view.js';
import { categories, fileKind } from './file-directory.js';
import { labState, locateLibrary, replaceLibrary } from './library-view.js';
import { chooseTestNetwork } from './file-picker.js';
import { previewPlan, readScenario } from './transport.js';
import { Replay, verifyAssembly } from './replay.js';
import { verifySources } from './capture.js';
import { installChain } from './chain-view.js';
import { lessonMoment } from './trace.js';
import { lessonLayout, lessons, syntheticTitle, unpack } from './lessons.js';
import recordings from '../examples/recordings.json' with { type: 'json' };
import synthetic from '../../contracts/v1/examples/run.completed.json' with { type: 'json' };

export async function switchTestNetwork(ui) {
  ui.pause();
  const item = await chooseTestNetwork();
  if (!item || ui.session.active) return;
  ui.edit(p => {
    const { protocols, settings, extensions } = p;
    for (const name of Object.keys(p)) delete p[name];
    Object.assign(p, structuredClone(workspaceProject(item.project)));
    if (settings.captureInputs === false || settings.captureBuiltins === false) {
      p.settings.captureInputs = !!settings.captureInputs;
      p.settings.captureBuiltins = false;
    }
    if (protocols) p.protocols = protocols;
    if (extensions) p.extensions = extensions;
  }, () => {
    ui.view = 'topology';
    if (!ui.draft.customName) ui.draft.name = item.name;
    ui.challenge = null;
    ui.directory.current = null;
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
    toast('实验记录载入失败 · ' + error.message, true);
  } finally {
    ui.loading = false;
  }
}

async function openProject(ui, project, kind, name, current, importing) {
  checkDraft(project);
  if (await supportsWorkspace(ui)) {
    const file = kind === 'topology' ? await workspaceFile(ui, 'wiring', project) : project;
    if (current()) return importWorkspace(ui, file, name, current, load, importedReplay, importing);
  } else if (current() && await load(ui, project, name, importing, null, null, current)) return project;
}

export async function openFile(ui, item) {
  if (ui.session.active) return;
  if (item.file || item.local || item.read) return importFile(ui, item.local, item);
  ui.pause();
  const token = ui.pendingImport = Symbol();
  const current = ui.draft.data, doc = ui.documentId;
  const valid = () => token === ui.pendingImport && current === ui.draft.data && doc === ui.documentId && !ui.session.active;
  try {
    const project = item.project ?? await readScenario(item.remote.url);
    if (!valid()) return;
    if (await openProject(ui, workspaceProject(checkDraft(project)), item.kind, item.name, valid, !!item.remote)) {
      ui.directory.current = item.source ?? item;
      ui.draw();
    }
  } catch (err) {
    if (valid()) toast('未载入' + categories[item.kind][0] + '，已保留草稿 · ' + err.message, true);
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
  if (ui.draft.dirty && !await confirmAction('替换未保存的草稿？', '未保存的修改将丢失。可先取消并保存网络快照。', '替换草稿', true)) return false;
  if (!current()) return false;
  const choice = importing ? await review(p, ui.draft.data, true) : 'draft';
  if (!choice || !current()) return false;
  ui.pause();
  ui.draft.reset(lesson ? lessonLayout(p) : p, name, !!importing);
  ui.renaming = false;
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
  ui.directory.current = null;
  ui.draft.trusted = choice === 'trust';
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
  ui.practiceRun = null;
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
  ui.left = ui.practice ? 'guide' : 'devices';
  ui.leftCollapsed = false;
  ui.view = 'topology';
  ui.selected = [];
  ui.link = null;
  ui.port = '';
  ui.logScroll = ui.fragment = 0;
  ui.filter = { node: '', trace: '', kind: '' };
  ui.changed();
  if (replay?.unverified) ui.showPrevious();
  else ui.fit();
  if (replay && !lesson) toast(replay.result.build === 'd1-synthetic' ? '已打开合成记录，非实测' : '已打开实验记录，未执行 Python');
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

export async function addFiles(ui, files) {
  if (files.length < 2) return importFile(ui, files[0]);
  const dir = ui.directory;
  if (dir.batch || ui.session.active) return;
  ui.pause();
  ui.left = 'files';
  ui.setPanel('left');
  const progress = dir.batch = { done: 0, total: files.length };
  dir.summary = null;
  ui.draw();
  try {
    dir.summary = await indexFiles(dir, files, progress, () => ui.draw(), ui.archive);
  } catch (error) { ui.error(error); }
  finally {
    dir.batch = null;
    ui.draw();
  }
}

export async function importFile(ui, file, stored) {
  if (!file && !stored) return;
  if (ui.session.active) return toast('请等待本轮结束或先取消', true);
  ui.pause();
  const token = ui.pendingImport = Symbol();
  const { data } = ui.draft, { run, documentId } = ui;
  const current = () => token === ui.pendingImport && data === ui.draft.data && documentId === ui.documentId &&
    run === ui.run && !ui.session.active;
  try {
    if (stored?.read) file = await stored.read();
    const input = stored?.file ?? await readDocument(file);
    if (!current()) return;
    if (stored?.read && describe(file, input).kind !== stored.kind)
      throw new Issue('文件内容与所在分类不符，请移至对应的子文件夹后刷新目录');
    const name = stored?.name ?? documentName(file);
    const source = stored ?? { filename: file.name, document: input };
    const remember = async document => {
      if (!document) return;
      const kind = stored?.kind ?? fileKind(document, file.name);
      const opened = ui.documentId;
      const entry = stored ?? await ui.archive.save(kind, file.name, document);
      if (opened !== ui.documentId || token !== ui.pendingImport) return;
      ui.directory.current = entry ?? ui.directory.remember(kind, name, document, file.name);
      if (!stored) ui.directory.reveal(kind);
      if (!ui.practice) ui.left = 'files';
      ui.draw();
    };
    if (isWorkspaceFile(input)) {
      await remember(await importWorkspace(ui, input, name, current, load, importedReplay, true, source));
    } else if (input?.format === 'python-lab-experiment') {
      await installChain(ui, input, name.replace(/\.experiment$/i, ''), current);
    } else if (input?.format === 'python-lab-library' && input.version === 1 && Array.isArray(input.extensions)) {
      await replaceLibrary(ui, input.protocols, input.extensions);
    } else if (input?.format === 'python-lab-protocols') {
      await replaceLibrary(ui, input);
    } else if (input?.format === 'python-lab-replay') {
      if (input.version !== 1 || !input.message) throw new Issue('实验记录版本不符或缺少完整消息');
      const replay = await importedReplay(ui, input.project, input.message);
      replay.legacyImport = true;
      if (current()) await ui.importRecord(name, replay, source);
    } else if (input?.type === 'run.completed') {
      if (!ui.draft.data.nodes.length) throw new Issue('原始事件不含网络配置，请先打开对应的网络快照');
      const replay = await importedReplay(ui, data, input);
      if (!current()) return;
      const ok = replay.unverified ? await confirmAction('仅回看原始事件？',
        '离线时无法核验自动装配的地址。可只读回看，不能参与对比。连接本机服务后请重新导入。', '只读回看') :
        await confirmAction('将原始事件与当前工程配对？', html`
          <p>已核对设备、报文计划和事件引用。原始事件不含 Python 源码，无法确认是否来自同一份程序。</p>
          <p>请确认工程「${ui.name}」对应运行 <code>${replay.runId}</code>。配对保留草稿和审阅状态，不会执行程序。</p>`, '确认配对');
      if (ok && current()) {
        replay.manuallyPaired = true;
        ui.openReplay(replay, replay.unverified ? '只读回看' : '已配对原始事件');
      }
    } else {
      checkDraft(input);
      const kind = stored?.kind ?? fileKind(input, file.name);
      await remember(await openProject(ui, input, kind, name, current, true));
    }
  } catch (e) {
    if (current()) ui.error(e);
  }
}

export const sample = ui => load(ui, presets.lan3, syntheticTitle, false, synthetic);
export async function save(ui, type = 'snapshot') {
  try {
    const draft = ui.draft, current = draft.data, name = ui.name;
    const wiringOnly = type === 'wiring';
    const file = await workspaceFile(ui, type, current);
    if (draft !== ui.draft || current !== draft.data || name !== ui.name)
      return toast('保存期间草稿已改变，请重新保存');
    const suffix = file.format === 'netlab-topology' ? '.topology.json' : '.project.json';
    const filename = name + (wiringOnly ? suffix : '.snapshot.json');
    const kind = wiringOnly ? 'topology' : 'snapshot';
    const entry = await ui.archive.save(kind, filename, file);
    const onDisk = entry?.key.startsWith('disk/');
    if (!onDisk) download(filename, file);
    if (draft !== ui.draft || current !== draft.data || name !== ui.name)
      return toast('已保存修改前的版本，当前草稿仍需保存');
    ui.directory.current = entry ?? ui.directory.remember(kind, name, file, filename);
    ui.directory.reveal(kind);
    draft.markSaved(type);
    ui.draw();
    const result = wiringOnly ? '已保存网络拓扑，配置和编排仅保留在当前草稿' : '网络快照已保存，包括配置、程序版本和编排';
    toast(onDisk ? '已存入本地文件夹 · ' + entry.filename : ui.archive.root ? '文件夹不可用，已改为下载' : result);
  } catch (err) { ui.error(err); }
}

export function saveMenu(ui) {
  const choose = type => {
    document.querySelector('#save-menu').hidePopover();
    save(ui, type);
  };
  return html`<button class="icon-button" title="保存网络拓扑或网络快照 · Ctrl+S 保存快照" aria-label="保存" popovertarget="save-menu">
    ${icon('Save', 17)}</button>
    <div id="save-menu" class="file-menu" popover>
      <button class="row-link" aria-label="保存网络快照" @click=${() => choose('snapshot')}>
        ${icon('Boxes')}<span>保存网络快照<small>拓扑、配置、协议和编排 · Ctrl+S</small></span></button>
      <button class="row-link" aria-label="保存网络拓扑" @click=${() => choose('wiring')}>
        ${icon('Network')}<span>保存网络拓扑<small>仅设备、端口、接线和布局</small></span></button>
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
    <p>点“保存实验记录”保留本轮回放。在“仪表查看”选“实验记录”，勾选两份再对比。“导出报告”生成 PDF，有“更多”时从菜单中选择。</p>
    <h3>保存与教学</h3>
    <p>点顶栏的保存按钮。选“保存网络拓扑”只保留设备、端口、接线和布局。选“保存网络快照”还会保留配置、协议版本和编排。</p>
    <p>点顶栏的文件夹导入网络拓扑、网络快照或实验记录。旧工程也能导入。</p>
    <p>在左侧“实验目录”打开已存文件或内置示例。点“本地文件夹”可关联本机目录，重开后按提示重新授权。空画布的“快速选择”可按列表或缩略图选择拓扑、快照。</p>
    <p>点左上角 NetLab 切换到教学实验。返回后继续原实验。</p>
    <h3>快捷键</h3>
    ${table(['按键', '操作'], [['V / C / F', '选择 / 接线 / 适应画布'], ['Delete / Esc', '删除所选 / 取消操作'],
      ['Ctrl Z / Ctrl Y', '撤销 / 重做'], ['Ctrl S', '保存网络快照'], ['空格 / ← / →', '播放暂停 / 前后单步']])}
    <h3>本机连接</h3><p>${ui.online ? ui.session.build : '当前离线，可编辑、保存和回放示例记录。'}</p>
    <p>Windows 运行包请完整解压，双击 NetworkLab.exe。运行时保留服务窗口，离线时可点左下角的断线图标重连。</p>
    <details><summary>从源码启动</summary><pre>python -m netsim serve --trusted-local --stack protocols</pre>
      <p>按启动提示打开 127.0.0.1 上的地址。默认端口 8792，可用 serve --port 指定。</p></details>
  </div>`, 'wide');
}
