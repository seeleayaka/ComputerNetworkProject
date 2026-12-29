import assert from 'node:assert/strict';
import test from 'node:test';
import { presets, keyOf } from '../../studio/src/project.js';
import { StudyBatch, editStudy, makeStudy, checkRows } from '../../studio/src/study.js';

const project = structuredClone(presets.direct);
const catalog = { maxRows: 12, variables: [{ id: 'flow.data.ttl', min: 1, max: 255 }] };
const study = {
  format: 'python-lab-study', version: 1, name: 'TTL 对照',
  sweep: { variable: 'flow.data.ttl', values: [1, 64] },
  rules: [{ metric: 'delivered', op: '==', expected: [0, 1], flowId: 'data', ordinal: 1 },
    { metric: 'meanDelayMs', op: 'observe' }],
};

function plan() {
  return study.sweep.values.map((value, index) => {
    const row = { value, index, warnings: [], project: structuredClone(project) };
    row.project.flows[0].ttl = value;
    return row;
  });
}

test('实验方案 · 保留逐组期望、筛选条件和只观察规则，拒绝空值与越界输入', () => {
  const form = editStudy(study);
  assert.deepEqual(makeStudy(form, catalog), study);
  for (const values of ['', '1', '0 64', '2, 2', '3.5 4', '1 Infinity', '2 256']) {
    assert.throws(() => makeStudy({ ...form, values }, catalog));
  }
  form.values = '1，64、65';
  assert.throws(() => makeStudy(form, catalog), /每组/);
  form.rules[0].expected = '';
  assert.throws(() => makeStudy(form, catalog), /期望值/);
  form.rules[0].expected = '0';
  assert.equal(makeStudy(form, catalog).rules[0].expected, 0);
});

test('实验方案 · 全批预检拒绝改错对象、额外源码改动和缺行，支持布尔量与嵌套应答', () => {
  assert.deepEqual(checkRows(project, study, plan()), plan());
  assert.throws(() => checkRows(project, study, plan().slice(1)), /行数/);
  const rows = plan();
  rows[0].project.flows[0].ttl = 64;
  rows[0].project.links[0].delayMs = 1;
  assert.throws(() => checkRows(project, study, rows), /第 1 组/);
  const replaced = plan();
  replaced[1].project.programs[0].source += '\n';
  assert.throws(() => checkRows(project, study, replaced), /第 2 组/);
  const p = structuredClone(project);
  p.flows[0].traffic = { kind: 'echo', reply: true };
  const sweep = { variable: 'flow.data.reply', values: [0, 1] };
  const bools = sweep.values.map((value, index) => ({ project: structuredClone(p), value, index }));
  bools[0].project.flows[0].traffic.reply = false;
  assert.deepEqual(checkRows(p, { sweep }, bools), bools);
  assert.equal(p.flows[0].traffic.reply, true);
});

// Transport-level tests only. Real data is checked separately by study-live.mjs.
function harness(mode) {
  const calls = [];
  const session = {
    generation: 1,
    cancel() { queueMicrotask(() => batch.receive('cancelled', {})); },
    start(row, trusted) {
      assert.equal(trusted, true);
      const runId = 'r-' + calls.length;
      this.active = { runId };
      calls.push(['start', runId, row.flows[0].ttl]);
      queueMicrotask(() => {
        if (mode === 'disconnect') return batch.receive('offline', { message: '断开' });
        if (mode === 'cancel' && calls.length > 2) return batch.stop();
        const replay = { runId, key: keyOf(row), message: { type: 'run.completed', runId },
          result: { warnings: [], build: 'fixture' }, events: [{ seq: 1, tMs: 8 }] };
        batch.receive('completed', { replay });
      });
    },
  };
  const batch = new StudyBatch(session, () => {}, async (action, body) => {
    if (action === 'plan') return { rows: plan() };
    const { index, message } = body;
    calls.push([action, message.runId, index]);
    return { index, runId: mode === 'stale' ? 'older' : message.runId, build: 'fixture', status: 'pass',
      value: study.sweep.values[index], results: [
        { metric: 'delivered', op: '==', expected: index, actual: index, status: 'pass', seq: 1, tMs: 8 },
        { metric: 'meanDelayMs', op: 'observe', expected: null, actual: null, status: 'missing', seq: null, tMs: null },
      ] };
  });
  return { batch, calls };
}

test('实验方案 · 等上组判定完成才启动下一组，零与无样本分别保留', async () => {
  const { batch, calls } = harness();
  await batch.execute(project, study, true);
  assert.deepEqual(calls, [['start', 'r-0', 1], ['evaluate', 'r-0', 0], ['start', 'r-2', 64], ['evaluate', 'r-2', 1]]);
  assert.deepEqual(batch.rows[0].results.map(r => r.actual), [0, null]);
  assert.equal(project.flows[0].ttl, 64);
});

test('实验方案 · 断线、取消和错误运行编号均停止后续提交，保留已完成行', async () => {
  for (const [mode, count, saved] of [['disconnect', 1, 0], ['cancel', 3, 1], ['stale', 2, 0]]) {
    const { batch, calls } = harness(mode);
    await assert.rejects(batch.execute(project, study, true));
    assert.equal(calls.length, count);
    assert.equal(batch.rows.length, saved);
  }
});
