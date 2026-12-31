import { openObservations } from './observation-view.js';
import { workspaceAPI } from './transport.js';
import { faultRows } from './faults.js';
import { html, icon, nothing, download, toast, showDialog } from './ui.js';
import { Replay } from './replay.js';
import { frozenRecord } from './snapshot.js';
import { equalJSON } from './report.js';
import { exportReport } from './pdf-report.js';

// The file is durable. Saved or explicitly opened recordings remain available
// for comparison in this tab without putting Python source into localStorage.
export function rememberRecord(ui, name, run) {
  const existing = ui.records.find(r => r.run.runId === run.runId &&
    equalJSON(r.run.message, run.message) && equalJSON(r.run.project, run.project));
  if (existing && !existing.run.unverified) return existing;
  if (existing) { existing.run = run; return existing; }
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

export async function saveRecord(ui, run = ui.run, name = ui.runName || ui.name) {
  if (!run || run.unverified) return;
  ui.pause();
  try {
    const history = ui.records, seq = run.state.seq, tMs = run.state.tMs;
    const body = run.record || (run.request ? await workspaceAPI('files/record', {
      request: run.request, message: run.message, name: name.trim().slice(0, 64) || '实验记录',
    }) : frozenRecord(run, run === ui.live && !ui.old ? ui.draft.data : null));
    if (history !== ui.records) return;
    const archive = new Replay(run.request ? run.project : body.project, body.message);
    if (run.request) {
      archive.request = run.request;
      run.record = archive.record = body;
    }
    archive.seek(seq, tMs);
    rememberRecord(ui, name, archive);
    download(name + '-' + run.runId + '.replay.json', body);
    ui.draw();
    toast('已下载实验记录，可在仪表查看中对比');
  } catch (err) { ui.error(err); }
}

export function reportMenu(ui, runs) {
  const pdf = async e => {
    e.currentTarget.closest('[popover]').hidePopover();
    ui.pause();
    ui.draw();
    try { await exportReport(runs); }
    catch (err) { toast('报告生成失败 · ' + err.message, true); }
  };
  return html`<button class="icon-button" aria-label="更多" title="更多" popovertarget="report-menu">${icon('FileText')}</button>
    <div id="report-menu" class="file-menu" popover>
      ${runs.length === 1 && ui.live === runs[0].run && ui.session.workspace && runs[0].run.result.inputDigest ?
        html`<button class="row-link" @click=${() => {
          document.querySelector('#report-menu')?.hidePopover();
          openObservations(ui, runs[0].run);
        }}>${icon('Activity')}当前观测</button>` : nothing}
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
