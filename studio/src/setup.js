import { html, icon, button, deviceIcon, field, select, toggle, showDialog, nothing, toast } from './ui.js';
import { addNodes, byId, types, nextFlowId, setFlow, endpoint } from './project.js';
import { experiments } from './contrast-view.js';
import { challengePanel } from './study-view.js';
import { extensionTraffic } from './extension-setup.js';
import { trafficFor, byKey } from './extension-model.js';

const tools = [['devices', 'Network', '设备'], ['flows', 'Send', '发包'], ['clock', 'Clock3', '时序']];
function open(ui, tab) {
  ui.pause();
  if (tab === 'devices' && ui.left === 'devices') ui.palette = !ui.palette;
  ui.left = tab;
  ui.draw();
  document.querySelector('.left .scroll')?.scrollTo(0, 0);
}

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

const symbols = { host: 'Monitor', router: 'CirclePlus', switch: 'RectangleEllipsis' };
function devices(ui) {
  const p = ui.data;
  const ordered = ['router', 'switch', 'host'].flatMap(t => p.nodes.filter(n => n.type === t));
  return html`${experiments(ui)}
    <section class="devices">
      <div class="section-title"><h3>网络设备</h3>
        ${button(ui.palette ? 'Minus' : 'Plus', ui.palette ? '收起设备库' : '展开设备库',
          () => { ui.palette = !ui.palette; ui.draw(); })}
      </div>
      ${ui.palette ? html`<div class="palette">
        ${Object.entries(types).map(([type, name]) => html`<div class="device-row ${ui.tool === type ? 'active' : ''}">
          <button class="device-type" aria-label="放置${name}" draggable="true" title="拖入画布或点击放置${name}"
            @dragstart=${e => {
              e.dataTransfer.setData('application/x-lab-node', type);
              e.dataTransfer.effectAllowed = 'copy';
            }} @click=${() => ui.choose(type)}>
            ${deviceIcon(type, 32)}<span>${name}</span></button>
          ${button('Plus', '添加' + name, () => ui.add({ [type]: 1 }))}
        </div>`)}
        <div class="row">
          <button class="text" @click=${() => ui.batch()}>${icon('Plus', 14)}批量</button>
          <button class="text right" @click=${() => ui.choose('cable')}>${icon('Cable', 14)}连接端口</button>
        </div>
      </div>` : nothing}
      ${ordered.map(n => html`<button class="row-link node-row" aria-label="查看设备 ${n.id}"
        aria-pressed=${ui.selected.includes(n.id) && (ui.picked || ui.dock === 'device')}
        title="${n.id} · ${types[n.type]}" @click=${() => {
          ui.view = 'topology';
          ui.panel = '';
          ui.select(n.id);
        }}>
        ${icon(symbols[n.type])}<span>${n.id}</span><small>${types[n.type]}</small>
      </button>`)}
      ${!p.nodes.length && !ui.palette ? html`<button class="row-link" @click=${() => open(ui, 'devices')}>${icon('Plus')}添加设备</button>` : nothing}
    </section>`;
}

function trafficFields(p, flow, set) {
  const t = flow.traffic;
  const setValue = key => value => {
    const next = { ...t, [key]: value };
    if (value === null) delete next[key];
    set(next);
  };
  const change = kind => set(kind.startsWith('ext:') ? trafficFor(byKey(p, kind.slice(4))) :
    kind === 'udp' ? { kind, srcPort: 40000, dstPort: 9000 } :
    kind === 'echo' ? { kind, reply: true } : kind === 'dns' ? { kind, name: 'lab.test', answerIp: '192.0.2.7' } : undefined);
  const port = (key, name) => field(name, t[key], setValue(key), { min: 1, max: 65535, required: true });
  return html`<div class="stack traffic">
    <label class="field">业务类型${select('业务类型', t?.kind === 'extension' ? 'ext:' + t.protocol : t?.kind ?? 'default',
      [['default', '默认 UDP'], ['udp', '自定义 UDP'], ['echo', 'ICMP Echo'], ['dns', 'DNS 查询'],
        ...(p.extensions || []).filter(x => x.lower !== 'bridge').map(x => ['ext:' + x.id, x.name])], change)}</label>
    ${t?.kind === 'extension' ? extensionTraffic(p, t, set, flow.source) : nothing}
    ${t?.kind === 'dns' ? html`
      ${field('查询域名', t.name, setValue('name'), { required: true })}
      ${field('应答 IPv4', t.answerIp, value => set({ ...t, answerIp: value || null }), { placeholder: '留空表示名称不存在' })}
      <small>本机仿真 · 单次 A 查询，UDP 53。域名最多 63 个字符，使用小写字母、数字、点或连字符。留空应答地址表示名称不存在。IP 总长随域名调整。</small>` : nothing}
    ${t?.kind === 'echo' ? toggle('对端应答', t.reply, setValue('reply')) : t?.kind === 'udp' ? html`
      <div class="fields">${port('srcPort', '源端口')}${port('dstPort', '目的端口')}</div>
      ${field('十六进制载荷', t.payload, setValue('payload'), { placeholder: '留空自动填充', name: 'payload' })}
      <small>IP 总长 − 28 = ${flow.ipBytes - 28} B<br>每字节两位，不加空格。清空可改总长。</small>` : nothing}
  </div>`;
}

function flows(ui) {
  const p = ui.data;
  const hosts = p.nodes.filter(n => n.type === 'host').map(n => [n.id, n.id]);
  const total = p.flows.reduce((s, f) => s + f.count, 0);
  const add = () => {
    if (hosts.length < 2) return toast('请先放置两台主机', true);
    ui.edit(data => data.flows.push({ id: nextFlowId(data), source: hosts[0][0], target: hosts.at(-1)[0],
      startMs: 250, intervalMs: 500, count: 1, ipBytes: 128, ttl: 64, df: false }));
  };
  return html`<section>
    <div class="section-title"><h3>业务流</h3>${button('Plus', '添加业务流', add, 'soft')}</div>
    <p class="muted">原报 ${total} / ${ui.session.budget.maxPackets} 份</p>
    <p class="muted">发包用于触发整网业务。UDP 属于传输层，Echo 是网络层回显。不发包也可观察 RIP 和链路通断。</p>
    ${p.flows.map((flow, index) => {
      const set = k => value => ui.edit(data => setFlow(data, index, k, value));
      const num = (k, text, min, max, unit) => field(text, flow[k], set(k), { min, max, unit, required: true });
      const host = (k, text) => {
        const invalid = !hosts.some(([id]) => id === flow[k]);
        const options = invalid ? [[flow[k], '失效 · ' + flow[k]], ...hosts] : hosts;
        return html`<label class="field ${invalid ? 'bad' : ''}">${text}${select(text, flow[k], options, set(k))}</label>`;
      };
      return html`<div class="config" data-flow=${index}>
        <div class="section-title"><strong>${flow.id}</strong>
          ${button('Trash2', '删除业务流 ' + flow.id, () => ui.edit(q => q.flows.splice(index, 1)))}</div>
        <div class="fields">
          ${host('source', '源主机')}
          ${host('target', '目标主机')}
          ${num('startMs', '起点 (ms)', 0, 90000)}
          ${num('intervalMs', '间隔 (ms)', 1)}
          ${num('count', '原报数', 1, 60)}
          ${flow.traffic?.kind === 'extension' ? nothing : flow.traffic?.kind === 'dns' ? html`<span class="field">IP 总长 (B)<strong>${flow.ipBytes}</strong></span>` :
            num('ipBytes', 'IP 总长 (B)', 32, 1500)}
          ${num('ttl', 'TTL', 1, 255)}
          ${toggle('DF', flow.df, set('df'))}
        </div>
        ${trafficFields(p, flow, set('traffic'))}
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
    ${toggle('记录协议输入', !!s.captureInputs, value => ui.edit(q => {
      q.settings.captureInputs = value;
      if (!value) q.settings.captureBuiltins = false;
    }))}
    ${toggle('完整记录（含内置处理）', !!s.captureBuiltins, value => ui.edit(q => {
      if (value) q.settings.captureInputs = q.settings.captureBuiltins = true;
      else q.settings.captureBuiltins = false;
    }))}
    <small>新工程默认完整记录。回放时可在“分层仪表”查看输入、输出和图表。回放上限 16 MiB，超限可减少发包或关闭完整记录。</small>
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

export function setupPanel(ui, brand, commands) {
  return html`<aside class="left ${ui.sidebarVisible ? 'visible' : ''}" aria-label="工程与设备">
    ${brand}
    <div class="scroll">
      ${ui.challenge ? challengePanel(ui) : nothing}
      ${ui.old ? html`<section><p class="explain">正在查看上一轮的工程快照。</p>
        <button class="full" @click=${() => ui.showDraft()}>继续编辑当前工程</button></section>` :
        ui.left === 'devices' ? devices(ui) : ui.left === 'flows' ? flows(ui) : clock(ui)}
    </div>
    <div class="bottom">
      <nav class="tabs compact" aria-label="配置实验">
        ${tools.map(([id, glyph, text]) => html`<button aria-pressed=${ui.left === id} ?disabled=${ui.old}
          @click=${() => open(ui, id)}>${icon(glyph, 15)}${text}</button>`)}
      </nav>
      ${commands}
    </div>
  </aside>`;
}
