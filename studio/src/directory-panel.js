import { html, icon, button, nothing } from './ui.js';
import { lessons, syntheticTitle } from './lessons.js';
import { categories, filePage } from './file-directory.js';
import { browseFiles, pager, searchFiles } from './file-picker.js';

const examples = [
  ...lessons.map(([id, glyph, name]) => ({ id, glyph, name })),
  { name: syntheticTitle, glyph: 'FlaskConical', hint: '合成数据，非实测' },
];

function row(ui, kind, entry) {
  let open = () => ui.openFile(entry);
  let active = ui.directory.current === entry;
  if (kind === 'record' && !entry.local) {
    if (entry.run) {
      open = () => ui.previewRecord(entry);
      active = ui.recordPreview === entry;
    } else {
      open = () => entry.id ? ui.openLesson(entry.id) : ui.sample();
      active = entry.id && ui.lesson === entry.id && !ui.stale;
    }
  }
  const title = entry.label || entry.name;
  const hint = entry.remote?.file || entry.local?.name || entry.run?.runId || entry.hint || title;
  return html`<button class="row-link directory-entry" title=${hint} aria-label=${title}
    aria-current=${active || nothing} ?disabled=${!!ui.session.active} @click=${open}>
    ${icon(entry.glyph || categories[kind][1], 15)}<span>${title}</span></button>`;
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
  const records = [['本页', ui.records], ['待打开', ui.directory.record], ['网页内置', examples]];
  return render(filePage(records, query, page, 8));
}

function batchStatus(ui) {
  const { batch, summary } = ui.directory;
  if (batch) return html`<div class="batch-result"><small role="status">正在整理 ${batch.done} / ${batch.total}</small>
    ${button('X', '取消批量导入', () => { batch.cancelled = true; })}</div>`;
  if (!summary) return nothing;
  const { added, repeated, skipped } = summary;
  const errors = filePage([['', skipped]], '', summary.page || 0, 8);
  const change = page => { summary.page = page; ui.draw(); };
  return html`<div class="batch-result"><small role="status">已加入 ${added} 份${repeated ? '，重复 ' + repeated + ' 份' : ''}。打开时核验。</small>
    ${button('X', '关闭导入结果', () => { ui.directory.summary = null; ui.draw(); })}</div>
    ${skipped.length ? html`<details class="batch-errors"><summary>跳过 ${skipped.length} 份</summary>
      ${pager(errors, change, '跳过文件')}
      ${errors.visible[0][1].map(e => html`<small>${e.name} · ${e.reason}</small>`)}
    </details>` : nothing}`;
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
    ${batchStatus(ui)}
    ${Object.keys(categories).map(kind => folder(ui, kind))}
  </div>`;
}
