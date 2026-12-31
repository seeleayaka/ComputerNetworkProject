import { stepsOf } from './plan-model.js';

const fields = {
  mtu: '出口 MTU (B)', ip: 'IPv4 地址', bits: '前缀长度', mac: 'MAC 地址', gateway: '默认网关',
  ttl: 'TTL', df: '禁止分片 DF', count: '次数', intervalMs: '间隔 (ms)', startMs: '起点 (ms)',
  ipBytes: 'IP 总长 (B)', reply: '应答', payload: '载荷', srcPort: '源端口', dstPort: '目的端口',
  rateKbps: '速率 (kbps)', delayMs: '时延 (ms)', up: '通断', tMs: '时刻 (ms)', fault: '故障',
  periodMs: 'RIP 周期 (ms)', coldArp: '空 ARP 缓存启动', dropOnce: '指定丢片', captureInputs: '记录协议输入',
  captureBuiltins: '记录内置处理', endMs: '结束时刻 (ms)', goal: '实验目标', layer: '最高层',
  send: '发送程序', receive: '接收程序', initiator: '发起端', responder: '应答端', source: '源主机', target: '目标主机',
};

export function fieldLabel(path) {
  const [, root, id, ...keys] = path.split('/');
  const field = key => Object.hasOwn(fields, key) ? fields[key] : key;
  const key = keys.at(-1);
  const join = (...parts) => parts.filter(Boolean).join(' · ');
  if (root === 'nodes') {
    if (keys[0] === 'ports') return join(id, keys[1], field(keys[2]));
    if (keys[0] === 'bindings') return join(id, key, '程序');
    if (keys[0] === 'protocolRoles' || keys[0] === 'extensionRoles') return join(id, keys[1], field(keys[2]));
    return join('设备', id, field(key));
  }
  if (root === 'lab' && id === 'inputs') return join('实验输入', keys[0], keys.length > 1 && field(key));
  if (root === 'actions') return join('定时动作 ' + (Number(id) + 1), field(key));
  if (root === 'flows') return join('实验输入', id, field(key));
  if (root === 'links') return join('链路', id, field(key));
  if (root === 'settings' || root === 'lab') return join(field(id), field(key));
  if (root === 'protocols' && id === 'roles') return join('全局', keys[0], field(keys[1]));
  if (key === 'source') return join('程序源码', keys.at(-2) || id);
  return path;
}

export function inputSummary(project, path) {
  if (!/^\/(?:lab\/inputs|flows)\/[^/]+$/.test(path)) return '';
  const id = path.split('/').at(-1);
  const step = stepsOf(project).find(t => t.kind !== 'action' && t.title.startsWith(id + ' · '));
  if (!step) return '';
  const when = step.when ? '触发后 ' + step.offset + ' ms' : step.time + ' ms';
  return `${step.title} · ${step.detail} · ${when} · ${step.count} 次`;
}
