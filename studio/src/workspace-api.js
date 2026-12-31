import { Issue, checkDraft, checkMessage } from './contract.js';
import { equalJSON } from './report.js';
import { editableSchedule, splitWorkspace, verifyPrepared } from './workspace-model.js';
import { wiring } from './snapshot.js';
import { workspaceAPI } from './transport.js';
import { html, select, showDialog, toast } from './ui.js';

// Wait for the current connection's catalog even on an immediate Ctrl+S.
// On an older service the legacy editor and its offline files still work.
export async function supportsWorkspace(ui) {
  if (!ui.online || ui.session.build === 'd1-synthetic') return false;
  if (!ui.session.workspace) await ui.session.capabilities();
  return !!ui.session.workspace && ui.online;
}

export async function requireWorkspace(ui) {
  if (!ui.online) throw new Issue('请连接支持 v2 的本机服务，原草稿仍可编辑');
  if (!await supportsWorkspace(ui)) throw new Issue('当前本机服务没有提供新版接口。请从联调版打开此文件。');
}

export async function runWorkspace(ui, project, current = () => true) {
  if (!project.runtime) {
    ui.session.start(project, true);
    return true;
  }
  if (ui.preparing) return false;
  const draft = ui.draft, base = draft.data, generation = ui.session.generation;
  ui.preparing = true;
  try {
    await requireWorkspace(ui);
    const request = splitWorkspace(project, draft.workspace);
    const prepared = await workspaceAPI('prepare', request);
    if (draft !== ui.draft || base !== draft.data || !current() || ui.old ||
        generation !== ui.session.generation || ui.session.active) return false;
    const input = verifyPrepared(project, prepared);
    ui.session.start(input, true);
    if (ui.session.active) ui.session.active.prepared = {
      request, inputDigest: prepared.inputDigest, draftKey: draft.key,
    };
    return true;
  } finally { ui.preparing = false; }
}

async function selectPlan(opened) {
  const plans = opened.snapshot.plans || [];
  if (plans.length < 2) return plans[0]?.id;
  let selected = plans[0].id;
  return showDialog('选择要打开的编排', html`<div class="stack">
    ${select('选择编排', selected, plans.map(p => [p.id, p.name + ' · ' + p.id]), id => { selected = id; })}
    <small>所有编排保留在同一份快照内。打开后可在实验编排中切换。</small>
  </div>`, (done, back) => html`<button @click=${back}>取消</button>
    <button class="primary" @click=${() => done(selected)}>打开编排</button>`);
}

// Read-only ingestion never authorizes or submits an execution. For offline
// records expose raw, schema-checked events without inventing a materialization.
export async function importWorkspace(ui, file, name, current, load, openRecord, importing = true, source) {
  if (file.format === 'netlab-record' && !ui.online) {
    checkMessage(file.message);
    if (file.version !== 2 || file.message.type !== 'run.completed') throw new Issue('实验记录无效');
    const events = file.message.payload.events;
    let page = 0;
    return showDialog('离线原始事件 · 尚未配对', (done, draw) => html`<div class="stack">
      <p>本机服务未连接，仅查看原始事件。联网后重新打开可核验程序、输入和状态。</p>
      <div class="row"><button ?disabled=${!page} @click=${() => { page--; draw(); }}>上一页</button>
      <span>${page + 1} / ${Math.max(1, Math.ceil(events.length / 50))}</span>
      <button ?disabled=${(page + 1) * 50 >= events.length} @click=${() => { page++; draw(); }}>下一页</button></div>
      <details><summary>冻结的输入</summary><pre>${JSON.stringify(file.request, null, 2)}</pre></details>
      ${events.slice(page * 50, (page + 1) * 50).map(e => html`<details><summary>#${e.seq} · ${e.tMs} ms · ${e.nodeId} ${e.kind}</summary>
        <pre>${JSON.stringify(e, null, 2)}</pre></details>`)}
    </div>`, done => html`<button @click=${() => done(null)}>关闭</button>`, 'wide');
  }
  await requireWorkspace(ui);
  const direct = !file.format && file.snapshot;
  const opened = await workspaceAPI('files/open', { file: direct ? file.snapshot : file });
  if (!current()) return;
  if (opened.kind === 'record') {
    const replay = await openRecord(ui, opened.project, opened.message);
    if (!current()) return;
    replay.request = opened.request;
    replay.record = file;
    await ui.importRecord(opened.name || name, replay, source);
    return;
  }
  if (opened.readOnly) throw new Issue(opened.warnings[0] || '这份快照的协议版本需要先核对，未替换当前草稿');
  const snapshot = opened.snapshot, id = direct ? file.planId : opened.planId ?? await selectPlan(opened);
  if (!current() || id === null) return;
  const request = direct ? file : { snapshot, ...(id ? { planId: id } : {}) };
  const check = opened.planChecks?.find(v => v.planId === id);
  const incomplete = !direct && check && !check.ready;
  const plain = !id && !direct || incomplete;
  const repair = incomplete ? editableSchedule(snapshot, id) : null;
  const project = repair || checkDraft(plain ? structuredClone(snapshot.project) : (await workspaceAPI('prepare', request)).project);
  project.runtime ??= { addressing: 'explicit' };
  if (!current()) return;
  const workspace = importedWorkspace(project, incomplete && !repair ? { snapshot } : request);
  if (await load(ui, project, name, importing, null, null, current)) {
    ui.draft.workspace = workspace;
    ui.draft.markSaved();
    ui.draw();
    if (incomplete) toast((repair ? '请修正编排。' : '已打开网络，原编排保留。') + check.message, true);
    else if (importing && opened.warnings.length) toast(opened.warnings[0]);
    return file.format === 'python-lab' ? snapshot : file;
  }
}

// Keep one-off inputs in an independent plan when promoting a run to a
// draft. A plain record remains read-only until the user explicitly copies it.
export function importedWorkspace(project, request) {
  let saved = request;
  if (request.temporary || request.variation) {
    const { snapshot } = request;
    saved = splitWorkspace(project, { request: { snapshot }, project: null });
    if (saved.snapshot.plans.length > 25) throw new Issue('临时操作需要单独保存为编排，原快照的编排已满');
  }
  return { request: saved, project: structuredClone(project) };
}

// Let the service migrate v1 inputs, saved plans and legacy addressing. A
// filename alone cannot tell us whether the file carries a configuration.
export async function migrateProject(project) {
  const opened = await workspaceAPI('files/open', { file: checkDraft(project) });
  if (opened.readOnly || !opened.snapshot) throw new Issue(opened.warnings[0] || '无法转换网络快照');
  return { snapshot: opened.snapshot, planId: opened.planId };
}

export async function workspaceFile(ui, type, project) {
  if (!project.runtime && !await supportsWorkspace(ui))
    return type === 'wiring' ? wiring(project) : checkDraft(project);
  if (type === 'wiring') {
    await requireWorkspace(ui);
    return workspaceAPI('files/topology', { project });
  }
  if (!project.runtime) return (await migrateProject(project)).snapshot;
  const request = splitWorkspace(project, ui.draft.workspace);
  if (ui.online) {
    await requireWorkspace(ui);
    const result = await workspaceAPI('files/open', { file: request.snapshot });
    if (result.readOnly || !equalJSON(result.snapshot, request.snapshot))
      throw new Issue(result.warnings[0] || '无法核对快照内容，未覆盖草稿');
  }
  return request.snapshot;
}
