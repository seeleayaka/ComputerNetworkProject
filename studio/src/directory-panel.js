import { personalFiles } from './local-archive.js';
import { html, icon, button, nothing, confirmAction } from './ui.js';
import { lessons, syntheticTitle } from './lessons.js';
import { categories, filePage } from './file-directory.js';
import { browseFiles, pager, searchFiles } from './file-picker.js';

const examples = [
  ...lessons.map(([id, glyph, name]) => ({ id, glyph, name })),
  { name: syntheticTitle, glyph: 'FlaskConical', hint: '合成数据，非实测' },
];

function row(ui, kind, entry) {
  let open = () => ui.openFile(entry);
  let active = ui.directory.current === entry || !!entry.key && ui.directory.current?.key === entry.key;
  if (kind === 'record' && !entry.local && !entry.read) {
    if (entry.run) {
      open = () => ui.previewRecord(entry);
      active = ui.recordPreview === entry;
    } else {
      open = () => entry.id ? ui.openLesson(entry.id) : ui.sample();
      active = entry.id && ui.lesson === entry.id && !ui.stale;
    }
  }
  const title = entry.label || entry.name;
  const hint = entry.remote?.file || entry.local?.name || entry.filename || entry.run?.runId || entry.hint || title;
  const link = html`<button class="row-link directory-entry" title=${hint} aria-label=${title}
    aria-current=${active || nothing} ?disabled=${!!ui.session.active} @click=${open}>
    ${icon(entry.glyph || categories[kind][1], 15)}<span>${title}</span></button>`;
  if (!ui.directory.manage || !entry.key?.startsWith('browser/')) return link;
  const forget = async () => {
    if (!await confirmAction('移除浏览器副本？', '只移除「' + title + '」的本机缓存。已下载的文件和当前草稿不会删除。', '移除副本', true)) return;
    try { await ui.archive.forget(entry); }
    catch (error) { ui.error(error); }
  };
  return html`<div class="archive-entry">${link}${button('Trash2', '移除浏览器副本 · ' + title, forget, '', !!ui.archive.saving)}</div>`;
}

function folder(ui, kind) {
  const [name] = categories[kind];
  const { query, expanded, pages, searchClosed } = ui.directory;
  const set = query ? searchClosed : expanded;
  const open = query ? !set.has(kind) : set.has(kind);
  const toggle = () => {
    if (set.has(kind)) set.delete(kind);
    else set.add(kind);
    ui.draw();
  };
  const change = index => { pages[kind] = index; ui.draw(); };
  const render = result => html`<section class="directory-folder" aria-label=${name}>
    <button class="row-link directory-heading" aria-label=${name} aria-expanded=${open} aria-controls=${'files-' + kind}
      @click=${toggle}>${icon(open ? 'ChevronDown' : 'ChevronRight', 14)}${name}
      <small>${result?.count ?? ''}</small></button>
    <div id=${'files-' + kind} ?hidden=${!open}>
      ${!open ? nothing : !result ? html`<small role="status">正在读取目录…</small>` : html`
        ${result.failed ? html`<small>本机快照暂不可用</small>` : nothing}
        ${pager(result, change, name)}
        ${result.visible.map(([source, entries]) => html`<div class="directory-group">
          <small>${source}</small>${entries.map(entry => row(ui, kind, entry))}
        </div>`)}`}
    </div>
  </section>`;
  const page = pages[kind] || 0;
  if (kind !== 'record') return browseFiles(ui, kind, query, page, 8, render, render(null));
  const records = [...personalFiles(ui, 'record'), ['网页内置', examples]];
  return render(filePage(records, query, page, 8));
}

function batchStatus(ui) {
  const { batch, summary } = ui.directory;
  if (batch) return html`<div class="batch-result"><small role="status">${batch.saving ? '正在保存' : '正在整理'} ${batch.done} / ${batch.total}</small>
    ${batch.saving ? nothing : button('X', '取消批量导入', () => { batch.cancelled = true; })}</div>`;
  if (!summary) return nothing;
  const { added, repeated, skipped } = summary;
  const errors = filePage([['', skipped]], '', summary.page || 0, 8);
  const change = page => { summary.page = page; ui.draw(); };
  return html`<div class="batch-result"><small role="status">已加入 ${added} 份${repeated ? '，重复 ' + repeated + ' 份' : ''}。${summary.temporary ? summary.temporary + ' 份仅在本页可用。' : ''}打开时核验。</small>
    ${button('X', '关闭导入结果', () => { ui.directory.summary = null; ui.draw(); })}</div>
    ${skipped.length ? html`<details class="batch-errors"><summary>跳过 ${skipped.length} 份</summary>
      ${pager(errors, change, '跳过文件')}
      ${errors.visible[0][1].map(e => html`<small>${e.name} · ${e.reason}</small>`)}
    </details>` : nothing}`;
}


function archiveTools(ui) {
  const state = ui.directory;
  const { root, connected, loading, saving, db, known, message } = ui.archive;
  const busy = loading || saving || !!state.batch;
  const canPick = typeof window.showDirectoryPicker === 'function';
  const label = loading ? '读取目录中…' : connected ? root.name : root ? '文件夹待授权' : '本地文件夹';
  const action = (id, title) => html`<button class="text" ?disabled=${busy}
    @click=${() => ui.archive.configure(id)}>${title}</button>`;
  const toggle = () => { state.storage = !state.storage; state.manage = false; ui.draw(); };
  return html`<div class="archive-tools">
    <button class="row-link" aria-label="本地文件夹" aria-expanded=${!!state.storage}
      @click=${toggle}>${icon('FolderOpen', 15)}<span>${label}</span>
      ${icon(state.storage ? 'ChevronUp' : 'ChevronDown', 14)}</button>
    ${state.storage ? html`<div class="archive-options">
      <small>${connected ? '导入和保存会写入对应分类。断开不会删除文件。' :
        root ? '重新授权后读取原目录。未授权时只存浏览器副本。' :
        db ? '导入和保存的文件会保留在本机浏览器。' : '浏览器无法保存副本，关闭前请下载文件。'}${!canPick ?
        '如需连接文件夹，请用本机 Edge 或 Chrome 打开。' : !root ? '选择文件夹后，新文件将分类存入「NetLab实验目录」。' : ''}</small>
      <div>${root && !connected ? action('grant', '重新授权') : nothing}
        ${canPick ? action('choose', root ? '更换文件夹' : '选择本地文件夹') : nothing}
        ${action('refresh', '刷新目录')}
        ${root ? action('disconnect', '断开文件夹') : nothing}
        ${known.size ? html`<button class="text" @click=${() => { state.manage = !state.manage; ui.draw(); }}>
          ${state.manage ? '完成管理' : '管理浏览器副本'}</button>` : nothing}</div>
    </div>` : nothing}
    ${message ? html`<small role="status">${message}</small>` : nothing}
  </div>`;
}

export function directoryPanel(ui) {
  const state = ui.directory;
  const search = value => {
    state.query = value;
    state.pages = {};
    state.searchClosed.clear();
    ui.draw();
    document.querySelector('.left .scroll')?.scrollTo(0, 0);
  };
  return html`<div class="directory">
    <div class="directory-tools">
      <div class="section-title"><h3>实验目录</h3>
        ${button('Upload', '导入文件', () => ui.chooseFiles(), '', !!ui.session.active || !!state.batch)}</div>
      ${searchFiles('搜索实验目录', state.query, search)}
    </div>
    ${archiveTools(ui)}
    ${batchStatus(ui)}
    ${Object.keys(categories).map(kind => folder(ui, kind))}
  </div>`;
}
