import { html, icon, nothing, select, showDialog, toast, toggle } from './ui.js';
import { lessons } from './lessons.js';
import { contrasts } from './contrast.js';
import { differences, relatedBaseline } from './report.js';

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
    return '先在协议库载入 ARP 示例库，再运行并固定基线。';
  }
  if (missing.length === 1 && missing[0] === '泛洪程序') {
    return '先在交换机属性或协议库中准备泛洪程序，再用原版本运行基线。';
  }
  return '请先准备' + missing.join('和') + '，再用同一组程序运行基线。';
}

async function preview(ui, group) {
  if (ui.session.active || ui.old) return;
  ui.pause();
  ui.draw();
  const { options } = group;
  const { data, key } = ui.draft;
  const { baseline, run } = ui;
  const delta = baseline && differences(baseline.project, data);
  const other = baseline && !relatedBaseline(ui, data, delta);
  const canPin = run && !ui.stale && (!baseline || other || delta.length);
  let index = 0, pin = canPin && !baseline;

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
      ${canPin ? toggle(baseline ? '用当前成功回放替换已固定的基线' : '同时固定当前回放为基线',
        pin, value => { pin = value; refresh(); }) : nothing}
      ${!pin && other ? html`<p class="muted">基线来自“${ui.baselineName}”，不会自动用于此工程。</p>` :
        !pin && delta?.length ? html`<p class="muted">与基线已有 ${delta.length} 项差异。先还原或重设基线，再做单变量对照。</p>` :
        !pin && !baseline ? html`<p class="muted">尚未固定基线。可先运行原工程并固定基线，也可只修改草稿。</p>` :
        html`<p class="muted">基线 · ${pin ? ui.name : ui.baselineName} · ${(pin ? run : baseline).runId.slice(0, 8)}</p>`}
      <p class="muted">${code ? '更改程序选择后需重新审阅。' : ''}只改这一项，需手动运行。</p>
    </div>`;
  }, (done, back) => html`<button @click=${back}>取消</button>
    <button class="primary" @click=${() => done(true)}>应用对照</button>`, 'contrast-dialog');
  if (!ok) return;
  if (ui.draft.data !== data || ui.run !== run || ui.session.active || ui.baseline !== baseline) {
    return toast('当前工程或回放已变化，请重新选择对照', true);
  }
  const option = options[index];
  ui.edit(q => option.set(q), () => {
    if (pin) ui.setBaseline(run);
    ui.contrastEdit = { key: ui.draft.key, base: key, option, group: group.key, title: group.title };
    ui.view = 'topology';
    ui.panel = '';
    toast(option.code ? '已更改程序选择，请重新审阅后运行' : '已修改草稿，可撤销或运行');
  });
}

function restore(ui, edit) {
  if (ui.session.active || ui.draft.key !== edit.key) return;
  ui.edit(q => edit.option.set(q, true), () => {
    ui.view = 'topology';
    ui.panel = '';
    toast('已还原对照设置，保留当前布局');
  });
}

export function experiments(ui) {
  const { data, key } = ui.draft;
  if (!data.nodes.length) return gallery(ui, true);
  const { groups, missing, connected } = contrasts(data, ui.live, key, ui.plan);
  const edit = ui.contrastEdit?.key === key ? ui.contrastEdit : null;
  const custom = data.flows.some(f => f.traffic?.kind === 'extension');
  if (custom && !edit && !groups.length) return gallery(ui, true);
  const applied = edit && edit.base === ui.baseline?.key;
  const busy = !!ui.session.active;
  return html`<section class="experiments">
    <div class="section-title"><h3>改一个参数</h3>${scenarios(ui)}</div>
    ${edit ? html`<div class="contrast-active">
      <strong>${edit.title}</strong>
      <small>${edit.option.target}</small>
      <small>${edit.option.before} → ${edit.option.after}</small>
      ${!ui.run ? html`<small>配置已变，需运行</small>` : nothing}
      <button class="text" ?disabled=${busy} @click=${() => restore(ui, edit)}>
        ${icon('RotateCcw', 14)}${applied ? '返回基线' : '还原本项'}</button>
    </div>` : nothing}
    ${!connected && !groups.length ? html`<p class="rail-note">连接主机并配置业务流后，可选择对照。</p>` :
      groups.filter(group => !applied || edit.group !== group.key).map(group => html`<button class="row-link contrast" data-contrast=${group.key}
          ?disabled=${busy || applied} title=${applied ? '先返回基线，再试另一项' : group.title}
          @click=${() => preview(ui, group)}>
          ${icon(group.icon)}<span>${group.title}</span>${icon('ChevronRight', 14)}
        </button>`)}
    ${!custom && missing.length && !applied && !groups.some(g => ['device-role', 'dns-answer'].includes(g.key)) ? html`<p class="rail-note">${preparation(missing)}</p>` : nothing}
    ${connected && !groups.length && !missing.length && !edit ? html`<p class="rail-note">可在协议库准备备选版本，再运行基线。</p>` : nothing}
  </section>
  ${gallery(ui, false)}`;
}
