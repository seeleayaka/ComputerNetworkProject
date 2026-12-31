import { checkDraft, Issue, parseJSON, limits } from './contract.js';
import { html, field, select, showDialog, confirmAction, toast, button, nothing } from './ui.js';
import { splitWorkspace, uniquePlan } from './workspace-model.js';
import { workspaceAPI } from './transport.js';
import { requireWorkspace } from './workspace-api.js';
import { layerNames } from './lab-model.js';

async function bringPlan(ui, file, target, current) {
  await requireWorkspace(ui);
  const limit = ui.session.workspace.limits.maxDraftBytes || limits.maxInputBytes;
  if (file.size > limit) throw new Issue('快照超过本机服务大小限制');
  const sourceFile = parseJSON(await file.text(), limit);
  const opened = await workspaceAPI('files/open', { file: sourceFile });
  if (!current()) return;
  if (opened.readOnly || !opened.snapshot?.plans?.length) throw new Issue('请选择包含可用编排的网络快照');
  const source = opened.snapshot, plans = source.plans;
  let chosen = plans[0].id, name = '', error = '';
  const copy = await showDialog('从快照导入编排', (done, redraw) => html`<div class="stack">
    ${select('选择编排', chosen, plans.map(p => [p.id, p.name]), id => { chosen = id; name = ''; redraw(); })}
    ${field('另存为', name, v => { name = v || ''; }, { placeholder: plans.find(p => p.id === chosen).name })}
    <small>保留当前网络、地址和程序。导入后从管理编排中载入。</small>
    ${error ? html`<div class="bad" role="alert">${error}</div>` : nothing}
  </div>`, (done, back, redraw) => html`<button @click=${back}>取消</button>
    <button class="primary" @click=${() => {
      try {
        const item = plans.find(p => p.id === chosen);
        done(uniquePlan([...target.plans, ...plans.map(p => ({ id: p.id }))], item, name || item.name));
      } catch (e) { error = e.message; redraw(); }
    }}>核对并导入</button>`);
  if (!copy || !current()) return;
  source.plans = [copy];
  const result = await workspaceAPI('plans/import', { snapshot: target, source, planId: copy.id });
  if (!current()) return;
  if (result.warnings.length && !await confirmAction('核对编排差异', result.warnings.join('。'), '保留差异并导入')) return;
  return result.snapshot;
}

export async function workspacePlans(ui, reveal) {
  ui.pause();
  const project = ui.draft.data;
  const current = () => project === ui.draft.data && !ui.old && !ui.session.active;
  try {
    const source = project.runtime ? project : { ...project, runtime: { addressing: 'legacy' } };
    const request = splitWorkspace(source, ui.draft.workspace);
    const plans = request.snapshot.plans ??= [];
    const active = plans.find(p => p.id === request.planId);
    let name = '', error = '';
    const result = await showDialog('管理编排', (done, redraw) => html`<div class="lab-editor stack">
      ${active ? html`<div class="row wrap">
        ${field('编排名称', name, v => { name = v || ''; })}
        <button @click=${() => {
          try { done({ add: uniquePlan(plans, active, name) }); }
          catch (e) { error = e.message; redraw(); }
        }}>保存当前编排</button></div>` : nothing}
      ${error ? html`<div role="alert" class="bad">${error}</div>` : nothing}
      <small>编排共用网络和已安装的程序，切换前保留当前修改。保存网络快照可带走全部编排。</small>
      ${plans.map(p => {
        const lab = p.lab === undefined ? request.snapshot.project.lab : p.lab;
        return html`<div class="row wrap" data-plan=${p.id}>
          <button class="grow" ?disabled=${p === active} aria-label=${'载入 ' + p.name}
            @click=${() => done({ load: p.id })}>${p.name}</button>
          <small>${layerNames[lab?.layer] || '整网'} · ${(p.inputs?.length || 0) + (p.flows?.length || 0)} 项输入 ·
            ${(p.actions?.length || 0) + (p.controls?.length || 0)} 项动作</small>
          ${p === active ? html`<strong>当前</strong>` : button('Trash2', '移除编排 ' + p.name, () => done({ remove: p.id }))}
        </div>`;
      })}
    </div>`, (done, back) => html`<input type="file" hidden accept=".json,application/json" aria-label="选择其他快照"
      @change=${e => { if (e.target.files[0]) done({ file: e.target.files[0] }); }}>
      <button class="push" @click=${e => e.currentTarget.previousElementSibling.click()}>从其他快照导入编排</button>
      <button @click=${back}>关闭</button>`);
    if (!result || !current()) return;
    const cap = ui.session.workspace?.limits.maxPlans ?? 25;
    if ((result.add || result.file) && plans.length >= cap) throw new Issue('编排数量已达上限，请先移除一份');
    let next = source;
    if (!project.runtime) delete next.scenes;
    if (result.load) {
      await requireWorkspace(ui);
      request.planId = result.load;
      next = checkDraft((await workspaceAPI('prepare', request)).project);
    } else if (result.add) plans.push(result.add);
    else if (result.file) {
      const snapshot = await bringPlan(ui, result.file, request.snapshot, current);
      if (!snapshot) return;
      request.snapshot = snapshot;
    } else request.snapshot.plans = plans.filter(p => p.id !== result.remove);
    if (!current()) return;
    const workspace = { request, project: next };
    ui.edit(q => {
      if (next === project) return;
      for (const key of Object.keys(q)) delete q[key];
      Object.assign(q, structuredClone(next));
    }, () => result.load ? reveal(ui) : toast(result.remove ? '已移除编排，可撤销' : '已保存到编排列表'), workspace);
  } catch (error) { toast(error.message, true); }
}
