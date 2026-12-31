import { openObservations } from './observation-view.js';
import { workspaceAPI } from './transport.js';
import { migrateProject, supportsWorkspace } from './workspace-api.js';
import { faultRows } from './faults.js';
import { html, icon, nothing, download, toast, showDialog } from './ui.js';
import { Replay } from './replay.js';
import { frozenRecord } from './snapshot.js';
import { equalJSON } from './report.js';
import { rememberFilename } from './file-directory.js';
import { exportReport } from './pdf-report.js';

// The file is durable. Saved or explicitly opened recordings remain available
// for comparison in this tab without putting Python source into localStorage.
export function rememberRecord(ui, name, run, opening = false) {
  const existing = ui.records.find(r => r.run.runId === run.runId &&
    equalJSON(r.run.message, run.message) && equalJSON(r.run.project, run.project));
  if (existing) {
    if (existing.run.unverified) existing.run = run;
    if (opening) {
      ui.records.splice(ui.records.indexOf(existing), 1);
      ui.records.unshift(existing);
    }
    return existing;
  }
  // Two compatible projects can be paired with the same raw event file.
  // Disambiguate them in this tab without changing the downloaded evidence.
  const shortId = run.runId.slice(0, 8);
  const used = new Set(ui.records.filter(r => r.run.runId.slice(0, 8) === shortId).map(r => r.name));
  const base = name;
  for (let n = 2; used.has(name); n++) name = base + ' (' + n + ')';
  const entry = { name, run };
  ui.records.unshift(entry);
  return entry;
}

async function recordFile(ui, run, name) {
  const draft = run === ui.live && !ui.old ? ui.draft.data : null;
  const refocus = draft && !equalJSON(draft.objective ?? null, run.project.objective ?? null);
  if (run.record && !refocus) return { file: run.record, project: run.project };
  let request = run.request, project = run.project;
  if (request && refocus) {
    // A research note can change after playback without changing the run.
    // Store it only on this plan and leave the original evidence untouched.
    request = structuredClone(request);
    const plan = request.snapshot.plans?.find(item => item.id === request.planId);
    if (plan) plan.objective = draft.objective || null;
    else if (draft.objective) request.snapshot.project.objective = draft.objective;
    else delete request.snapshot.project.objective;
    project = frozenRecord(run, draft).project;
  }
  if (!request) {
    const original = frozenRecord(run, draft);
    if (run.manuallyPaired || !run.result.inputDigest || !await supportsWorkspace(ui))
      return { file: original, project: original.project };
    // Only the service can check a v1 digest against the complete frozen input.
    let verified;
    try {
      verified = await workspaceAPI('files/open', { file: original });
    } catch (error) {
      // An old manual pairing has no provenance flag. Preserve the original
      // archive without asserting that its frozen input was verified.
      if (!run.legacyImport || error.path !== '/message/payload/inputDigest') throw error;
      return { file: original, project: original.project, unverifiedInput: true };
    }
    if (!verified.verifiedInput) return { file: original, project: original.project };
    request = await migrateProject(original.project);
    project = (await workspaceAPI('prepare', request)).project;
  }
  const file = await workspaceAPI('files/record', {
    request, message: run.message, name: name.trim().slice(0, 64) || '实验记录',
  });
  return { file, project };
}

export async function saveRecord(ui, run = ui.run, name = ui.runName || ui.name) {
  if (!run || run.unverified) return;
  ui.pause();
  try {
    const history = ui.records, seq = run.state.seq, tMs = run.state.tMs;
    const { file: body, project, unverifiedInput } = await recordFile(ui, run, name);
    if (history !== ui.records) return;
    const archive = new Replay(project, body.message);
    archive.record = body;
    if (body.request) {
      archive.request = body.request;
      if (run.request && project === run.project) run.record = body;
    }
    archive.seek(seq, tMs);
    if (ui.view !== 'records') ui.directory.reveal('record');
    const filename = name + '-' + run.runId + (body.request ? '.record.json' : '.replay.json');
    const entry = rememberRecord(ui, name, archive);
    rememberFilename(entry, filename);
    const downloadCopy = ui.view === 'records';
    const saved = downloadCopy && entry.key ? null : await ui.archive.save('record', filename, body, run.runId);
    if (saved) entry.key = saved.key;
    const onDisk = !downloadCopy && saved?.key.startsWith('disk/');
    if (!onDisk) download(filename, body);
    ui.draw();
    const result = onDisk ? '已存入本地文件夹 · ' + saved.filename : '已下载实验记录，可在仪表查看中对比';
    toast(run.manuallyPaired || unverifiedInput ? '已保留原始记录，未验证运行起点' : result);
  } catch (err) { ui.error(err); }
}

export function reportMenu(ui, runs) {
  const pdf = async e => {
    e.currentTarget.closest('[popover]')?.hidePopover();
    ui.pause();
    ui.draw();
    try { await exportReport(runs); }
    catch (err) { toast('报告生成失败 · ' + err.message, true); }
  };
  const observations = runs.length === 1 && ui.live === runs[0].run && ui.session.workspace && runs[0].run.result.inputDigest;
  if (!observations) return html`<button class="icon-button" aria-label="导出报告" title="导出报告（PDF）"
    @click=${pdf}>${icon('FileText')}</button>`;
  return html`<button class="icon-button" aria-label="更多" title="更多" popovertarget="report-menu">${icon('FileText')}</button>
    <div id="report-menu" class="file-menu" popover>
      <button class="row-link" @click=${() => {
        document.querySelector('#report-menu')?.hidePopover();
        openObservations(ui, runs[0].run);
      }}>${icon('Activity')}当前观测</button>
      <button class="row-link" @click=${pdf}>${icon('Download')}导出报告</button>
    </div>`;
}

async function showFaults(ui, run, rows) {
  const seq = await showDialog('故障与触发记录', done => {
    const jump = (event, label) => event ? html`<button class="text" @click=${() => done(event.seq)}>
      ${label} #${event.seq} · ${event.tMs} ms ${icon('ArrowRight', 14)}</button>` : nothing;
    return html`<div class="stack">
      ${rows.map(({ title, status, event, cause }) => html`<div class="fault-row">
        <strong>${title}</strong><div class="row wrap"><span>${status}</span>
        ${jump(cause, '触发')}${jump(event, '定位')}</div>
      </div>`)}
    </div>`;
  });
  if (seq != null && ui.live === run) ui.seek(seq);
}

export function finishControls(ui, run) {
  if (!run.atEnd || ui.playing) return nothing;
  const rows = faultRows(run);
  const faults = rows.length ? html`<button class="text" @click=${() => showFaults(ui, run, rows)}>
    故障与触发记录</button>` : nothing;
  if (ui.old) return rows.length ? html`<div class="finish-controls row">${faults}</div>` : nothing;
  return html`<div class="finish-controls row">
    ${faults}
    <button class="text" @click=${() => ui.play()}>${icon('RotateCcw', 15)}重新播放</button>
    <button @click=${() => saveRecord(ui)}>${icon('Save', 15)}保存实验记录</button>
    <button class="text" @click=${() => ui.returnToEdit()}>返回编辑</button>
  </div>`;
}
