// Transport-neutral project rules shared by the library, flow editor and replay.
import validInterface from '../build/interface.cjs';
import { parseJSON, Issue } from './contract.js';

const declarations = new WeakMap();
export function declaration(version, path = '') {
  const source = version?.source || '';
  if (version && declarations.get(version)?.source === source) return declarations.get(version).spec;
  const head = /^(?:[ \t]*#[^\n]*\n|[ \t]*\n)*[ \t]*INTERFACE[ \t]*=[ \t]*/.exec(source);
  if (!head) return { fields: [], signals: [], ports: [] };
  const start = head[0].length;
  let depth = 0, quoted = false, stop = start;
  for (let i = start; i < source.length; i++) {
    const c = source[i];
    if (quoted && c === '\\') { i++; continue; }
    if (c === '"') quoted = !quoted;
    if (quoted) continue;
    if (c === '{') depth++;
    if (c === '}' && --depth === 0) { stop = i + 1; break; }
  }
  let parsed;
  try { parsed = parseJSON(source.slice(start, stop)); }
  catch { throw new Issue('请检查源码开头的 INTERFACE 双引号和括号', path); }
  if (!validInterface(parsed) || source.slice(stop).split('\n')[0].split('#')[0].trim()) {
    throw new Issue('请核对 INTERFACE 的字段、类型、初值和读数', path);
  }
  const spec = { fields: [], signals: [], ports: [], ...parsed };
  for (const group of [spec.fields, spec.signals]) {
    if (new Set(group.map(f => f.key)).size !== group.length) throw new Issue('INTERFACE 中有重复的键', path);
  }
  const ports = new Set(spec.ports.map(p => p.port));
  if (ports.size !== spec.ports.length || spec.ports.some(p => p.nextPort != null &&
      (p.nextPort === p.port || !ports.has(p.nextPort)))) throw new Issue('服务端口重复或后续端口未声明', path);
  if (spec.fields.some(f => !fits(f, f.initial))) throw new Issue('INTERFACE 字段初值超出类型范围', path);
  declarations.set(version, { source, spec });
  return spec;
}
export const api = (x, version = x.send) => declaration(x.programs.find(v => v.id === version));
export const layers = { physical: '物理层', link: '数据链路层', network: '网络层', transport: '传输层', application: '应用层' };
const levels = Object.keys(layers);
export const services = { udp: 'UDP', ipv4: 'IPv4', ethernet: '以太网', wire: '物理直连', bridge: '交换机端口' };
const ranks = { udp: 3, ipv4: 2, ethernet: 1, wire: -1 };
export const bounds = { u8: [0, 255], u16: [0, 65535], i16: [-32768, 32767],
  u32: [0, 4294967295], i32: [-2147483648, 2147483647] };
export const formats = [['u8', '无符号 8 位'], ['u16', '无符号 16 位'], ['i16', '有符号 16 位'],
  ['u32', '无符号 32 位'], ['i32', '有符号 32 位'], ['text', 'UTF-8 文本']];
const reserved = new Set([...Object.keys(services), 'arp', 'rip', 'line', 'dns', 'ppp', 'icmp']);
export const byKey = (p, id) => p.extensions?.find(x => x.id === id);
export const extPrograms = p => (p.extensions || []).flatMap(x => x.programs);
export const defaults = x => Object.fromEntries(api(x).fields.map(f => [f.key, f.initial]));
export const assigned = (n, x, role) => Object.hasOwn(n?.extensionRoles?.[x.id] || {}, role) ?
  n.extensionRoles[x.id][role] : x[role];

export function lowerChoices(p, layer) {
  const rank = levels.indexOf(layer);
  const choices = Object.entries(ranks).filter(([, level]) => level < rank).map(([id]) => [id, services[id]]);
  for (const x of p.extensions || []) {
    if (x.lower !== 'bridge' && levels.indexOf(x.layer) < rank) choices.push([x.id, x.name]);
  }
  if (layer === 'link') choices.push(['bridge', services.bridge]);
  return choices;
}

export function stack(p, id) {
  const result = [];
  for (let x = byKey(p, id); x && !result.includes(x); x = byKey(p, x.lower)) result.push(x);
  return result;
}

export function fits(f, v) {
  if (!f) return false;
  if (f.type === 'text') return typeof v === 'string' && new TextEncoder().encode(v).length <= 1024;
  const [min, max] = bounds[f.type] ?? [];
  return Number.isInteger(v) && v >= min && v <= max;
}

export function validSamples(version, values) {
  if (values === undefined) return true;
  if (!values || !version || !Object.keys(values).length) return false;
  const spec = declaration(version);
  return Object.entries(values).every(([k, v]) => {
    const info = spec.signals.find(f => f.key === k);
    return info && (info.type === 'text' ? typeof v === 'string' && new TextEncoder().encode(v).length <= 1024 :
      Number.isFinite(v) && Math.abs(v) <= 1e100);
  });
}

// An isolated duplex experiment has one millisecond of propagation each way.
// Match received bytes with a send instead of trusting an arbitrary response.
export function checkTrialSteps(active, steps) {
  const x = byKey(active, active.protocol);
  const deliveries = new Set();
  for (const [i, row] of steps.entries()) {
    const { data: d, tMs, nodeId } = row, v = x.programs.find(p => p.id === d.programId);
    if (!v || d.protocol !== x.id || d.name !== x.name || d.layer !== x.layer || d.lower !== x.lower ||
        d.programId !== x[d.role] || !d.inputs || !d.outputs || d.patch?.length ||
        d.callback !== 'on_timer' && d.callback !== 'on_' + d.role ||
        !validSamples(v, d.observations) || i && steps[i - 1].tMs > tMs) {
      throw new Issue('单层测试的协议、读数、版本或顺序不符');
    }
    const { fields } = declaration(v);
    for (const io of [d.inputs, d.outputs]) {
      if (Object.entries(io.values).some(([k, val]) => !fits(fields.find(f => f.key === k), val))) {
        throw new Issue('单层测试的字段与程序声明不符');
      }
    }
    if (!i && d.callback !== 'on_send') throw new Issue('单层测试缺少初始输入');
    if (d.callback === 'on_send' && (nodeId !== 'Sender' || tMs !== 0 ||
        d.inputs.hex !== active.body.toLowerCase() || fields.some(f => d.inputs.values[f.key] !==
          (active.values[f.key] ?? f.initial)))) throw new Issue('单层测试的输入与提交不符');
    if (d.callback === 'on_receive' && !deliveries.has([nodeId, tMs, d.inputs.hex].join('/'))) {
      throw new Issue('没有对应的单层发送记录');
    }
    if (d.action === 'down') deliveries.add([nodeId === 'Sender' ? 'Receiver' : 'Sender', tMs + 1, d.outputs.hex].join('/'));
  }
}

export function checkExtensions(p, Issue) {
  const ids = new Set(reserved);
  const versions = new Set([...(p.programs || []), ...(p.protocols?.programs || [])].map(x => x.id));
  for (const [i, x] of (p.extensions || []).entries()) {
    const path = '/extensions/' + i;
    if (ids.has(x.id)) throw new Issue('协议标识重复或已被内置服务使用', path + '/id');
    ids.add(x.id);
    if (!lowerChoices(p, x.layer).some(([id]) => id === x.lower)) {
      throw new Issue('请先选择一个可用的下层服务', path + '/lower');
    }
    if (x.lower === 'ipv4' ? (!x.number || x.number > 255 || [1, 17].includes(x.number)) :
      x.lower === 'ethernet' ? (!(x.number >= 1536) || [0x800, 0x806, 0x8100].includes(x.number)) : x.number != null) {
      throw new Issue('请检查下层协议号或以太网类型', path + '/number');
    }
    for (const [j, v] of x.programs.entries()) {
      declaration(v, path + '/programs/' + j + '/source');
      if (versions.has(v.id)) throw new Issue('程序标识重复 · ' + v.id, path + '/programs');
      if (new TextEncoder().encode(v.source).length > 65536) throw new Issue('程序源码超过 64 KiB', path + '/programs');
      versions.add(v.id);
    }
    for (const role of ['send', 'receive']) {
      if (!x.programs.some(v => v.id === x[role])) throw new Issue('请选择本协议的版本', path + '/' + role);
    }
  }
  p.nodes.forEach((n, i) => {
    for (const [id, roles] of Object.entries(n.extensionRoles || {})) {
      const x = byKey(p, id);
      if (!x || n.type !== (x.lower === 'bridge' ? 'switch' : 'host') ||
        Object.values(roles).some(v => v !== null && !x.programs.some(a => a.id === v))) {
        throw new Issue(n.id + ' 的自定义角色或程序不兼容', '/nodes/' + i + '/extensionRoles', n.id);
      }
    }
    if (n.vlan) {
      const ports = n.vlan.ports;
      if (n.type !== 'switch' || byKey(p, n.vlan.protocol)?.lower !== 'bridge' ||
        Object.keys(ports).length !== n.ports.length || n.ports.some(({ id }) => {
          const setup = ports[id];
          return !setup || (setup.mode === 'access' && setup.vlans.length !== 1) ||
            new Set(setup.vlans).size !== setup.vlans.length;
        })) throw new Issue('请核对每个端口的 VLAN 模式和编号', '/nodes/' + i + '/vlan', n.id);
    }
  });
  p.flows.forEach(({ ipBytes, traffic: t, source }, i) => {
    const path = '/flows/' + i;
    if ((t?.kind === 'extension') !== (ipBytes === null)) throw new Issue('请核对业务类型与 IP 总长', path);
    if (t?.kind !== 'extension') return;
    const chain = stack(p, t.protocol), root = chain[0], bottom = chain.at(-1);
    if (!root || bottom.lower === 'bridge') throw new Issue('请选择可发起的协议', path + '/traffic/protocol');
    const fields = api(root, assigned(p.nodes.find(n => n.id === source), root, 'send') ?? root.send).fields;
    for (const [key, v] of Object.entries(t.values)) {
      if (!fits(fields.find(f => f.key === key), v)) throw new Issue('发送字段不匹配 · ' + key, path + '/traffic/values');
    }
    if (t.fault && !(bottom.lower === 'ipv4' && bottom.number === 6)) throw new Issue('此故障需要 TCP 承载', path);
  });
}

export function trafficFor(x) {
  const dstPort = api(x).ports[0]?.port ?? 8080;
  return { kind: 'extension', protocol: x.id, values: {}, srcPort: 41001, dstPort };
}

export const actionTitle = { down: '向下发送', up: '向上交付', drop: '丢弃', wait: '启动定时器',
  cancel: '取消定时器', observe: '观察' };
export const hexView = value => value?.match(/../g)?.join(' ').toUpperCase() || '空';
export const scaled = (f, v) => typeof v === 'number' ? Number((v * (f?.scale ?? 1)).toPrecision(12)) : v;
export const display = (f, v) => String(scaled(f, v)) + (f?.unit ? ' ' + f.unit : '');
export const userFields = (x, version) => api(x, version).fields.filter(f => f.access !== 'output');
