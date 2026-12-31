import { html, field, select, nothing, toast } from './ui.js';
import { layers, bounds, byKey, api, userFields, assigned } from './extension-model.js';
import { addNodes, byId, connect, nextFlowId } from './project.js';
import { flowScope } from './scope.js';
import { addNative } from './lab-model.js';
import { Issue } from './contract.js';

export function valuesForm(x, values, change, disabled = false, version) {
  const update = (f, v) => {
    const next = { ...values, [f.key]: v ?? '' };
    if (next[f.key] === f.initial) delete next[f.key];
    change(next);
  };
  return html`<fieldset class="ext-inputs" ?disabled=${disabled}>
    ${userFields(x, version).map(f => {
      const v = values[f.key] ?? f.initial;
      const limits = bounds[f.type];
      const name = f.name + (f.unit ? ' (' + (!f.scale || f.scale === 1 ? '' : f.scale + ' ') + f.unit + ')' : '');
      return field(name, v, n => update(f, n), limits ? { min: limits[0], max: limits[1], required: true } : {});
    })}
  </fieldset>`;
}

export function servicePorts(x, t, update) {
  const choices = api(x).ports;
  const port = (k, label) => field(label, t[k], v => update(k, v), { min: 1, max: 65535, required: true });
  return html`<div class="fields">
    ${port('srcPort', '源端口')}
    ${choices.length > 1 ? html`<label class="field">服务端口${select('服务端口', t.dstPort,
      choices.map(v => [v.port, v.name + ' · ' + v.port]), v => update('dstPort', Number(v)))}</label>` :
      port('dstPort', '目的端口')}
  </div>`;
}

export function extensionTraffic(p, t, set, source) {
  const x = byKey(p, t.protocol);
  const { udp, tcp, description } = flowScope(p, t);
  const update = (key, value) => {
    const next = { ...t, [key]: value };
    if (!value) delete next[key];
    set(next);
  };
  return html`
    ${udp || tcp ? servicePorts(x, t, update) : api(x).ports.length > 1 ? html`<label class="field">服务端口${select('服务端口', t.dstPort,
      api(x).ports.map(v => [v.port, v.name + ' · ' + v.port]), v => update('dstPort', Number(v)))}</label>` : nothing}
    ${valuesForm(x, t.values, v => update('values', v), false, assigned(byId(p.nodes, source), x, 'send') ?? x.send)}
    ${field('十六进制正文', t.body, v => update('body', v), { placeholder: '可留空' })}
    ${tcp || t.fault ? html`<label class="field">TCP 故障${select('TCP 故障', t.fault || '',
      [['', '无'], ['first_data', '丢首个数据段'], ['first_ack', '丢首个数据确认']], v => update('fault', v))}</label>` : nothing}
    <small>${layers[x.layer]} · ${description} · 按实际报文计长</small>`;
}

export function roleSettings(x, node, readonly, refresh) {
  const set = (role, value) => {
    const local = (node.extensionRoles ??= {});
    const group = (local[x.id] ??= {});
    if (value === '@inherit') delete group[role];
    else group[role] = value === '@off' ? null : value;
    if (!Object.keys(group).length) delete local[x.id];
    if (!Object.keys(local).length) delete node.extensionRoles;
    refresh();
  };
  const active = node.vlan?.protocol === x.id;
  const configure = value => {
    if (value === 'off') delete node.vlan;
    else node.vlan = { protocol: x.id, ports: Object.fromEntries(node.ports.map(p =>
      [p.id, { mode: 'access', vlans: [1] }])) };
    refresh();
  };
  return html`<section class="role-settings">
    <div class="section-title"><h3>${x.name}</h3><small>${layers[x.layer]}</small></div>
    ${['send', 'receive'].map(role => {
      const label = role === 'send' ? '发送' : '接收';
      const version = assigned(node, x, role);
      const local = node.extensionRoles?.[x.id]?.[role];
      const v = byId(x.programs, version);
      return html`<div class="role-row">
        <strong>${label}</strong><div>
          ${select(x.name + ' · ' + label, local === undefined ? '@inherit' : local ?? '@off',
            [['@inherit', '继承 · ' + x[role]], ['@off', '关闭 · 不执行'],
              ...x.programs.map(p => [p.id, p.name + ' · ' + p.id])], val => set(role, val), 'wide-input', readonly)}
          ${v ? html`<details class="source"><summary>查看源码 · ${v.id}</summary><pre>${v.source}</pre></details>` :
            html`<small class="bad">本机已关闭</small>`}
        </div></div>`;
    })}
    ${x.lower !== 'bridge' ? nothing : html`
      <div class="section-title"><h3>端口 VLAN</h3>
        ${select('VLAN 处理', active ? 'on' : 'off', [['off', '未启用'], ['on', '启用端口处理']], configure, '', readonly)}
      </div>
      ${active ? html`<p class="muted">接入口填写一个编号。中继口以逗号分隔，范围 1 到 4094。</p>
        ${node.ports.map(port => {
          const opt = node.vlan.ports[port.id];
          return html`<div class="ext-vlan-port"><strong>${port.id}</strong>${select(port.id + ' 模式', opt.mode,
            [['access', '接入口'], ['trunk', '中继口']], mode => {
              opt.mode = mode;
              if (mode === 'access') opt.vlans = [opt.vlans[0]];
              refresh();
            }, '', readonly)}
            <input aria-label=${port.id + ' VLAN'} ?disabled=${readonly} .value=${opt.vlans.join(', ')}
              @change=${e => {
                const numbers = e.target.value.split(/[,，\s]+/).filter(Boolean).map(Number);
                if (!numbers.length || numbers.length > 64 || (opt.mode === 'access' && numbers.length !== 1) ||
                  new Set(numbers).size !== numbers.length || numbers.some(n => !Number.isInteger(n) || n < 1 || n > 4094)) {
                  e.target.value = opt.vlans.join(', ');
                  return toast('请检查 VLAN 编号或模式', true);
                }
                opt.vlans = numbers;
                refresh();
              }}></div>`;
        })}` : nothing}`}
  </section>`;
}

export function addExample(p, x, t, source, target) {
  const vlan = x.lower === 'bridge';
  if (!p.nodes.length) {
    const [a, b, left, right] = addNodes(p, { host: 2, switch: vlan ? 2 : 0 });
    source = a;
    target = b;
    const path = vlan ? [a, left, right, b] : [a, b];
    const end = (name, i) => ({ nodeId: name, portId: byId(p.nodes, name).ports[i].id });
    path.forEach((id, i) => {
      const n = byId(p.nodes, id);
      Object.assign(n, { x: 120 + 215 * i, y: 275 });
      if (n.type === 'host') Object.assign(n.ports[0], { ip: id === a ? '192.168.10.10' : '192.168.10.20', bits: 24 });
      else {
        const vid = t.values.vid || api(x).fields.find(f => f.key === 'vid')?.initial || 10;
        n.vlan = { protocol: x.id, ports: Object.fromEntries(n.ports.map((port, j) => [port.id,
          j === (id === left ? 1 : 0) ? { mode: 'trunk', vlans: [vid] } : { mode: 'access', vlans: [vid] }])) };
      }
      if (i) connect(p, end(path[i - 1], i > 1 ? 1 : 0), end(id, 0));
    });
  } else if (vlan) {
    throw new Issue('已有拓扑可在交换机的“本机协议”里逐端口配置 VLAN');
  }
  if (vlan) {
    addNative(p, 'ethernet');
    return;
  }
  if (!source || !target || source === target) throw new Issue('请先选择两台不同的主机');
  const flow = { id: nextFlowId(p), source, target, startMs: 250, intervalMs: 1000, count: 1, ttl: 64,
    df: false, ipBytes: null, traffic: structuredClone(t) };
  p.flows.push(flow);
  const next = api(x).ports.find(p => p.port === t.dstPort)?.nextPort;
  if (next) {
    p.flows.push({ ...flow, id: nextFlowId(p), startMs: 3000, traffic: { ...structuredClone(t),
      srcPort: t.srcPort === 65535 ? 41002 : t.srcPort + 1, dstPort: next } });
  }
}
