import { html, icon, button, deviceIcon, field, select, toggle, showDialog, nothing, toast } from './ui.js';
import { addNodes, byId, types, nextId, endpoint } from './project.js';

const tools = [['devices', 'Boxes', '设备'], ['flows', 'Send', '发包'], ['clock', 'Timer', '时序']];
const open = (ui, tab) => { ui.left = tab; ui.draw(); };

export async function batch(ui) {
  const remaining = ui.session.budget.maxNodes - ui.data.nodes.length;
  const counts = Object.fromEntries(Object.keys(types).map(t => [t, 0]));
  const change = (type, value) => {
    counts[type] = value || 0;
    document.querySelector('#total').textContent = Object.values(counts).reduce((a, b) => a + b, 0);
  };
  const result = await showDialog('批量添加设备', html`<p class="muted">设备总上限 ${ui.session.budget.maxNodes} 台，当前还可添加 ${remaining} 台。新设备不自动接线。</p>
    ${Object.entries(types).map(([type, text]) => html`<div class="row batch">
      ${deviceIcon(type, 45)}${field(text + '数量', 0, value => change(type, value), { min: 0, required: true })}
    </div>`)}
    <p id="batch-error" class="bad" role="alert"></p>`,
  (done, back) => html`<span class="push">共 <b id="total">0</b> 台</span><button @click=${back}>取消</button>
    <button class="primary" @click=${() => {
      try {
        const data = structuredClone(ui.draft.data);
        addNodes(data, counts, null, ui.session.budget);
        done(counts);
      } catch (err) {
        document.querySelector('#batch-error').textContent = err.message;
      }
    }}>放入画布</button>`);
  if (result) ui.add(result);
}

function devices(ui) {
  const p = ui.data;
  const limit = ui.session.budget;
  return html`<section>
    <div class="section-title"><h3>设备库</h3><button class="text" @click=${() => ui.batch()}>${icon('Plus', 14)}批量</button></div>
    <div class="palette">
      ${Object.entries(types).map(([type, name]) => html`<div class="device-row ${ui.tool === type ? 'active' : ''}">
        <button class="device-type" aria-label="放置${name}" draggable="true" @dragstart=${e => {
          e.dataTransfer.setData('application/x-lab-node', type);
          e.dataTransfer.effectAllowed = 'copy';
        }} @click=${() => ui.choose(type)}>
          ${deviceIcon(type, 39)}<span>${name}<small>${{ host: 'Host', switch: 'Switch', router: 'Router' }[type]}</small></span>
          <em>${p.nodes.filter(n => n.type === type).length}</em></button>
        ${button('Plus', '添加' + name, () => ui.add({ [type]: 1 }))}
      </div>`)}
    </div>
    <button class="full ${ui.tool === 'cable' ? 'active' : ''}" @click=${() => ui.choose('cable')}>
      ${icon('Cable')}连接端口 <kbd>C</kbd></button>
    <div class="usage"><span>设备 <b>${p.nodes.length}</b> / ${limit.maxNodes}</span>
      <span>链路 <b>${p.links.length}</b> / ${limit.maxLinks}</span></div>
  </section>
  <section><h3>实验配置</h3>
    ${[['flows', 'Send', '业务流', p.flows.length], ['clock', 'Timer', '定时动作', p.actions.length]].map(([id, glyph, label, count]) =>
      html`<button class="row-link" @click=${() => open(ui, id)}>${icon(glyph)}${label}<small>${count}</small>${icon('ChevronRight', 14)}</button>`)}
    ${p.settings.dropOnce ? html`<button class="row-link bad" @click=${() => open(ui, 'clock')}>${icon('Unplug')}已设置丢片</button>` : nothing}
  </section>`;
}

function flows(ui) {
  const p = ui.data;
  const hosts = p.nodes.filter(n => n.type === 'host').map(n => [n.id, n.id]);
  const total = p.flows.reduce((s, f) => s + f.count, 0);
  const add = () => {
    if (hosts.length < 2) return toast('请先放置两台主机', true);
    ui.edit(data => data.flows.push({ id: nextId(data.flows, 'F'), source: hosts[0][0], target: hosts.at(-1)[0],
      startMs: 250, intervalMs: 500, count: 1, ipBytes: 128, ttl: 64, df: false }));
  };
  return html`<section>
    <div class="section-title"><h3>UDP 业务流</h3>${button('Plus', '添加业务流', add, 'soft')}</div>
    <p class="muted">原报 ${total} / ${ui.session.budget.maxPackets} 份</p>
    ${p.flows.map((flow, index) => {
      const set = k => value => ui.edit(data => { data.flows[index][k] = value; });
      const num = (k, text, min, max, unit) => field(text, flow[k], set(k), { min, max, unit, required: true });
      const host = (k, text) => {
        const invalid = !hosts.some(([id]) => id === flow[k]);
        const options = invalid ? [[flow[k], '失效 · ' + flow[k]], ...hosts] : hosts;
        return html`<label class="field ${invalid ? 'bad' : ''}">${text}${select(text, flow[k], options, set(k))}</label>`;
      };
      return html`<div class="config">
        <div class="section-title"><strong>${flow.id}</strong>
          ${button('Trash2', '删除业务流 ' + flow.id, () => ui.edit(q => q.flows.splice(index, 1)))}</div>
        <div class="fields">
          ${host('source', '源主机')}
          ${host('target', '目标主机')}
          ${num('startMs', '起点 (ms)', 0, 90000)}
          ${num('intervalMs', '间隔 (ms)', 1)}
          ${num('count', '原报数', 1, 60)}
          ${num('ipBytes', 'IP 总长 (B)', 32, 1500)}
          ${num('ttl', 'TTL', 1, 255)}
          ${toggle('DF', flow.df, set('df'))}
        </div>
      </div>`;
    })}
    ${!p.flows.length ? html`<p class="explain">选择两台主机建立单向通信。无业务流时可单独观察控制报文。</p>` : nothing}
    <button class="full" @click=${add}>${icon('Plus')}新增业务流</button>
  </section>`;
}

function clock(ui) {
  const p = ui.data;
  const s = p.settings, drop = s.dropOnce;
  const set = key => value => ui.edit(q => { q.settings[key] = value; });
  const add = () => {
    if (!p.links.length) return toast('请先连接设备', true);
    const link = byId(p.links, ui.link) || p.links[0];
    ui.edit(q => q.actions.push({ linkId: link.id, tMs: 5000, up: false }));
  };
  return html`<section><h3>仿真时序</h3><div class="stack">
    ${field('RIP 周期', s.periodMs, set('periodMs'), { min: 1000, max: 4000, unit: 'ms', required: true })}
    ${field('预热时长', s.warmupMs, set('warmupMs'), { min: 0, max: 10000, unit: 'ms', required: true })}
    ${toggle('冷启动 ARP', s.coldArp, set('coldArp'))}
    ${!s.coldArp ? html`<small>ARP 预热至少需要 1650 ms</small>` : nothing}
  </div></section>
  <section><div class="section-title"><h3>定时动作</h3>${button('Plus', '添加定时动作', add, 'soft')}</div>
    ${p.actions.map((a, i) => {
      const update = key => value => ui.edit(q => { q.actions[i][key] = value; });
      const options = p.links.map(l => [l.id, l.id]);
      if (!byId(p.links, a.linkId)) options.unshift([a.linkId, '失效 · ' + a.linkId]);
      return html`<div class="config">
        <div class="row">${select('定时链路', a.linkId, options, update('linkId'), 'grow')}
          ${button('Trash2', '删除动作 ' + (i + 1), () => ui.edit(q => q.actions.splice(i, 1)))}</div>
        <div class="fields">${field('时刻 (ms)', a.tMs, update('tMs'), { min: -10000, max: 90000, required: true })}
          <label class="field">状态${select('通断', a.up, [['false', '断开'], ['true', '接通']], v => update('up')(v === 'true'))}</label>
        </div></div>`;
    })}
    <button class="full" @click=${add}>${icon('Plus')}新增动作</button>
  </section>
  <section><h3>单次丢片</h3>
    ${drop ? html`<p>${drop.flowId} · 原报 #${drop.ordinal}</p>
      <p>${endpoint(drop)} · 第 ${drop.fragmentIndex} 片</p>
      <button @click=${() => ui.edit(q => { delete q.settings.dropOnce; })}>${icon('Trash2')}清除条件</button>` :
      html`<p class="explain">在协议详情中选中分片事件，指定下一轮要丢弃的片。</p>`}
  </section>`;
}

export function setupPanel(ui) {
  return html`<aside class="left ${ui.panel === 'left' ? 'visible' : ''}">
    <div class="tabs compact">
      ${tools.map(([id, glyph, text]) => html`<button class=${ui.left === id ? 'active' : ''}
        @click=${() => open(ui, id)}>${icon(glyph, 15)}${text}</button>`)}
      ${button('X', '收起工具栏', () => ui.setPanel(''), 'mobile')}
    </div>
    <div class="scroll">
      ${ui.old ? html`<section><p class="explain">正在查看上一轮不可编辑的工程快照。</p>
        <button class="full" @click=${() => ui.showDraft()}>继续编辑当前工程</button></section>` :
        ui.left === 'devices' ? devices(ui) : ui.left === 'flows' ? flows(ui) : clock(ui)}
    </div>
    <div class="bottom"><button class="full" @click=${() => ui.help()}>${icon('CircleHelp')}操作指南 <kbd>?</kbd></button></div>
  </aside>`;
}
