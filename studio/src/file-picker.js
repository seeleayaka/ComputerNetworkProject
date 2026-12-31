import { until } from 'lit-html/directives/until.js';
import { html, icon, live, nothing, showDialog } from './ui.js';
import { miniGraph } from './canvas.js';
import { personalFiles } from './local-archive.js';
import { describe, readDocument } from './file-import.js';
import { readScenario } from './transport.js';
import { builtins, categories, filePage, remoteSnapshots, testNetworks } from './file-directory.js';

const preference = 'netlab.file-view.v1';
const views = [['list', 'List', '列表'], ['grid', 'LayoutGrid', '缩略图']];
const types = ['topology', 'snapshot'].map(id => [id, categories[id][1], categories[id][0]]);
let view = 'grid';
try { if (localStorage.getItem(preference) === 'list') view = 'list'; }
catch { /* A local file may not have browser storage. */ }

export function searchFiles(label, query, change, placeholder = '搜索名称或来源') {
  return html`<label class="file-search">${icon('Search', 15)}
    <input type="search" aria-label=${label} placeholder=${placeholder} .value=${live(query)}
      @input=${e => change(e.target.value)}></label>`;
}

export function pager({ page, pages }, change, label) {
  if (pages <= 1) return nothing;
  const jump = e => {
    const value = e.target.value.trim();
    const index = /^\d+$/.test(value) ? Math.min(pages, Math.max(1, Number(value))) - 1 : page;
    e.target.value = String(index + 1);
    if (page !== index) change(index);
  };
  return html`<div class="file-pager">
    <button aria-label=${label + '上一页'} title="上一页" ?disabled=${!page}
      @click=${() => change(page - 1)}>${icon('ChevronRight', 14)}</button>
    <small aria-live="polite">${pages > 5 ? html`<input aria-label=${label + '页码'} inputmode="numeric" title="输入页码，回车跳转"
      .value=${String(page + 1)} @focus=${e => e.target.select()}
      @keydown=${e => {
        if (e.key === 'Enter') { e.preventDefault(); jump(e); }
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); e.target.value = String(page + 1); }
      }} @blur=${e => { e.target.value = String(page + 1); }}>` : page + 1} / ${pages}</small>
    <button aria-label=${label + '下一页'} title="下一页" ?disabled=${page + 1 >= pages}
      @click=${() => change(page + 1)}>${icon('ChevronRight', 14)}</button>
  </div>`;
}

// The sidebar and the picker share the same sources, ordering and search rules.
export function browseFiles(ui, kind, query, page, size, render, loading) {
  const show = remote => {
    const groups = [...personalFiles(ui, kind), ['本机服务', remote || []], ['网页内置', builtins(kind)]];
    return render({ ...filePage(groups, query, page, size), failed: remote === null });
  };
  const files = kind === 'snapshot' ? remoteSnapshots(ui) : [];
  return files instanceof Promise ? until(files.then(show), loading ?? html`<small role="status">正在读取目录…</small>`) : show(files);
}

function options(label, items, active, choose) {
  return html`<div role="group" aria-label=${label}>
    ${items.map(([id, glyph, name]) => html`<button aria-pressed=${active === id}
      @click=${() => choose(id)}>${icon(glyph, 15)}${name}</button>`)}
  </div>`;
}

function preview(project) {
  if (!project) return html`<small>暂无预览</small>`;
  return project.nodes.length ? miniGraph(project) : html`<small>空白拓扑</small>`;
}

// Do not request every intermediate result while a user is typing a filename.
async function readPreview(item, signal) {
  if (document.activeElement?.matches('.file-picker input[type=search]')) {
    await new Promise(resolve => setTimeout(resolve, 160));
    if (signal.aborted) return null;
  }
  if (item.read) {
    const file = await item.read();
    if (signal.aborted) return null;
    const info = describe(file, await readDocument(file));
    return info.kind === item.kind ? info.project : null;
  }
  return readScenario(item.remote.url, signal);
}

function pickerItem(item, cache, choose) {
  const { remote, project } = item;
  const name = item.label || item.name;
  if ((remote || item.read) && view === 'grid' && !cache.has(item)) {
    const pending = new AbortController();
    const slot = { pending };
    slot.loading = readPreview(item, pending.signal).catch(() => null).then(p => slot.project = p);
    cache.set(item, slot);
  }
  const slot = cache.get(item);
  const diagram = p => html`<span class="file-preview">${preview(p)}</span>`;
  const info = p => p ? `${p.nodes.length} 台设备 · ${p.links.length} 条链路` : '无法预览，点击重试';
  const select = () => choose(remote && slot?.project ? { ...item, project: slot.project, source: item } : item);
  return html`<button data-file=${remote?.file || item.id || name} title=${remote?.file || item.filename || name}
    aria-label=${name} @click=${select}>
    ${view === 'list' ? icon(categories[item.kind][1], 18) : slot ?
      until(slot.loading.then(diagram), html`<span class="file-preview"></span>`) : diagram(project)}
    <span class="file-label"><span>${name}</span><small>${slot ? until(slot.loading.then(info), '读取中…') :
      project ? info(project) : remote?.file || item.filename}</small></span>
    ${view === 'list' ? icon('ChevronRight', 15) : nothing}</button>`;
}

function viewOptions(refresh) {
  return options('显示方式', views, view, next => {
    if (next === view) return;
    view = next;
    try { localStorage.setItem(preference, view); }
    catch { /* Keep the in-memory choice. */ }
    refresh();
  });
}

export function chooseTestNetwork() {
  const cache = new Map();
  return showDialog('换用测试网络', (done, refresh) => html`
    <div class="file-tools-row">
      <span>保留当前协议库</span>
      ${viewOptions(refresh)}
    </div>
    <small>替换设备、接线、配置和实验输入。可按 Ctrl+Z 撤销。</small>
    <div class="file-catalog ${view}">
      <div class="file-items">${testNetworks.map(item => pickerItem(item, cache, done))}</div>
    </div>
    <div class="file-count"><small>共 ${testNetworks.length} 份</small><button @click=${() => done(null)}>取消</button></div>
  `, null, 'wide file-picker test-picker');
}

export async function quickSelect(ui) {
  ui.pause();
  await ui.archive.ready;
  let kind = 'topology', query = '', pages = {};
  let revision = 0;
  const cache = new Map();
  const clear = () => {
    revision++;
    for (const entry of cache.values()) entry.pending.abort();
    cache.clear();
  };
  let item;
  try {
    item = await showDialog('快速选择', (done, refresh) => {
      const current = revision;
      const update = (page = pages[kind] || 0) => {
        clear();
        pages[kind] = page;
        refresh();
        document.querySelector('.file-catalog')?.scrollTo(0, 0);
      };
      return html`<div class="file-tools-row">
        ${options('文件类型', types, kind, next => { if (kind !== next) { kind = next; update(); } })}
        ${searchFiles('搜索可选文件', query, value => { query = value; pages = {}; update(); })}
        ${viewOptions(() => { revision++; refresh(); })}
      </div>
      <small>${kind === 'topology' ? '只载入设备、端口、接线和布局。' : '包含拓扑、配置、协议和编排。'}</small>
      ${browseFiles(ui, kind, query, pages[kind] || 0, 9, result => current !== revision ? nothing : html`
        <div class="file-catalog ${view}">
          ${result.failed ? html`<small>本机快照暂不可用</small>` : nothing}
          ${result.count ? result.visible.map(([source, entries]) => html`<section aria-label=${source}>
            <h3>${source}</h3>
            <div class="file-items">${entries.map(entry => pickerItem(entry, cache, done))}</div>
          </section>`) : html`<p role="status">没有匹配的${categories[kind][0]}</p>`}
        </div>
        <div class="file-count"><small>共 ${result.count} 份</small>${pager(result, update, '')}<button @click=${() => done(null)}>取消</button></div>`)}
      `;
    }, null, ui.online || ['snapshot', 'topology'].some(k => personalFiles(ui, k).some(([, files]) => files.length)) ?
      'wide file-picker roomy' : 'wide file-picker');
  } finally { clear(); }
  if (item) await ui.openFile(item);
}
