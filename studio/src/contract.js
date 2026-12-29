import { visit } from 'jsonc-parser';
import validProject from '../build/project.cjs';
import validMessage from '../build/message.cjs';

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
function schemaError(check, prefix) {
  const { keyword, instancePath, params } = check.errors[0];
  const bound = { minimum: '最小值', exclusiveMinimum: '必须大于', maximum: '最大值',
    maxItems: '数量上限', maxLength: '长度上限' }[keyword];
  const msg = bound ? `${bound} ${params.limit}` : errors[keyword] || '字段不符合 v1 契约';
  const path = instancePath + (keyword === 'required' ? '/' + params.missingProperty : '');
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

export function checkDraft(p) {
  if (p?.format !== 'python-lab' || p.version !== 1) throw new Issue('工程版本不兼容，需要 python-lab v1');
  if (!validProject(p)) schemaError(validProject, '工程');
  for (const key of ['nodes', 'links', 'programs', 'flows']) unique(p[key], '/' + key);
  p.nodes.forEach((node, i) => unique(node.ports, `/nodes/${i}/ports`));
  p.programs.forEach(({ source }, i) => {
    if (bytes(source) > 65536) throw new Issue('源码超过 64 KiB', `/programs/${i}/source`);
    if (source.includes('\r') || !source.isWellFormed()) throw new Issue('源码需要有效的 UTF-8 和 LF 换行');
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
