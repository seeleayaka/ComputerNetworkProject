import { html, icon, showDialog, toast, nothing } from './ui.js';
import { users, localBound, slots, byId, createSlotVersion, templates } from './project.js';
import { roleEntries, roleTitle, effectiveId, addVersion } from './library.js';
import { bytes } from './contract.js';
import { previewRole } from './version-preview.js';
import { objectiveSummary } from './objective.js';

export const versionName = v => v ? `${v.name} · v${v.revision}` : '未绑定';
const owners = (p, v) => users(p, v.id).filter(n => effectiveId(p, n, v.slot) === v.id)
  .map(n => n.id).join('、') || '未启用';

const allPrograms = p => [...(p.protocols?.programs || []), ...(p.programs || []),
  ...(p.extensions || []).flatMap(x => x.programs.map(v => ({ ...v, extension: x.name })))];

export function reviewContent(p, previous, execute = false) {
  const roles = roleEntries(p.protocols?.roles);
  const local = p.nodes.flatMap(n => roleEntries(n.protocolRoles).map(r => ({ ...r, node: n.id })));
  const versions = allPrograms(p), originals = allPrograms(previous);
  return html`<div class="notice warning">${icon('ShieldQuestion', 20)}
    <div>Python 程序可使用本机权限。请核对源码、角色和设备绑定。${execute ? '确认后立即运行本次实验。' : '确认后仍需手动运行。'}</div>
  </div>
  ${objectiveSummary(p)}
  ${p.protocols ? html`<h3>协议库 · 全局选择</h3>
    <div class="review-grid">${roles.map(({ protocol, role, id }) =>
      html`<span>${roleTitle(protocol, role)} → <code>${id ?? '关闭'}</code></span>`)}
      ${!roles.length ? '未启用全局版本' : nothing}</div>
    ${!Object.hasOwn(p.protocols.roles.arp || {}, 'responder') ? html`<small>未覆盖的 ARP 应答端使用标准处理</small>` : nothing}` : nothing}
  ${local.length ? html`<h3>本机选择 · 优先于全局</h3>
    <div class="review-grid">${local.map(r => html`<span>${r.node} · ${roleTitle(r.protocol, r.role)} →
      <code>${r.id ?? '已关闭'}</code></span>`)}</div>` : nothing}
  ${p.extensions?.length ? html`<h3>自定义协议</h3>
    ${p.extensions.map(x => html`<p>${x.name} · ${x.id} → ${x.lower}　发送 ${x.send}　接收 ${x.receive}</p>`)}
    ${p.nodes.map(n => html`${Object.entries(n.extensionRoles || {}).map(([id, roles]) => html`
      <p>${n.id} · ${id} · ${Object.entries(roles).map(([r, v]) => (r === 'send' ? '发送 ' : '接收 ') + (v ?? '关闭')).join('、')}</p>`)}
      ${n.vlan ? html`<p>${n.id} · 端口处理 ${n.vlan.protocol}</p>` : nothing}`)}` : nothing}
  <h3>设备绑定</h3>
  <div class="review-grid">${p.nodes.filter(n => slots[n.type]).map(n =>
    html`<span>${n.id} · ${slots[n.type]} → <code>${effectiveId(p, n, slots[n.type]) === null ? '已关闭' : effectiveId(p, n, slots[n.type]) || '未绑定'}</code></span>`)}
    ${p.nodes.every(n => !slots[n.type]) ? '没有单机绑定' : nothing}</div>
  <h3>Python 源码 · ${versions.length} 个版本</h3>
  ${versions.length === 0 ? html`<p class="muted">当前工程没有附带 Python 源码。</p>` : nothing}
  ${versions.map((v, i) => {
    const old = byId(originals, v.id);
    const used = [...roles, ...local].filter(r => r.id === v.id)
      .map(r => (r.node || '全局') + ' · ' + roleTitle(r.protocol, r.role)).join('、');
    const changed = old && ['name', 'source', 'protocol', 'slot', 'revision'].some(key => old[key] !== v[key]);
    return html`<details class="source" ?open=${i === 0 || changed}>
      <summary>${versionName(v)} · ${v.id} <span class="tag">${!old ? '新增' : changed ? '内容有变化' : '与原版本一致'}</span></summary>
      <p>${v.extension || (v.protocol ? (used || v.protocol + ' · 未启用') : '槽 ' + v.slot + ' · ' + owners(p, v))} · ${bytes(v.source)} B</p>
      ${changed ? html`<details><summary>查看原版本</summary><pre>${old.source}</pre></details>` : nothing}
      <pre>${v.source}</pre>
    </details>`;
  })}`;
}

export function review(p, previous, importing = false, execute = false) {
  return showDialog(importing ? '导入前审阅' : '审阅本轮程序', reviewContent(p, previous, execute),
    (done, back) => html`<button @click=${back}>取消</button>
      ${importing ? html`<button @click=${() => done('draft')}>仅导入草稿</button>` : nothing}
      <button class="primary" @click=${() => done('trust')}>${icon('ShieldCheck')}${importing ? '信任并导入' : execute ? '信任并运行' : '确认信任源码'}</button>`, 'wide');
}

export function sourceOffset(text, line, column) {
  const lines = text.split('\n');
  const index = Math.max(0, Math.min((line || 1) - 1, lines.length - 1));
  const start = lines.slice(0, index).reduce((offset, s) => offset + s.length + 1, 0);
  return start + [...lines[index]].slice(0, Math.max((column || 1) - 1, 0)).join('').length;
}

async function enhance(parent, input, source, offset, changed) {
  try {
    if (!window.StudioPython) {
      await new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = './codemirror.js';
        script.onload = resolve;
        script.onerror = reject;
        document.head.append(script);
      });
    }
    if (!parent.isConnected || input.value !== source) return;
    const destroy = window.StudioPython.mount(parent, source, offset, changed);
    input.hidden = true;
    return destroy;
  } catch {
    if (parent.isConnected) {
      parent.querySelector('.cm-editor')?.remove();
      input.hidden = false;
      parent.closest('dialog').querySelector('[role=status]').textContent = '已切换至纯文本编辑器，保存和行号定位仍可使用';
    }
  }
}

export async function editCode(ui, id, shared = false, error = null) {
  const project = ui.draft.data;
  const node = byId(project.nodes, id);
  if (!node || !slots[node.type]) return;
  const slot = slots[node.type];
  const version = localBound(project, node);
  const refs = shared && version ? users(project, version.id) : [node];
  const initial = version?.source ?? templates.find(v => v.slot === slot).source;
  return editSource(ui, {
    title: `${id} · ${slot} · ${shared ? '更新共享模板' : '仅修改本设备'}`,
    version, initial, error,
    options: html`<div class="row wrap"><span>预选应用对象，保存不切换</span>${refs.map(n =>
      html`<label class="toggle"><input type="checkbox" checked .value=${n.id} ?disabled=${!shared}>${n.id}</label>`)}</div>`,
    commit(modal, source) {
      const ids = [...modal.querySelectorAll('input[type=checkbox]:checked')].map(el => el.value);
      if (!ids.length) throw new Error('请选择需要更新的设备');
      if (source === initial && version && !shared && !error) return false;
      let saved;
      ui.rememberDraft();
      ui.draft.edit(p => { saved = createSlotVersion(p, id, source); });
      ui.savedSlot = { id: saved, nodeId: id, targets: ids, draft: ui.draft.data };
      return true;
    },
  });
}

export function editLibraryCode(ui, protocol, role, version, error = null) {
  return editSource(ui, {
    title: roleTitle(protocol, role) + ' · 复制编辑', version, initial: version.source, error,
    options: html`<div class="row wrap library-save">
      <label>版本名称 <input name="version" .value=${version.name} autocomplete="off"></label>
      <small>保存到协议库后可单独试运行。设备的现有选择保持不变。</small></div>`,
    commit(modal, source) {
      const name = modal.querySelector('[name=version]').value;
      let id;
      ui.rememberDraft();
      ui.draft.edit(p => { id = addVersion(p, protocol, role, { ...version, name, source }, false); });
      previewRole(ui, id);
      return true;
    },
  });
}

export async function editSource(ui, { title, version, initial, error, options, commit }) {
  const offset = sourceOffset(initial, error?.line, error?.column);
  let source = initial;
  const modal = document.querySelector('#modal');
  if (modal.open) return;
  ui.pause();
  const warn = message => {
    const notice = modal.querySelector('[role=alert]');
    notice.textContent = message;
    notice.scrollIntoView({ block: 'nearest' });
  };
  const save = done => {
    if (bytes(source) > 65536) return warn('源码超过 64 KiB，请精简后再保存');
    try {
      done(commit(modal, source) ? 'saved' : null);
    } catch (err) {
      warn(err.message + ' ' + (err.path || ''));
    }
  };
  const cancel = done => {
    const name = modal.querySelector('[name=version]');
    if (source === initial && (!name || name.value === version.name)) return done(null);
    modal.querySelector('.unsaved').hidden = false;
    modal.querySelector('.actions').hidden = true;
  };
  const dialog = showDialog(title,
    html`<div class="row wrap"><strong>${versionName(version)}</strong><span class="tag">只读原版</span>
      <span class="muted">保存时创建新版本，保留原版。</span></div>
      ${options}
      ${error ? html`<div class="notice error">${error.message}${error.line ? ' · 第 ' + error.line + ' 行' : ''}
        ${error.column ? '第 ' + error.column + ' 列' : ''}</div>` : nothing}
      <div class="bad" role="alert"></div>
      <div class="muted" role="status"></div>
      <div class="editor"><textarea aria-label="Python 源码" spellcheck="false" .value=${initial}></textarea></div>`,
    (done, back) => html`<span class="byte-count muted">${bytes(initial)} / 65536 B</span>
      <div class="row actions"><button @click=${back}>取消</button>
        <button class="primary" @click=${() => save(done)}>${icon('Save')}保存新版本</button></div>
      <div class="row unsaved" hidden><b>源码尚未保存</b>
        <button @click=${() => {
          modal.querySelector('.unsaved').hidden = true;
          modal.querySelector('.actions').hidden = false;
        }}>继续编辑</button>
        <button @click=${() => done(null)}>放弃修改</button>
        <button class="primary" @click=${() => save(done)}>保存</button>
      </div>`, 'code-dialog', cancel);
  const input = modal.querySelector('textarea');
  const changed = value => {
    source = value;
    modal.querySelector('[role=alert]').textContent = '';
    const count = modal.querySelector('.byte-count');
    count.textContent = `${bytes(value)} / 65536 B`;
    count.classList.toggle('bad', bytes(value) > 65536);
  };
  input.oninput = () => changed(input.value);
  input.focus();
  input.setSelectionRange(offset, offset);
  const enhancement = enhance(modal.querySelector('.editor'), input, initial, offset, changed);
  const result = await dialog;
  enhancement.then(destroy => destroy?.());
  if (result === 'saved') {
    ui.changed();
    toast('已创建新版本，请重新审阅源码');
  }
}
