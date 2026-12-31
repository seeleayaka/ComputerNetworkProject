import { devicesView } from './devices-view.js';
import { html, icon, button, nothing, live } from './ui.js';
import { filePage } from './file-directory.js';
import { pager, searchFiles } from './file-picker.js';
import { compare } from './compare.js';
import { objectiveText } from './objective.js';
import { layerView } from './layer-view.js';
import { reportMenu, saveRecord } from './record-actions.js';

function recordList(ui) {
  const filter = ui.directory.recordFilter;
  const result = filePage([['本页', ui.records]], filter.query, filter.page, 10);
  const rows = result.visible[0]?.[1] ?? [];
  const change = page => {
    filter.page = page;
    ui.draw();
    document.querySelector('.record-list')?.scrollTo(0, 0);
  };
  const toggle = (item, yes) => {
    ui.marked = yes ? [...ui.marked, item].slice(0, 2) : ui.marked.filter(r => r !== item);
    ui.comparison = null;
    ui.draw();
  };
  return html`<section class="scroll record-list">
    <div class="section-title">
      <h2>实验记录</h2>
      <div class="row">
        <button ?disabled=${!!ui.session.active}
          @click=${() => document.querySelector('#file').click()}>${icon('FolderOpen')}打开记录</button>
        ${ui.marked.length === 2 ? html`<button class="primary" @click=${() => ui.setView('compare')}>
          ${icon('GitCompareArrows')}对比</button>` : nothing}
      </div>
    </div>
    <p>已保存和打开的记录保留在此标签页。可从下载的文件重新打开。</p>
    ${ui.records.length > 10 ? html`<div class="record-filters">
      ${searchFiles('搜索实验记录', filter.query, value => { filter.query = value; change(0); }, '搜索名称或运行编号')}
      <small>共 ${result.count} 份</small>
      ${pager(result, change, '实验记录')}
    </div>
    ${ui.marked.length ? html`<div class="record-picks"><small>已选</small>
      ${ui.marked.map(item => html`<button title=${'取消选择 ' + item.name + ' · ' + item.run.runId}
        @click=${() => toggle(item, false)}><span>${item.name} · ${item.run.runId.slice(0, 8)}</span>${icon('X', 14)}</button>`)}
    </div>` : nothing}` : nothing}
    ${!ui.records.length ? html`<div class="empty-center">${icon('History', 28)}<h3>还没有保存记录</h3>
      <p>回放结束后可保存本轮结果。选两份记录即可对比。</p></div>` : !rows.length ? html`<p role="status">没有匹配的实验记录</p>` : rows.map((entry, index) => {
      const { name, run } = entry;
      const i = result.page * 10 + index, checked = ui.marked.includes(entry), here = entry === ui.recordPreview;
      return html`<div class="record-row">
        <input type="checkbox" aria-label=${'选择记录 ' + (i + 1)} .checked=${live(checked)}
          ?disabled=${run.unverified || !checked && ui.marked.length === 2}
          @change=${e => toggle(entry, e.target.checked)}>
        <button class="row-link" aria-current=${here ? 'true' : nothing} title=${run.runId}
          @click=${() => ui.previewRecord(entry)} ?disabled=${!!ui.session.active}>
          <span><strong>${name} · ${run.runId.slice(0, 8)}</strong>
            <small>${objectiveText(run.project)} · ${run.events.length} 条事件 · ${run.result.endMs} ms</small>
          </span><small>${run.unverified ? '地址待核验' : here ? '当前回放' : '回放'}</small>${icon('ChevronRight', 15)}
        </button>
        ${button('Download', '下载记录 ' + (i + 1), () => saveRecord(ui, run, name), '', !!run.unverified)}
      </div>`;
    })}
  </section>`;
}

export function meters(ui) {
  const view = ui.view, pair = view === 'compare', multi = view === 'layers' && ui.live && ui.meter?.multi;
  const show = enabled => {
    const meter = ui.meter ??= {};
    meter.multi = enabled;
    if (view !== 'layers') ui.navigate('layers');
    else ui.draw();
  };
  return html`<div class="instrument-workspace">
    <div class="record-tools row">
      <nav class="row" aria-label="仪表页面">
        <button class="text" aria-pressed=${view === 'layers' && !multi} @click=${() => show(false)}>
          ${icon('Activity', 15)}本轮仪表</button>
        ${ui.live ? html`<button class="text" aria-pressed=${!!multi} @click=${() => show(true)}>
          ${icon('LayoutGrid', 15)}多设备</button>` : nothing}
        <button class="text" aria-label="实验记录" aria-pressed=${view !== 'layers'} @click=${() => ui.setView('records')}>
          ${icon('History', 15)}实验记录${ui.records.length ? ' ' + ui.records.length : ''}</button>
      </nav>
      ${pair ? html`<button class="right" @click=${() => { ui.marked.reverse(); ui.draw(); }}>
        ${icon('ArrowLeftRight', 15)}交换左右</button>${reportMenu(ui, ui.marked)}` :
        view === 'layers' && ui.live && !ui.live.unverified ? html`<div class="row right">
          ${!ui.live.atEnd && !ui.old ? button('Save', '保存实验记录', () => saveRecord(ui)) : nothing}
          ${reportMenu(ui, [{ name: ui.runName, run: ui.live }])}</div>` : nothing}
    </div>
    ${view === 'records' ? recordList(ui) : pair ? compare(ui) : multi ? devicesView(ui) : layerView(ui)}
  </div>`;
}
