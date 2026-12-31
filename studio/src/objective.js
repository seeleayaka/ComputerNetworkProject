import { html, nothing, icon, select, showDialog, toast } from './ui.js';
import { layerNames, layerOf, purposes } from './lab-model.js';

// An author's question is independent of the layer used to drive the test.
// A UDP workload can, for example, demonstrate convergence at the network layer.
export function objectiveText(p) {
  const { objective, lab } = p;
  if (objective) return [layerNames[objective.layer], objective.question].filter(Boolean).join(' · ');
  if (lab?.goal) return layerNames[lab.layer] + ' · ' + purposes[lab.goal];
  return '实验目标未标注';
}

export function objectiveSummary(p) {
  const label = p.objective ? '研究重点' : p.lab?.goal ? '实验配置' : '';
  return html`<p class="objective-summary" data-objective>${label ? html`<strong>${label}　</strong>` : nothing}${objectiveText(p)}</p>`;
}

export function objectiveHeading(ui) {
  const p = ui.data;
  if (ui.challenge || !p.objective && !p.lab?.goal && !p.nodes.length) return nothing;
  const display = !p.objective && ui.transient?.run === ui.live && ui.live ? ui.live.project : p;
  const summary = display.lab || p.objective ? objectiveText(display) : '标注研究重点';
  const editable = !ui.old && !ui.session.active;
  const label = p.objective ? '研究重点 · ' : display.lab?.goal ? (display === p ? '实验配置 · ' : '临时操作 · ') : '';
  return html`<button class="text objective-line" data-objective title=${label + summary}
    aria-label=${editable ? '标注研究重点' : '查看研究重点'}
    @click=${() => editObjective(ui, p, editable)}>
    <span>${label}${summary}</span>${editable ? icon('PencilLine', 13) : nothing}
  </button>`;
}

async function editObjective(ui, p, editable) {
  ui.pause();
  if (!editable) return showDialog('研究重点', objectiveSummary(p));
  let layer = p.objective?.layer || (p.lab?.goal ? p.lab.layer : '');
  let question = p.objective?.question || '';
  const supported = id => !p.lab || p.lab.enabled.some(key => layerOf(key) === id);
  const result = await showDialog('标注研究重点', (done, refresh) => html`<div class="stack">
    <p>写给打开工程的同学。标注只说明要观察的问题，保留原有协议、输入和时序。</p>
    ${p.lab?.goal ? html`<small>当前实验配置　${layerNames[p.lab.layer]} · ${purposes[p.lab.goal]}</small>` : nothing}
    <label class="field"><span>研究层</span>
      ${select('研究层', layer, [['', '选择要观察的层'], ...Object.entries(layerNames)],
        value => { layer = value; refresh(); })}</label>
    ${layer && !supported(layer) ? html`<small>本轮未选配该层的协议。请在“实验输入”中调整后再观察。</small>` : nothing}
    <label class="field"><span>研究问题（选填）</span>
      <input aria-label="研究问题" type="text" maxlength="120" .value=${question}
        placeholder="例如，主链路断开后，RIP 多久能切到备用路径？"
        @input=${event => { question = event.target.value; }}></label>
  </div>`, (done, back) => html`
    ${p.objective ? html`<button class="text" @click=${() => done('clear')}>清除标注</button>` : nothing}
    <button @click=${back}>取消</button>
    <button class="primary" ?disabled=${!layer} @click=${() => done('apply')}>应用标注</button>`);
  if (!result || p !== ui.draft.data || ui.old || ui.session.active || ui.challenge) return;
  const previous = ui.draft.data;
  ui.edit(next => {
    if (result === 'clear') delete next.objective;
    else next.objective = { layer, question: question.trim() };
  });
  if (previous !== ui.draft.data) toast('已更新研究重点。保存工程后，标注会随文件一起分享。');
}
