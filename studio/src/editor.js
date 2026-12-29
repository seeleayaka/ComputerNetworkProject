import { html, icon, showDialog, toast, nothing } from './ui.js';
import { users, bound, slots, byId, saveVersion, templates } from './project.js';
import { bytes } from './contract.js';

export const versionName = v => v ? `${v.name} · v${v.revision}` : '未绑定';
const owners = (p, v) => users(p, v.id).map(n => n.id).join('、') || '未引用';

export function reviewContent(p, previous) {
  return html`<div class="notice warning">${icon('ShieldQuestion', 20)}
    <div>Python 程序可使用本机权限。请核对来源和每个设备的绑定。确认信任后，仍需手动点击运行。</div>
  </div>
  <h3>设备绑定</h3>
  <div class="tags">${p.nodes.filter(n => slots[n.type]).map(n =>
    html`<span class="chip">${n.id} · ${slots[n.type]} → ${bound(p, n)?.id || '未绑定'}</span>`)}
    ${p.nodes.every(n => !slots[n.type]) ? '没有可编程设备' : nothing}</div>
  <h3>Python 源码 · ${p.programs.length} 个版本</h3>
  ${p.programs.length === 0 ? html`<p class="muted">当前工程没有附带 Python 源码。</p>` : nothing}
  ${p.programs.map((v, i) => {
    const old = byId(previous.programs, v.id);
    const changed = old && (old.source !== v.source || old.slot !== v.slot || old.revision !== v.revision);
    return html`<details class="source" ?open=${i === 0 || changed}>
      <summary>${versionName(v)} · ${v.id} <span class="tag">${!old ? '新增' : changed ? '内容有变化' : '与原版本一致'}</span></summary>
      <p>槽 ${v.slot} · ${owners(p, v)} · ${bytes(v.source)} B</p>
      ${changed ? html`<details><summary>查看原版本</summary><pre>${old.source}</pre></details>` : nothing}
      <pre>${v.source}</pre>
    </details>`;
  })}`;
}

export function review(p, previous, importing = false) {
  return showDialog(importing ? '导入前审阅' : '审阅本轮程序', reviewContent(p, previous),
    (done, back) => html`<button @click=${back}>取消</button>
      ${importing ? html`<button @click=${() => done('draft')}>仅导入草稿</button>` : nothing}
      <button class="primary" @click=${() => done('trust')}>${icon('ShieldCheck')}${importing ? '信任并导入' : '确认信任源码'}</button>`, 'wide');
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
  const version = bound(project, node);
  const refs = shared && version ? users(project, version.id) : [node];
  const initial = version?.source ?? templates.find(v => v.slot === slot).source;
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
    const ids = [...modal.querySelectorAll('input[type=checkbox]:checked')].map(el => el.value);
    if (!ids.length) return warn('请选择需要更新的设备');
    if (bytes(source) > 65536) return warn('源码超过 64 KiB，请精简后再保存');
    if (source === initial && version && !shared && !error) return done(null);
    try {
      ui.draft.edit(p => saveVersion(p, id, source, ids));
      done('saved');
    } catch (err) {
      warn(err.message + ' ' + (err.path || ''));
    }
  };
  const cancel = done => {
    if (source === initial) return done(null);
    modal.querySelector('.unsaved').hidden = false;
    modal.querySelector('.actions').hidden = true;
  };
  const dialog = showDialog(`${id} · ${slot} · ${shared ? '更新共享模板' : '仅修改本设备'}`,
    html`<div class="row wrap"><strong>${versionName(version)}</strong><span class="tag">只读原版</span>
      <span class="muted">保存时创建新版本，旧版可从绑定列表恢复。</span></div>
      <div class="row wrap"><span>保存后切换</span>${refs.map(n =>
        html`<label class="toggle"><input type="checkbox" checked .value=${n.id} ?disabled=${!shared}>${n.id}</label>`)}</div>
      ${error ? html`<div class="notice error">${error.message} · 第 ${error.line ?? '—'} 行，第 ${error.column ?? '—'} 列</div>` : nothing}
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
