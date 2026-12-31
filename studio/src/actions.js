import { html, icon, detail, showDialog, download, table, confirmAction, toast, nothing } from './ui.js';
import { presets, byId, bound, workspaceProject } from './project.js';
import { Issue, checkDraft, parseJSON, limits } from './contract.js';
import { review, editCode } from './editor.js';
import { configureRoles } from './role-view.js';
import { direct as twoHosts, programmable } from './library.js';
import { labState, locateLibrary, replaceLibrary } from './library-view.js';
import { miniGraph } from './canvas.js';
import { previewPlan, scenarioList, readScenario, challengeRequest } from './transport.js';
import { packetsCSV } from './report.js';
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
  let files = [], challenges = [], message = '';
  if (ui.online && ui.session.build !== 'd1-synthetic') {
    [files, challenges] = await Promise.all([
      scenarioList().catch(() => { message = '暂时无法读取场景目录，仍可使用本地预设。'; return []; }),
      challengeRequest().catch(() => []),
    ]);
  }
  const select = await showDialog('选择实验场景', done => html`<p class="muted">场景可以修改。审阅源码并点击运行后才会执行 Python。</p>
    ${challenges.length ? html`<h3>故障排查</h3>
      <div class="challenge-list">${challenges.map(c => html`<button data-challenge=${c.id}
        @click=${() => done({ challenge: c.id })}>
        <small>${c.level}</small><strong>${c.name}</strong>${icon('ChevronRight')}</button>`)}</div>` : nothing}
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
    if (select.challenge) {
      const { data } = ui.draft;
      const current = () => data === ui.draft.data && !ui.session.active;
      const { id, name, level, hints, summary, project } = await challengeRequest(select.challenge);
      if (id !== select.challenge || !Array.isArray(hints) || hints.length !== 3) throw new Issue('挑战格式不兼容');
      if (!await load(ui, workspaceProject(checkDraft(project)), name, true, null, null, current)) return;
      ui.challenge = { id, name, level, hints, summary, revealed: 0, documentId: ui.documentId };
      ui.collapsed = false;
      if (ui.mobile.matches) ui.panel = 'left';
      ui.draw();
      ui.fit();
      return;
    }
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
  ui.documentId++;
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

export async function importFile(ui, file) {
  if (!file) return;
  if (ui.session.active) return toast('请等待本轮结束或先取消', true);
  ui.pause();
  const token = ui.pendingImport = Symbol();
  const { data } = ui.draft, { run, documentId } = ui;
  const current = () => token === ui.pendingImport && data === ui.draft.data && documentId === ui.documentId &&
    run === ui.run && !ui.session.active;
  try {
    const max = limits.maxResultBytes + limits.maxInputBytes + 4096;
    if (file.size > max) throw new Issue('文件过大');
    const input = parseJSON(new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()), max);
    if (!current()) return;
    const name = file.name.replace(/(\.project|\.replay)?\.json$/i, '');
    if (input?.format === 'python-lab-experiment') {
      await installChain(ui, input, name.replace(/\.experiment$/i, ''), current);
    } else if (input?.format === 'python-lab-library' && input.version === 1 && Array.isArray(input.extensions)) {
      await replaceLibrary(ui, input.protocols, input.extensions);
    } else if (input?.format === 'python-lab-protocols') {
      await replaceLibrary(ui, input);
    } else if (input?.format === 'python-lab-replay') {
      if (input.version !== 1 || !input.message) throw new Issue('回放文件版本不符或缺少完整消息');
      await load(ui, input.project, name, true, input.message, null, current);
    } else if (input?.type === 'run.completed') {
      if (!ui.draft.data.nodes.length) throw new Issue('原始事件不含工程，请先打开对应的 .project.json 文件');
      const replay = await importedReplay(ui, data, input);
      if (!current()) return;
      const ok = replay.unverified ? await confirmAction('仅回看原始事件？',
        '离线时无法核验自动装配的地址。可只读回看，不能固定为基线。连接本机服务后请重新导入。', '只读回看') :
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
export function save(ui) {
  try {
    checkDraft(ui.draft.data);
    download(ui.name + '.project.json', ui.draft.data);
    ui.draft.saved = JSON.stringify(ui.draft.data);
    ui.draft.update();
    ui.draw();
    toast('已导出工程，包括布局、参数和 Python 版本');
  } catch (err) { ui.error(err); }
}

export function exportsDialog(ui) {
  ui.pause();
  const run = ui.run;
  if (!run || run.unverified) return;
  const name = (ui.runName || ui.name) + '-' + run.runId;
  // An annotation may be added after a run. Never copy a changed draft into
  // a past recording, or mutate the frozen input used for verification.
  const annotated = { ...run.project };
  if (!ui.stale && !ui.old) {
    if (ui.data.objective) annotated.objective = ui.data.objective;
    else delete annotated.objective;
  }
  const options = [
    ['工程与回放', '可重新导入，含本轮源码、版本和完整事件', 'replay.json',
      { format: 'python-lab-replay', version: 1, project: annotated, message: run.message }],
    ['本轮输入', '运行时冻结的 v1 工程', 'project.json', run.project],
    ['原始事件', '供 python -m netsim report 或 compare 复核', 'result.json', run.message],
    ['逐包 CSV', '每个原报一行，时间单位为 ms', 'packets.csv', '\uFEFF' + packetsCSV(run.result)],
  ];
  return showDialog('导出整轮记录', done => html`<p class="mono">${run.runId}</p>
    <p class="muted">${run.result.build} · 包含终点数据，与当前游标无关。</p>
    <div class="scenario-list">${options.map(([title, hint, ext, body]) => html`<button @click=${() => {
      download(name + '.' + ext, body, ext.endsWith('csv') ? 'text/csv' : 'application/json');
      done();
    }}>${icon('Download')}<span>${title}<small>${hint}</small></span></button>`)}</div>`);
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
    ui.left = group === 'flows' ? 'flows' : ['settings', 'actions'].includes(group) ? 'clock' : 'devices';
    ui.setPanel('left');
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
      <p class="muted">以下是零点前的装配结果。预检未执行程序，未改动工程。</p>
      ${plan.warnings.map(w => html`<p class="warning">${w}</p>`)}
      ${table(['设备', '端口', 'IPv4', 'MAC', '网关', 'MTU', '链路', '状态'], ports)}
      ${plan.changes.length ? table(['时刻 ms', '链路', '状态', '代际'],
        plan.changes.map(a => [a.tMs, a.linkId, a.up ? '接通' : '断开', a.epoch])) : nothing}`, 'wide');
  } catch (e) { if (key === ui.draft.key) ui.error(e); }
}

export function help(ui) {
  ui.pause();
  return detail('操作指南', html`<div class="tips">
    <h3>查看示例回放</h3>
    <p>左侧“打开示例回放”列出五份校园网记录，选择后会打开整份示例。要保留自己搭的网络，请选择左栏的“改一个参数”。</p>
    <h3>在当前工程对比参数</h3>
    <p>点“实验”里的“对比参数”，选择变量、取值和预期，按组运行。只想试一次改动时，直接从左栏选“改一个参数”。</p>
    <p>先运行并固定基线，也可导入核验过的回放。选择左侧对照项，核对目标与改前、改后值后点“应用对照”。只改一项，不会自动运行。</p>
    <p>比较程序前，先在协议库或设备的“绑定版本”里准备两个版本，用同一组源码做两轮实验。离线时无法核验的自动地址只能回看，连接本机服务后请重新导入。</p>
    <p>切换程序或角色后需重新审阅。运行成功后点“对比两次结果”，按业务流与原报序号查看差异。试另一项前点“返回基线”，或按 Ctrl Z 撤销。跨工程比较需要单独确认。</p>
    <h3>搭建网络</h3>
    <p>拖入或批量添加设备。按 C，依次点两台设备并选择兼容端口。也可在右侧属性面板点“连接此口”。按住 Shift 多选，拖动空白处平移。</p>
    <p>点击“实验输入”先选目标，再按需添加比特、帧或协议任务。只观察路由通告或定时通断时，主动输入可留空。在“时序”配置预热和故障。选择设备可修改端口或创建 Python 副本。选择链路可分别设置两个方向的 MTU。</p>
    <p>预检只做地址和计划检查。确认信任后，再点运行。本地程序拥有当前用户权限，请勿执行不明源码。</p>
    <h3>试验协议</h3>
    <p>在“协议库”载入 ARP 示例库。选发起端，修改 target_ip，审阅后点“试运行”。独立回调不发帧，也不会替换整网回放。</p>
    <p>点“换用拓扑”选择两主机直连。整网运行后，在“协议决策”按事件查看应答。选用 quiet-v1 再次运行，比较超时和最终判失时刻。</p>
    <p>“导出协议库”保存角色、程序和自定义协议。点击工程名下方的文字可标注研究层与问题。保存工程会同时保留标注、拓扑、输入和协议库。</p>
    <h3>逐层试验</h3>
    <p>点“实验”选择“测试单层协议”，选层次和协议。审阅源码后点“运行测试”，无需建网。需查看每次调用或修改预期时点“编辑步骤”。</p>
    <p>拓扑中选设备，点“本机协议”可单独指定角色版本、关闭或恢复继承。要看整网的内置处理，在“时序”中打开完整记录后运行，再按层、设备和业务查看实际调用。</p>
    <h3>追踪原报</h3>
    <p>计算完成后用左右键逐条移动，或拖动到某毫秒的最后一条事件。事件序号栏可直接跳转。下方筛选只改变列表。</p>
    <p>打开协议详情，选择 SPLIT 查看偏移和校验和。可指定下一轮丢片，重跑后核对 WIRE_DROP 和重组超时。局部丢弃和最终判失时刻不同。</p>
    <p>只有当前配置的回放已走到分片事件，才能从左侧选“丢弃第 2 片”。可选目标由实际的流、原报序号与出口决定。</p>
    <h3>快捷键</h3>
    ${table(['按键', '操作'], [['V / C / F', '选择 / 接线 / 适应画布'], ['Delete / Esc', '删除所选 / 取消操作'],
      ['Ctrl Z / Ctrl Y', '撤销 / 重做'], ['Ctrl S', '保存工程'], ['空格 / ← / →', '播放暂停 / 前后单步']])}
    <h3>本机连接</h3><p>${ui.online ? ui.session.build : '当前离线，可编辑、保存和查看教学回放。'}</p>
    <p class="muted">完整计算需要本机仿真服务。按启动提示打开 127.0.0.1 上的页面，默认端口 8792，备用端口可用 serve --port 指定。</p>
    <pre>python -m netsim serve --trusted-local --stack protocols</pre>
  </div>`, 'wide');
}
