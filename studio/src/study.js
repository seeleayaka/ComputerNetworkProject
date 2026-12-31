import { bytes, Issue, limits } from './contract.js';
import { byId, keyOf } from './project.js';
import { assigned, byKey, fits, userFields } from './extension-model.js';
import { equalJSON } from './report.js';
import { studyRequest } from './transport.js';

export const operators = { '>=': '≥', '==': '=', '<=': '≤', '>': '>', '<': '<', '!=': '≠', observe: '仅观察' };
export const outcomes = { pass: '通过', fail: '未通过', missing: '无样本', observed: '已观察' };

export function challengeVerdict(check, rows) {
  const expected = check.study.sweep?.values.length ?? 1;
  if (check.eligible !== true) return '超出修复范围';
  if (rows.length !== expected) return '核对未完成';
  return check.repaired === true && rows.every(row => row.status === 'pass') ? '已修复' : '尚未修复';
}

function values(text, label) {
  const items = text.trim().split(/[,，、\s]+/);
  if (items.some(item => !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(item) || !Number.isFinite(+item))) {
    throw new Issue(label + '需填写数值，多个值用逗号或空格分隔');
  }
  return items.map(Number);
}

// An ordinal must exist in every group, even when the draft sends fewer packets.
export function packetOptions(form, flow, ordinal) {
  let count = flow.count;
  if (form.variable === 'flow.' + flow.id + '.count') {
    try {
      const list = values(form.values, '变量取值');
      count = list.every(n => Number.isInteger(n) && n > 0) ? list.reduce((a, b) => Math.min(a, b)) : 0;
    } catch {
      count = 0;
    }
  }
  const options = [['', '全部包']];
  for (let n = 1; n <= Math.min(count, limits.maxPackets); n++) options.push([n, '第 ' + n + ' 包']);
  if (ordinal > count) options.push([ordinal, '第 ' + ordinal + ' 包（' + (count ? '超出原报数' : '请检查取值') + '）']);
  return options;
}

export function editStudy(study) {
  return {
    name: study.name, variable: study.sweep?.variable ?? '', values: study.sweep?.values.join(', ') ?? '',
    rules: study.rules.map(rule => ({ ...rule, expected: [rule.expected].flat().join(', ') })),
  };
}

export function makeStudy(form, catalog) {
  let sweep = null;
  if (!form.name.trim()) throw new Issue('请填写对比名称');
  if (form.variable) {
    const variable = catalog.variables.find(v => v.id === form.variable);
    if (!variable) throw new Issue('当前工程无此变量，请重新选择');
    const list = values(form.values, '变量取值');
    if (list.length < 2 || list.length > catalog.maxRows || new Set(list).size !== list.length) {
      throw new Issue('请填写 2 至 ' + catalog.maxRows + ' 个互不重复的取值');
    }
    if (list.some(n => !Number.isInteger(n) || n < variable.min || n > variable.max)) {
      throw new Issue('变量取值必须是 ' + variable.min + ' 至 ' + variable.max + ' 之间的整数');
    }
    sweep = { variable: variable.id, values: list };
  }
  const rules = form.rules.map(({ metric, op, expected, nodeId, flowId, ordinal }, i) => {
    const rule = { metric, op };
    if (nodeId) rule.nodeId = nodeId;
    if (flowId) rule.flowId = flowId;
    if (flowId && ordinal) rule.ordinal = +ordinal;
    if (op !== 'observe') {
      const label = '第 ' + (i + 1) + ' 条规则的期望值';
      const list = values(expected, label);
      if (list.length !== 1 && list.length !== sweep?.values.length) {
        throw new Issue(label + '需填一个数，或按变量顺序为每组各填一个数');
      }
      rule.expected = list.length === 1 ? list[0] : list;
    }
    return rule;
  });
  return { format: 'python-lab-study', version: 1, name: form.name.trim(), sweep, rules };
}

// Only resolve known controls. Imported IDs cannot supply arbitrary property paths.
function control(project, variable) {
  const parts = variable.split('.');
  const [kind, id, field, leaf] = parts;
  const size = kind === 'settings' ? 2 : kind === 'port' || (kind === 'flow' && field === 'input') ? 4 : 3;
  if (parts.length !== size) throw new Issue('当前工作台不支持此变量');
  if (kind === 'settings' && ['periodMs', 'warmupMs', 'coldArp'].includes(id)) return [project.settings, id];
  if (kind === 'port' && leaf === 'mtu') return [byId(byId(project.nodes, id)?.ports, field), leaf];
  if (kind === 'link' && ['delayMs', 'rateKbps', 'up'].includes(field)) return [byId(project.links, id), field];
  if (kind === 'flow') {
    const flow = byId(project.flows, id);
    if (field === 'input' && flow?.traffic?.kind === 'extension') {
      const x = byKey(project, flow.traffic.protocol);
      const version = x && assigned(byId(project.nodes, flow.source), x, 'send');
      const input = version && userFields(x, version).find(f => f.type !== 'text' && f.key === leaf);
      if (!input) throw new Issue('发送程序未提供这个数值输入');
      const owner = flow.traffic.values;
      if (!Object.hasOwn(owner, leaf)) owner[leaf] = input.initial;
      return [owner, leaf, input];
    }
    if (field === 'reply') return [flow?.traffic, field];
    if (['ipBytes', 'ttl', 'df', 'count', 'startMs', 'intervalMs'].includes(field)) return [flow, field];
  }
  throw new Issue('当前工作台不支持此变量');
}

// Verify the entire returned project, including unmodified sources and bindings,
// against a local copy with just the declared field changed.
export function checkRows(project, study, rows) {
  const targets = study.sweep?.values ?? [null];
  const expected = structuredClone(project);
  const [owner, key, input] = study.sweep ? control(expected, study.sweep.variable) : [];
  if (study.sweep && (!owner || !Object.hasOwn(owner, key))) throw new Issue('找不到指定的变量');
  if (!Array.isArray(rows) || rows.length !== targets.length) throw new Issue('对比结果行数与预期不符');
  return rows.map((row, index) => {
    const value = targets[index];
    if (input && !fits(input, value)) throw new Issue('对比取值超出程序声明的范围');
    if (owner) owner[key] = typeof owner[key] === 'boolean' ? Boolean(value) : value;
    if (row.index !== index || row.value !== value || !equalJSON(row.project, expected)) {
      throw new Issue('第 ' + (index + 1) + ' 组与预期工程不符，请检查本机服务版本');
    }
    return row;
  });
}

// Check the consistency of the returned readings without simulating any protocol.
const matches = {
  '==': (a, b) => a === b, '!=': (a, b) => a !== b, '<': (a, b) => a < b,
  '<=': (a, b) => a <= b, '>': (a, b) => a > b, '>=': (a, b) => a >= b,
};

function checkResult(result, row, rules, replay) {
  const error = new Issue('评估结果与本组运行不一致，已停止');
  if (result?.runId !== replay.runId || result.build !== replay.result.build ||
      result.index !== row.index || result.value !== row.value ||
      !Array.isArray(result.results) || result.results.length !== rules.length) throw error;
  const required = new Set();
  result.results.forEach((item, i) => {
    const { metric, op, expected, nodeId, flowId, ordinal } = rules[i];
    const target = Array.isArray(expected) ? expected[row.index] : expected ?? null;
    if (item?.metric !== metric || item.op !== op || item.expected !== target ||
        (item.actual !== null && !Number.isFinite(item.actual))) throw error;
    const status = item.actual === null ? 'missing' : op === 'observe' ? 'observed' :
      matches[op](item.actual, target) ? 'pass' : 'fail';
    if (item.status !== status) throw error;
    if (op !== 'observe') required.add(status);
    const inputs = new Set(replay.events.filter(e => e.kind === 'LAB_INPUT' && e.data.inputId === flowId &&
      (!ordinal || e.data.ordinal === ordinal)).map(e => e.traceId));
    const inScope = event => (!nodeId || event.nodeId === nodeId) && (!flowId ||
      inputs.has(event.traceId) || replay.result.metrics.packets.some(p => p.traceId === event.traceId && p.flowId === flowId &&
        (!ordinal || ordinal === p.ordinal)));
    if (metric.startsWith('reading.')) {
      const [, version, key] = metric.split('.');
      const sample = replay.events.findLast(e => e.kind === 'EXTENSION' && e.data.programId === version &&
        Object.hasOwn(e.data.observations ?? {}, key) && inScope(e));
      if (item.seq !== (sample?.seq ?? null) || item.actual !== (sample?.data.observations[key] ?? null)) throw error;
    }
    if (item.seq === null) {
      if (item.tMs !== null) throw error;
      return;
    }
    const event = replay.events[item.seq - 1];
    if (!event || item.seq !== event.seq || item.tMs !== event.tMs || !inScope(event)) throw error;
  });
  const verdict = ['fail', 'missing', 'pass'].find(s => required.has(s)) ??
    (result.results.every(item => item.actual === null) ? 'missing' : 'observed');
  if (result.status !== verdict) throw error;
}

export class StudyBatch {
  controller = new AbortController();
  rows = [];
  constructor(session, update, post = studyRequest) {
    this.session = session;
    this.update = update;
    this.post = post;
  }

  stop() {
    this.controller.abort();
    if (this.pending) this.session.cancel();
  }

  // Session performs the normal v1 validation and runId checks first.
  receive(type, data) {
    const pending = this.pending;
    if (!pending || !['completed', 'offline', 'error', 'cancelled'].includes(type)) return false;
    this.pending = null;
    if (type === 'completed' && data.replay.runId === pending.id) pending.resolve(data.replay);
    else pending.reject(data.error ?? new Issue(data.message ?? (type === 'cancelled' ? '本组已取消' : '运行编号不符')));
    return true;
  }

  run(project, trusted) {
    this.session.start(project, trusted);
    if (!this.session.active) throw new Issue('运行未能发出');
    return new Promise((resolve, reject) => { this.pending = { id: this.session.active.runId, resolve, reject }; });
  }

  async execute(project, study, trusted, existing = null) {
    const { signal } = this.controller;
    const generation = this.session.generation;
    const check = () => {
      signal.throwIfAborted();
      if (generation !== this.session.generation) throw new Issue('连接已变化，后续组未运行');
    };
    if (existing && (study.sweep || existing.unverified || existing.key !== keyOf(project))) {
      throw new Issue('仅可判定与草稿一致的单轮回放');
    }
    const plan = await this.post('plan', { project, study }, signal);
    const rows = checkRows(project, study, plan.rows);
    const runIds = new Set();
    let size = 0;
    for (const row of rows) {
      check();
      this.update(row, existing ? '判定中' : '运行中');
      const replay = existing ?? await this.run(row.project, trusted);
      check();
      const { message, runId } = replay;
      if (message.type !== 'run.completed' || runId !== message.runId || runIds.has(runId) ||
          replay.key !== keyOf(existing ? project : row.project)) throw new Issue('回放与本组工程或运行编号不一致');
      runIds.add(runId);
      this.update(row, '判定中');
      const result = await this.post('evaluate', { project, study, index: row.index, message }, signal);
      check();
      checkResult(result, row, study.rules, replay);
      this.rows.push({ ...result, replay, warnings: [...new Set([...row.warnings, ...replay.result.warnings])] });
      this.update(row, '已完成');
      size += bytes(JSON.stringify(message));
      if (size >= 48 * 1024 ** 2 && this.rows.length < rows.length) {
        throw new Issue('已保留的回放达到 48 MiB，已停止。请减少每轮输入次数或分批运行');
      }
    }
  }
}
