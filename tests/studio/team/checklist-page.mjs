// Embedded directly in the offline document by checklist.mjs.
export function renderChecklist({ version, assignments, pages, callbackNote }) {
  const root = document.getElementById('root');
  const states = ['未测', '通过', '失败', '阻塞'];
  const experience = ['未记录', '独立完成', '需要提示', '找不到'];
  const key = 'netlab-team-' + version + '-v1:';
  const esc = s => String(s ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;').replaceAll('"', '&quot;');
  const byId = id => document.getElementById(id);
  const byRole = name => assignments.find(a => a.role === name);
  const saved = new Map();
  const sections = new Map();
  let role, group, status, query, failed = false;
  const storage = (id, data) => {
    try {
      if (data === undefined) return JSON.parse(localStorage.getItem(key + id) ?? 'null');
      localStorage.setItem(key + id, JSON.stringify(data));
    } catch { failed = true; }
    return null;
  };
  const notice = () => {
    byId('stored').textContent = failed ? '当前浏览器无法保存进度，请及时导出' : '进度仅保存在本机浏览器';
    byId('stored').classList.toggle('warn', failed);
  };
  const valid = (arr, v) => arr.includes(v) ? v : arr[0];
  const read = name => {
    if (saved.has(name)) return saved.get(name);
    const data = storage(name);
    const items = {};
    for (const row of byRole(name).tasks) {
      const obj = data?.[row.id];
      items[row.id] = {
        status: valid(states, obj?.status), attempt: valid(experience, obj?.attempt),
        note: typeof obj?.note === 'string' ? obj.note : '',
      };
    }
    saved.set(name, items);
    return items;
  };
  const options = (arr, selected) => arr.map(v => '<option' + (v === selected ? ' selected' : '') + '>' +
    esc(v) + '</option>').join('');
  const roleButtons = assignments.map(a => '<button data-role="' + a.role + '">' + a.role + '</button>').join('');
  const menus = pages.map(p => '<a href="#' + p.key + '">' + p.name + '</a>').join('');
  const assigned = () => byRole(role).tasks;
  const incomplete = r => r.status !== states[0] && (!r.note.trim() || r.attempt === experience[0]);
  const pending = () => assigned().filter(t => incomplete(read(role)[t.id])).map(t => t.id);
  const counts = () => states.map(value => Object.values(read(role)).filter(item => item.status === value).length);
  const groupNames = () => [...new Set(assigned().map(t => t.group))];
  const fileTitle = () => 'NetLab · ' + role + ' · ' + byRole(role).title;

  root.innerHTML = [
    '<header><div class="bar"><div class="brand">NetLab <span>测试目录</span></div>',
    '<nav aria-label="说明">' + menus + '</nav>',
    '<button class="primary" id="export">导出结果</button></div></header>',
    '<div class="grid"><aside><section class="switch"><strong>选择自己的分工</strong>',
    '<div class="roles">' + roleButtons + '</div></section>',
    '<div class="score"><div class="spread"><strong>已填写状态</strong><span id="count"></span></div>',
    '<progress id="progress" aria-label="已判断项目"></progress><div id="summary"></div></div>',
    '<nav id="toc" aria-label="步骤分组"></nav><p id="stored"></p></aside>',
    '<section class="main"><div class="eyebrow">工作台 ' + version + '　/　清单 R2　/　上手与功能复测</div>',
    '<h1 id="title"></h1><div class="intro" id="intro"></div>',
    '<div class="filters"><input type="search" aria-label="搜索检查项" id="query" placeholder="搜索编号、样例或操作">',
    '<select id="status" aria-label="按状态筛选">' + options(['全部状态', ...states, '需补记录']) + '</select>',
    '<button id="next">下一项未测 ↓</button></div>',
    '<div id="context" class="spread"><span id="found" aria-live="polite"></span>',
    '<button id="clear">清除筛选</button></div>',
    '<div id="list"></div><p id="empty" hidden>没有匹配的检查项。可以清除筛选，或换一个搜索词。</p>',
    '</section></div>',
    '<dialog aria-labelledby="doc-title" id="doc"><div class="doc-head"><strong id="doc-title"></strong>',
    '<button id="dismiss">返回检查表</button></div><article id="reading"></article></dialog>',
  ].join('');

  const filter = () => {
    let visible = 0;
    const data = read(role);
    const terms = query.trim().toLowerCase().split(/\s+/);
    for (const t of assigned()) {
      const r = data[t.id];
      const matches = (group === '' || group === t.group) &&
        (status === '全部状态' || status === r.status ||
        (status === '需补记录' && incomplete(r))) &&
        terms.every(w => (Object.values(t).join(' ') + ' ' + r.note).toLowerCase().includes(w));
      byId(t.id).hidden = !matches;
      if (matches) visible++;
    }
    for (const box of sections.values()) box.hidden = !box.querySelector('.task:not([hidden])');
    for (const button of byId('toc').children) button.setAttribute('aria-pressed', String(button.value === group));
    byId('found').textContent = (group || '全部步骤') + '　' + visible + ' 项';
    byId('empty').hidden = visible > 0;
    byId('clear').hidden = !query && !group && status === '全部状态';
  };
  const reset = () => {
    group = query = byId('query').value = '';
    status = byId('status').value = '全部状态';
    filter();
  };
  const progress = () => {
    const data = read(role);
    const nums = counts();
    const total = assigned().length;
    byId('progress').max = total;
    byId('progress').value = total - nums[0];
    byId('count').textContent = (total - nums[0]) + ' / ' + total;
    const missing = pending().length;
    byId('summary').textContent = states.map((v, i) => v + ' ' + nums[i]).join('　') +
      (missing ? '　需补记录 ' + missing : '');
    byId('next').disabled = !nums[0];
    byId('toc').querySelectorAll('button').forEach(b => {
      const tasks = assigned().filter(t => !b.value || b.value === t.group);
      b.lastElementChild.textContent = tasks.filter(t => data[t.id].status !== states[0]).length + '/' + tasks.length;
    });
    notice();
  };
  function task(t, r) {
    const select = (title, field, items) => '<label>' + title + '<select data-field="' + field +
      '" aria-label="' + t.id + ' ' + title + '">' + options(items, r[field]) + '</select></label>';
    return [
      '<article class="task" tabindex="-1" id="' + t.id + '" data-status="' + r.status + '">',
      '<div class="step"><strong>' + t.id + '</strong><div>' + esc(t.task) + '</div></div>',
      '<div class="expected"><b>通过标准</b>' + esc(t.criterion) + '</div>',
      '<div class="proof"><b>留下证据</b>' + esc(t.proof) + '</div>',
      '<div class="entry">', select('功能', 'status', states), select('第一次使用', 'attempt', experience),
      '<label>实际与证据<textarea data-field="note" rows="2" aria-label="' + t.id + ' 实际与证据"',
      ' placeholder="记事件号、实际值、截图名或卡点">' + esc(r.note) + '</textarea></label></div></article>',
    ].join('');
  }
  function selectRole(name) {
    role = name;
    const info = byRole(name);
    const data = read(role);
    storage('last', role);
    byId('title').textContent = role + ' · ' + info.title;
    byId('intro').innerHTML = '第一次先看 <a href="#README">测试说明</a>。先做 C-01 至 C-06，个人任务完成后再做 C-07 至 C-10。' +
      '<p>' + esc(info.intro.replace(/^(先做|做完)?共同 C-01 至 C-06\s*(后开始。|后，|。)/, '')) + '</p>';
    document.querySelectorAll('[data-role]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.role === role)));
    byId('toc').innerHTML = ['', ...groupNames()].map(group => '<button value="' + esc(group) +
      '"><span>' + esc(group || '全部步骤') + '</span><small></small></button>').join('');
    byId('list').replaceChildren();
    sections.clear();
    for (const t of assigned()) {
      if (!sections.has(t.group)) {
        const part = document.createElement('section');
        part.innerHTML = '<h2>' + esc(t.group) + '</h2>' +
          (t.id === 'RCB-01' ? '<p class="intro">' + esc(callbackNote) + '</p>' : '');
        sections.set(t.group, part);
      }
      const part = sections.get(t.group);
      part.insertAdjacentHTML('beforeend', task(t, data[t.id]));
      if (t.id === 'D2-14') {
        const aside = document.createElement('a');
        aside.href = '#回调检查';
        aside.textContent = '打开 17 项回调检查';
        part.lastElementChild.querySelector('.proof').append('　', aside);
      }
    }
    byId('list').append(...sections.values());
    reset();
    progress();
    window.scrollTo(0, 0);
  }

  function exportResult() {
    const data = read(role);
    const stamp = new Date();
    const title = fileTitle();
    const nums = counts();
    const rows = assigned().map(t => {
      const r = data[t.id];
      return '<section><h2>' + t.id + ' · ' + esc(t.group) + '</h2><p>' + esc(t.task) +
        '</p><p>通过标准　' + esc(t.criterion) + '</p><strong>功能　' + esc(r.status) + '　　　首次使用　' +
        esc(r.attempt) + '</strong><p class="actual">' + esc(r.note.trim() || '未填实际情况') + '</p></section>';
    }).join('');
    const report = [
      '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>' + esc(title) + '</title>',
      '<meta name="viewport" content="width=device-width,initial-scale=1">',
      '<meta http-equiv="Content-Security-Policy" content="default-src \'none\';style-src \'unsafe-inline\'">',
      '<style>body{max-width:840px;margin:28px auto;padding:0 20px;color:#222;font:15px/1.65 system-ui, sans-serif;',
      'overflow-wrap:anywhere}h1{font-size:23px}h2{font-size:16px}section{break-inside:avoid;border-top:1px solid #ccc;',
      'padding:8px 0}.actual{border-left:3px solid #aaa;padding-left:12px;white-space:pre-wrap}</style><body>',
      '<h1>' + esc(title) + '</h1><p>工作台 ' + version + '　·　' + esc(stamp.toLocaleString()) + '　·　个人测试记录 R2</p>',
      '<p>' + states.map((s, i) => s + ' ' + nums[i]).join('　') + '</p>',
      '<p>首次使用　' + experience.map(v => v + ' ' + Object.values(data).filter(r => r.attempt === v).length).join('　') + '</p>',
      '<p>已填状态、需补记录　' + (pending().join('、') || '无') + '</p>',
      '<p>含本人的全部检查项，不受筛选影响。截图、快照和实验记录需另附。</p>', rows, '</body></html>',
    ].join('');
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([report], { type: 'text/html;charset=utf-8' }));
    link.download = 'NetLab-' + role + '-' + stamp.toISOString().replace(/\D/g, '').slice(0, 14) + '.html';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 5000);
  }

  const dialog = byId('doc');
  function navigate(key) {
    const guide = pages.find(p => p.key === key);
    if (guide) {
      byId('reading').innerHTML = guide.body;
      byId('doc-title').textContent = guide.name;
      byId('reading').scrollTop = 0;
      if (!dialog.open) dialog.showModal();
      return;
    }
    dialog.close();
    if (/^(D[12]|E[12]|C|RCB)-\d\d$/.test(key)) {
      const prefix = key.split('-')[0];
      const owner = prefix === 'C' ? role : prefix === 'RCB' ? 'D2' : prefix;
      if (owner !== role) selectRole(owner);
      reset();
      const target = byId(key);
      target.scrollIntoView({ block: 'center' });
      target.focus({ preventScroll: true });
      return;
    }
    if (byRole(key) || key === '回调检查' && role !== 'D2') selectRole(key === '回调检查' ? 'D2' : key);
    reset();
    const id = key === '回调检查' ? 'RCB-01' : key === '共同' ? 'C-01' : role + '-01';
    if (key === '回调检查') {
      group = assigned().find(t => t.id === id).group;
      filter();
    }
    byId(id).scrollIntoView({ block: 'center' });
  }
  root.addEventListener('click', event => {
    const anchor = event.target.closest('a[href^="#"]');
    if (anchor) {
      event.preventDefault();
      navigate(decodeURIComponent(anchor.hash.slice(1)));
    }
  });
  byId('dismiss').onclick = () => dialog.close();
  byId('export').onclick = exportResult;
  document.querySelectorAll('[data-role]').forEach(b => b.onclick = () => selectRole(b.dataset.role));
  byId('toc').onclick = event => {
    const button = event.target.closest('button');
    if (!button) return;
    group = button.value;
    filter();
    window.scrollTo(0, 0);
  };
  byId('query').oninput = e => { query = e.target.value; filter(); };
  byId('status').onchange = e => { status = e.target.value; filter(); };
  byId('clear').onclick = reset;
  byId('next').onclick = () => {
    const next = assigned().find(t => read(role)[t.id].status === states[0]);
    if (!next) return;
    reset();
    byId(next.id).scrollIntoView({ block: 'center' });
    byId(next.id).querySelector('select').focus({ preventScroll: true });
  };
  byId('list').oninput = event => {
    const el = event.target;
    if (!el.dataset.field) return;
    const card = el.closest('.task');
    const data = read(role);
    data[card.id][el.dataset.field] = el.value;
    card.dataset.status = data[card.id].status;
    storage(role, data);
    progress();
  };
  // In a filtered view the same row stays available while a tester records evidence.
  byId('list').onfocusout = event => {
    const card = event.target.closest('.task');
    if (!card || card.contains(event.relatedTarget)) return;
    if (status !== '全部状态' || query) filter();
  };
  const last = storage('last');
  selectRole(byRole(last) ? last : assignments[0].role);
}
