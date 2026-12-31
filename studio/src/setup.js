import { topologySelect } from './topology-select.js';
import { html, icon, button, deviceIcon, field, select, toggle, showDialog, nothing, toast } from './ui.js';
import { addNodes, byId, types, nextFlowId, setFlow, endpoint } from './project.js';
import { ipTools } from './datagram-view.js';
import { labInputs, labStep, openInputs, chooseGoal, condition, taskEditor } from './lab-view.js';
import { flowScope, activeFlows } from './scope.js';
import { inScope, lowerOnly, names, trafficId } from './lab-model.js';
import { experiments } from './contrast-view.js';
import { challengePanel } from './study-view.js';
import { extensionTraffic } from './extension-setup.js';
import { trafficFor, byKey } from './extension-model.js';

const tools = [['devices', 'Network', '设备'], ['flows', 'Layers3', '实验输入'], ['clock', 'Clock3', '时序']];
function open(ui, tab) {
  if (tab === 'flows') return openInputs(ui);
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
  return html`${p.lab?.goal ? labStep(ui) : html`
    ${p.nodes.length && !ui.challenge ? html`<section class="lab-step">
      <button class="full" @click=${() => chooseGoal(ui)}>${icon('Layers3', 15)}选择实验目标</button>
    </section>` : nothing}
    ${experiments(ui)}`}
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
    </section>
    ${p.lab && p.nodes.length ? html`<details class="lab-options-more">
      <summary>参数对照与示例</summary>${experiments(ui)}</details>` : nothing}`;
}

function trafficDefaults(p, kind) {
  if (kind?.startsWith('ext:')) return trafficFor(byKey(p, kind.slice(4)));
  if (kind === 'ipv4') return { kind, protocol: 253 };
  if (kind === 'udp') return { kind, srcPort: 40000, dstPort: 9000 };
  if (kind === 'echo') return { kind, reply: true };
  if (kind === 'dns') return { kind, name: 'lab.test', answerIp: '192.0.2.7' };
}

function trafficFields(p, flow, set) {
  const t = flow.traffic;
  const offered = new Set([...activeFlows(p), trafficId(t)]);
  const setValue = key => value => {
    const next = { ...t, [key]: value };
    if (value === null) delete next[key];
    set(next);
  };
  const change = kind => set(trafficDefaults(p, kind));
  const port = (key, name) => field(name, t[key], setValue(key), { min: 1, max: 65535, required: true });
  return html`<div class="stack traffic">
    <label class="field">业务类型${select('业务类型', t?.kind === 'extension' ? 'ext:' + t.protocol : t?.kind ?? 'default',
      [...(offered.has('ipv4') ? [['ipv4', 'IPv4 数据报']] : []),
        ...(offered.has('udp') ? [['default', '默认 UDP'], ['udp', '自定义 UDP']] : []),
        ...(offered.has('icmp') ? [['echo', 'ICMP Echo']] : []), ...(offered.has('dns') ? [['dns', 'DNS 查询']] : []),
        ...(p.extensions || []).filter(x => x.lower !== 'bridge' && offered.has(x.id)).map(x => ['ext:' + x.id, x.name])], change)}</label>
    ${t?.kind === 'ipv4' ? html`
      <label class="field">协议号${select('协议号', t.protocol, [[253, '253'], [254, '254']], x => setValue('protocol')(Number(x)))}</label>
      ${field('IPv4 载荷（十六进制）', t.payload, v => setValue('payload')(v?.replace(/\s/g, '') || null),
        { placeholder: '留空按总长填零' })}
      <small>首部 20 B。指定载荷后按实际字节数计算总长。</small>` : nothing}
    ${t?.kind === 'extension' ? extensionTraffic(p, t, set, flow.source) : nothing}
    ${t?.kind === 'dns' ? html`
      ${field('查询域名', t.name, setValue('name'), { required: true })}
      ${field('应答 IPv4', t.answerIp, value => set({ ...t, answerIp: value || null }), { placeholder: '留空表示名称不存在' })}
      <small>本机仿真 · 单次 A 查询，UDP 53。域名最多 63 个字符，使用小写字母、数字、点或连字符。留空应答地址表示名称不存在。IP 总长随域名调整。</small>` : nothing}
    ${t?.kind === 'echo' ? toggle('对端应答', t.reply, setValue('reply')) : t?.kind === 'udp' ? html`
      <div class="fields">${port('srcPort', '源端口')}${port('dstPort', '目的端口')}</div>
      ${field('十六进制载荷', t.payload, v => setValue('payload')(v?.replace(/\s/g, '') || null),
        { placeholder: '留空自动填充', name: 'payload' })}
      <small>载荷 ${flow.ipBytes - 28} B。输入字节后自动计算长度。</small>` : nothing}
  </div>`;
}

function flows(ui) {
  const fixed = ui.challenge?.inputGoal;
  const p = fixed ? { ...ui.data, lab: fixed } : ui.data;
  if (!p.lab?.goal) return html`<section class="lab-step">
    <h3>实验输入</h3>
    <p>先选择实验目标，再按需添加输入。</p>
    <button class="full" @click=${() => openInputs(ui)}>选择实验目标</button>
  </section>`;
  const options = activeFlows(p);
  if (!options.length && !p.flows.length) return labInputs(ui);
  const hosts = p.nodes.filter(n => n.type === 'host').map(n => [n.id, n.id]);
  const total = p.flows.reduce((s, f) => s + f.count, 0);
  const primary = options.includes(p.lab.goal) ? p.lab.goal : options[0];
  const add = () => {
    if (hosts.length < 2) return toast('请先放置两台主机', true);
    ui.edit(data => {
      const flow = { id: nextFlowId(data), source: hosts[0][0], target: hosts.at(-1)[0],
        startMs: Math.min(250, data.lab?.endMs ?? 250), intervalMs: 500, count: 1, ipBytes: 128, ttl: 64, df: false };
      data.flows.push(flow);
      const type = primary === 'icmp' ? 'echo' : byKey(data, primary) ? 'ext:' + primary : primary;
      setFlow(data, data.flows.length - 1, 'traffic', trafficDefaults(data, type));
    });
  };
  return html`${fixed ? html`<section><h3>实验输入 · ${names[fixed.goal]}</h3></section>` : labInputs(ui)}<section>
    <div class="section-title"><h3>主机任务</h3>
      <small>${total} / ${ui.session.budget.maxPackets} 次</small></div>
    ${p.flows.map((flow, index) => {
      const set = k => value => ui.edit(data => setFlow(data, index, k, value));
      const num = (k, text, min, max, unit) => field(text, flow[k], set(k), { min, max, unit, required: true });
      const host = (k, text) => {
        const invalid = !hosts.some(([id]) => id === flow[k]);
        const options = invalid ? [[flow[k], '失效 · ' + flow[k]], ...hosts] : hosts;
        return html`<label class="field ${invalid ? 'bad' : ''}">${text}${topologySelect(text, flow[k], options, set(k), { source: k === 'target' ? flow.source : null })}</label>`;
      };
      const { network, id } = flowScope(p, flow.traffic);
      const udp = !network && (!flow.traffic || flow.traffic.kind === 'udp');
      const contents = html`<div class="config" data-flow=${index}>
        <div class="section-title"><strong>${flow.id} · ${names[id]}</strong>
          ${button('Trash2', '删除业务流 ' + flow.id, () => ui.edit(q => q.flows.splice(index, 1)))}</div>
        <div class="fields">
          ${host('source', '源主机')}
          ${host('target', '目标主机')}
          ${num('startMs', flow.when ? '延时 (ms)' : '起点 (ms)', 0, 90000)}
          ${num('intervalMs', '间隔 (ms)', 1)}
          ${num('count', '次数', 1, 60)}
          ${udp ? (flow.traffic?.payload ? nothing : field('UDP 载荷 (B)', flow.ipBytes - 28,
            n => set('ipBytes')(n + 28), { min: 4, max: 1472, required: true })) :
            !network || flow.traffic?.kind === 'extension' ? nothing : flow.traffic?.kind === 'dns' ||
              flow.traffic?.payload ?
              html`<span class="field">IP 总长 (B)<strong>${flow.ipBytes}</strong></span>` :
              num('ipBytes', 'IP 总长 (B)', flow.traffic?.kind === 'ipv4' ? 21 : 32, 1500)}
          ${network ? html`${num('ttl', 'TTL', 1, 255)}${toggle('DF', flow.df, set('df'))}` : nothing}
        </div>
        ${condition(ui, flow, fn => ui.edit(q => fn(q.flows[index])))}
        ${trafficFields(p, flow, set('traffic'))}
      </div>`;
      return taskEditor(flow, p.flows.length, index, names[id] + ' · ' + flow.source + ' → ' + flow.target, contents);
    })}
    ${!primary || fixed ? nothing : hosts.length < 2 ?
      html`<button class="full" @click=${() => ui.batch()}>添加主机</button>` :
      html`<button class="full" @click=${add}>${icon('Plus')}添加 ${names[primary]} 任务</button>`}
    ${inScope(p, 'ipv4') ? html`<button class="full" @click=${() => ipTools(ui)}>解析 IPv4 报文与判断子网</button>` : nothing}
  </section>`;
}

function clock(ui) {
  const p = ui.data;
  const s = p.settings, drop = s.dropOnce;
  const set = key => value => ui.edit(q => { q.settings[key] = value; });
  const add = () => {
    if (!p.links.length) return toast('请先连接设备', true);
    const link = byId(p.links, ui.link) || p.links[0];
    ui.edit(q => q.actions.push({ linkId: link.id, tMs: Math.min(5000, Math.floor((q.lab?.endMs ?? 10000) / 2)), up: false }));
  };
  return html`<section><h3>仿真时序</h3><div class="stack">
    ${inScope(p, 'rip') ? field('RIP 周期', s.periodMs, set('periodMs'), { min: 1000, max: 4000, unit: 'ms', required: true }) : nothing}
    ${lowerOnly(p) ? nothing : field('预热时长', s.warmupMs, set('warmupMs'), { min: 0, max: 10000, unit: 'ms', required: true })}
    ${inScope(p, 'arp') ? toggle('冷启动 ARP', s.coldArp, set('coldArp')) : nothing}
    ${toggle('记录协议输入', !!s.captureInputs, value => ui.edit(q => {
      q.settings.captureInputs = value;
      if (!value) q.settings.captureBuiltins = false;
    }))}
    <div title="回放上限 16 MiB，超限可减少输入次数或关闭完整记录。">${toggle('完整记录（含内置处理）', !!s.captureBuiltins, value => ui.edit(q => {
      if (value) q.settings.captureInputs = q.settings.captureBuiltins = true;
      else q.settings.captureBuiltins = false;
    }))}</div>
    ${inScope(p, 'arp') && !s.coldArp ? html`<small>ARP 预热至少需要 1650 ms</small>` : nothing}
  </div></section>
  <section><div class="section-title"><h3>${p.lab ? '通断与触发' : '定时动作'}</h3>${p.lab ? nothing : button('Plus', '添加定时动作', add, 'soft')}</div>
    ${p.actions.map((a, i) => {
      const update = key => value => ui.edit(q => { q.actions[i][key] = value; });
      const options = p.links.map(l => [l.id, `${l.a.nodeId} — ${l.b.nodeId}`]);
      if (!byId(p.links, a.linkId)) options.unshift([a.linkId, '失效 · ' + a.linkId]);
      return html`<div class="config">
        <div class="row">${topologySelect('定时链路', a.linkId, options, update('linkId'), { links: p.links })}
          ${button('Trash2', '删除动作 ' + (i + 1), () => ui.edit(q => q.actions.splice(i, 1)))}</div>
        ${condition(ui, a, fn => ui.edit(q => fn(q.actions[i])))}
        <div class="fields">${field(a.when ? '延时 (ms)' : '时刻 (ms)', a.tMs, update('tMs'), { min: a.when ? 0 : -10000, max: 90000, required: true })}
          <label class="field">状态${select('通断', a.up, [['false', '断开'], ['true', '接通']], v => update('up')(v === 'true'))}</label>
        </div></div>`;
    })}
    <button class="full" @click=${add}>${icon('Plus')}新增动作</button>
  </section>
  ${inScope(p, 'ipv4') && drop ? html`<section><h3>单次丢片</h3>
    <p>${drop.flowId} · 原报 #${drop.ordinal}</p>
      <p>${endpoint(drop)} · 第 ${drop.fragmentIndex} 片</p>
      <button @click=${() => ui.edit(q => { delete q.settings.dropOnce; })}>${icon('Trash2')}清除条件</button>
  </section>` : nothing}`;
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
