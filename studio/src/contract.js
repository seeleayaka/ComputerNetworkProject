import { visit } from 'jsonc-parser';
import validProject from '../build/project.cjs';
import validMessage from '../build/message.cjs';
import validLibrary from '../build/protocols.cjs';
import { checkExtensions, declaration } from './extension-model.js';
import { capabilities, supportsRole } from './roles.js';

export const limits = {
  maxNodes: 32, maxLinks: 48, maxPackets: 60, maxEvents: 50000,
  maxInputBytes: 1 << 20, maxResultBytes: 16 << 20, timeoutMs: 15000,
};
export const bytes = text => new TextEncoder().encode(text).length;

export class Issue extends Error {
  constructor(message, path = '', nodeId = null) {
    super(message);
    this.path = path;
    this.nodeId = nodeId;
  }
}

export function parseJSON(text, max = limits.maxInputBytes) {
  if (bytes(text) > max) throw new Issue(`文件超过 ${max / 1048576} MiB`);
  const stack = [];
  const push = () => {
    if (stack.length > 64) throw new Issue('JSON 嵌套过深');
    stack.push(new Set());
  };
  const pop = () => { stack.pop(); };
  visit(text, {
    onObjectBegin: push, onObjectEnd: pop, onArrayBegin: push, onArrayEnd: pop,
    onObjectProperty(key) {
      if (stack.at(-1).has(key)) throw new Issue(`JSON 包含重复键「${key.slice(0, 40)}」`);
      stack.at(-1).add(key);
    },
    onLiteralValue(value) {
      if (typeof value === 'number' && !Number.isFinite(value)) throw new Issue('数值必须有限');
    },
    onError: (_, offset) => { throw new Issue(`JSON 格式无效，位置 ${offset + 1}`); },
  }, { disallowComments: true });
  return JSON.parse(text);
}

const errors = {
  required: '缺少必填字段', additionalProperties: '存在未知字段', type: '字段类型不符',
  pattern: '字段格式无效', enum: '选值无效', not: '保留标识符', minLength: '不能为空',
  discriminator: '无法识别的消息或事件类型',
};
export function schemaError(check, prefix) {
  const { keyword, instancePath, params } = check.errors[0];
  const bound = { minimum: '最小值', exclusiveMinimum: '必须大于', maximum: '最大值',
    maxItems: '数量上限', maxLength: '长度上限' }[keyword];
  const msg = bound ? `${bound} ${params.limit}` : errors[keyword] || '字段不符合 v1 契约';
  const property = params.missingProperty ?? params.additionalProperty;
  const path = instancePath + (property === undefined ? '' : '/' + property);
  const seq = path.match(/^\/payload\/events\/(\d+)/);
  throw new Issue(`${prefix}${seq ? ' · 事件 #' + (+seq[1] + 1) : ''} · ${msg}`, path);
}

function unique(items, path) {
  const seen = new Set();
  items.forEach(({ id }, index) => {
    if (seen.has(id)) throw new Issue(`标识符 ${id} 重复`, `${path}/${index}/id`);
    seen.add(id);
  });
}

function checkSource(source, path) {
  if (bytes(source) > 65536) throw new Issue('源码超过 64 KiB', path);
  if (source.includes('\r') || !source.isWellFormed()) throw new Issue('源码需要有效的 UTF-8 和 LF 换行', path);
  declaration({ source }, path);
}

export function checkLibrary(library, reserved = [], prefix = '') {
  if (!validLibrary(library)) schemaError(validLibrary, '协议库');
  const used = new Set(reserved.map(v => v.id));
  const versions = new Map();
  if (library.roles.arp && !library.roles.arp.responder && !library.roles.arp.initiator) {
    throw new Issue('关闭全局 ARP 应答前请先设置发起端', prefix + '/roles/arp/responder');
  }
  library.programs.forEach(({ id, source, protocol }, i) => {
    const base = `${prefix}/programs/${i}`;
    if (used.has(id) || versions.has(id)) throw new Issue(`程序版本 ${id} 重复`, base + '/id');
    checkSource(source, base + '/source');
    versions.set(id, protocol);
  });
  for (const [protocol, roles] of Object.entries(library.roles)) {
    for (const [role, id] of Object.entries(roles)) {
      if (id !== null && versions.get(id) !== protocol) {
        throw new Issue('程序不存在或协议不匹配', `${prefix}/roles/${protocol}/${role}`);
      }
    }
  }
  if (bytes(JSON.stringify(library)) > limits.maxInputBytes) throw new Issue('协议库超过 1 MiB');
  return library;
}

export function checkDraft(p) {
  if (p?.format !== 'python-lab' || p.version !== 1) throw new Issue('工程版本不兼容，需要 python-lab v1');
  if (!validProject(p)) schemaError(validProject, '工程');
  for (const key of ['nodes', 'links', 'programs', 'flows']) unique(p[key] ?? [], '/' + key);
  p.nodes.forEach((node, i) => unique(node.ports, `/nodes/${i}/ports`));
  p.programs?.forEach(({ source }, i) => checkSource(source, `/programs/${i}/source`));
  if (p.protocols) checkLibrary(p.protocols, p.programs, '/protocols');
  checkExtensions(p, Issue);
  if (p.settings.captureBuiltins && !p.settings.captureInputs) {
    throw new Issue('记录内置处理需要同时记录协议输入', '/settings/captureBuiltins');
  }
  const versions = new Map(p.protocols?.programs.map(v => [v.id, v.protocol]));
  p.nodes.forEach((node, i) => {
    for (const [protocol, group] of Object.entries(node.protocolRoles ?? {})) {
      if (!Object.keys(group).length && !Object.hasOwn(capabilities[node.type], protocol)) {
        throw new Issue(node.id + ' 不支持此协议', `/nodes/${i}/protocolRoles/${protocol}`, node.id);
      }
      for (const [role, id] of Object.entries(group)) {
        const path = `/nodes/${i}/protocolRoles/${protocol}/${role}`;
        if (!supportsRole(node, protocol, role)) throw new Issue(node.id + ' 不支持此协议角色', path, node.id);
        if (id !== null && versions.get(id) !== protocol) {
          throw new Issue(node.id + ' 引用的版本 ' + id + ' 不在对应协议库中，请先调整本机选择', path, node.id);
        }
      }
    }
  });
  p.flows.forEach(({ id, traffic, ipBytes }, i) => {
    if (ipBytes != null && ipBytes < 32 && !(p.lab && (traffic?.kind === 'ipv4' ||
        traffic?.kind === 'udp' && traffic.payload && ipBytes >= 29))) {
      throw new Issue(id + ' · 此业务需要至少 32 B，短载荷请在分层实验直接指定', '/flows/' + i + '/ipBytes');
    }
    if (traffic?.kind === 'dns' && ipBytes !== 46 + traffic.name.length) {
      throw new Issue(`${id} · DNS 查询的 IP 总长应为 ${46 + traffic.name.length} B`, `/flows/${i}/ipBytes`);
    }
    if (traffic?.kind === 'ipv4') {
      if (!p.lab || (traffic.payload != null && traffic.payload.length !== (ipBytes - 20) * 2)) {
        throw new Issue(id + ' · IPv4 载荷需为 IP 总长减去 20 B', '/flows/' + i + '/traffic/payload');
      }
    } else if (traffic?.payload !== undefined && traffic.payload.length !== (ipBytes - 28) * 2) {
      throw new Issue(`${id} · UDP 载荷应为 ${ipBytes - 28} B（IP 总长 − 28），请调整载荷或清空后再改总长`,
        `/flows/${i}/traffic/payload`);
    }
  });
  if (p.flows.reduce((n, flow) => n + flow.count, 0) > limits.maxPackets) throw new Issue('业务原报总数上限 60', '/flows');
  if (bytes(JSON.stringify(p)) > limits.maxInputBytes) throw new Issue('工程超过 1 MiB');
  return p;
}

export function checkMessage(message) {
  if (!validMessage(message)) schemaError(validMessage, '消息');
  return message;
}

export function envelope(type, runId, payload) {
  return { v: 1, type, runId, payload };
}
