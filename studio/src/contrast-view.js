import { html, icon, nothing, select, showDialog, toast } from './ui.js';
import { lessons } from './lessons.js';
import { contrasts } from './contrast.js';

export function gallery(ui, empty) {
  const expanded = ui.gallery ?? empty;
  return html`<section class="experiments gallery">
    <div class="section-title">
      <button class="text gallery-toggle" aria-expanded=${expanded} aria-controls="examples"
        @click=${() => { ui.gallery = !expanded; ui.draw(); }}>
        ${icon(expanded ? 'ChevronDown' : 'ChevronRight', 14)}打开示例回放</button>
      ${empty ? scenarios(ui) : nothing}
    </div>
    <div id="examples" ?hidden=${!expanded}>
      ${lessons.map(([id, glyph, title]) => html`<button class="row-link lesson"
        aria-pressed=${ui.lesson === id && !ui.stale} ?disabled=${!!ui.session.active}
        title="打开整份示例回放 · ${title}" @click=${() => ui.openLesson(id)}>
        ${icon(glyph, 16)}${title}</button>`)}
    </div>
  </section>`;
}

const scenarios = ui => html`<button class="text" title="全部场景" aria-label="全部场景"
  @click=${() => ui.examples()} ?disabled=${!!ui.session.active}>
  全部场景${icon('ChevronRight', 13)}</button>`;

function preparation(missing) {
  if (missing.length === 1 && missing[0] === 'ARP 示例库') {
    return '先在协议库载入 ARP 示例库，再选择修改。';
  }
  if (missing.length === 1 && missing[0] === '泛洪程序') {
    return '先在交换机属性或协议库中准备泛洪程序，再选择修改。';
  }
  return '请先准备' + missing.join('和') + '。';
}

async function preview(ui, group) {
  if (ui.session.active || ui.old) return;
  ui.pause();
  ui.draw();
  const { options } = group;
  const { data, key } = ui.draft;
  const { run } = ui;
  let index = 0;
  const ok = await showDialog(group.title, (done, refresh) => {
    const { target, before, after, code } = options[index];
    return html`<div class="contrast-preview">
      ${options.length > 1 ? html`<label class="field">对照目标
        ${select('对照目标', index, options.map((o, i) => [i, o.target + (o.code ? ' → ' + o.after : '')]),
          value => { index = Number(value); refresh(); })}</label>` : nothing}
      <div class="contrast-values" aria-live="polite">
        <h3>${target}</h3>
        <div><span>改前</span><strong>${before}</strong></div>
        <div><span>改后</span><strong>${after}</strong></div>
      </div>
      <p class="muted">${code ? '更改程序选择后需重新审阅。' : ''}只改这一项，需手动运行。</p>
    </div>`;
  }, (done, back) => html`<button @click=${back}>取消</button>
    <button class="primary" @click=${() => done(true)}>应用对照</button>`, 'contrast-dialog');
  if (!ok) return;
  if (ui.draft.data !== data || ui.run !== run || ui.session.active) {
    return toast('当前工程或回放已变化，请重新选择对照', true);
  }
  const option = options[index];
  ui.edit(q => option.set(q), () => {
    ui.contrastEdit = { key: ui.draft.key, base: key, option, group: group.key, title: group.title };
    toast(option.code ? '已更改程序选择，请重新审阅后运行' : '已修改草稿，可撤销或运行');
  });
}

function restore(ui, edit) {
  if (ui.session.active || ui.draft.key !== edit.key) return;
  ui.edit(q => edit.option.set(q, true), () => {
    toast('已还原对照设置，保留当前布局');
  });
}

export function experiments(ui) {
  const { data, key } = ui.draft;
  if (!data.nodes.length || ui.old) return nothing;
  const { groups, missing, connected } = contrasts(data, ui.live, key, ui.plan);
  const edit = ui.contrastEdit?.key === key ? ui.contrastEdit : null;
  const custom = data.flows.some(f => f.traffic?.kind === 'extension');
  if (!edit && !groups.length && (custom || !connected || !missing.length)) return nothing;
  const busy = !!ui.session.active;
  return html`<details class="experiments suggestions"><summary>改一个参数</summary>
    ${edit ? html`<div class="contrast-active">
      <strong>${edit.title}</strong>
      <small>${edit.option.target}</small>
      <small>${edit.option.before} → ${edit.option.after}</small>
      ${!ui.run ? html`<small>配置已变，需运行</small>` : nothing}
      <button class="text" ?disabled=${busy} @click=${() => restore(ui, edit)}>
        ${icon('RotateCcw', 14)}还原本项</button>
    </div>` : nothing}
    ${groups.map(group => html`<button class="row-link contrast" data-contrast=${group.key}
          ?disabled=${busy} title=${group.title}
          @click=${() => preview(ui, group)}>
          ${icon(group.icon)}<span>${group.title}</span>${icon('ChevronRight', 14)}
        </button>`)}
    ${!custom && missing.length && !groups.some(g => ['device-role', 'dns-answer'].includes(g.key)) ? html`<p class="rail-note">${preparation(missing)}</p>` : nothing}
  </details>`;
}
