import assert from 'node:assert/strict';
import test from 'node:test';
import { presets, keyOf } from '../../studio/src/project.js';
import { StudyBatch, editStudy, makeStudy, checkRows, challengeVerdict } from '../../studio/src/study.js';
import { series, curveData, durationNote, metricTitle, studyMarkdown, studySvg } from '../../studio/src/study-report.js';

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

test('故障排查 · 仅允许范围内、改对且全部组实测通过才能标记修复', () => {
  const check = { eligible: true, repaired: true, study };
  const pass = { status: 'pass' };
  assert.equal(challengeVerdict(check, [pass, pass]), '已修复');
  assert.equal(challengeVerdict({ ...check, eligible: false }, [pass, pass]), '超出修复范围');
  assert.equal(challengeVerdict({ ...check, repaired: false }, [pass, pass]), '尚未修复');
  assert.equal(challengeVerdict(check, [pass]), '核对未完成');
  for (const status of ['fail', 'missing', 'observed']) {
    assert.equal(challengeVerdict(check, [pass, { status }]), '尚未修复');
  }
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

test('导出 · 只保留已完成组的真实读数，标记中止组并转义外部文本', async () => {
  const { batch } = harness('cancel');
  await assert.rejects(batch.execute(project, study, true));
  const row = batch.rows[0];
  row.replay.result.endMs = 12;
  row.warnings.push('dropOnce 未命中 | <注入>\n[链接](local)');
  row.replay.project = { programs: [{ source: 'NO_CODE_IN_REPORT' }] };
  row.results[0].label = '交付个数';
  row.results[1].label = '平均时延';
  const report = {
    study: { ...study, name: '<img src=x> | [链接](local)' }, rows: batch.rows, lastIndex: 1,
    source: '整网', topology: '手搭工程', variable: { id: 'flow.data.ttl', label: 'TTL <A>', current: 64 }, metric: 0,
  };
  assert.equal(series(report).bars[0].width, 0);
  const md = studyMarkdown(report);
  assert.match(md, /未完成/);
  assert.match(md, /#1 · 8 ms/);
  assert.match(md, /无样本/);
  assert.ok(md.includes('运行提示** · dropOnce 未命中 \\| &lt;注入&gt; \\[链接\\](local)'));
  assert.doesNotMatch(md, /NO_CODE_IN_REPORT|<img|NaN|undefined/);
  report.metric = 1;
  assert.equal(series(report).bars[0].width, null);
  const svg = studySvg(report);
  assert.match(svg, /TTL &lt;A&gt;/);
  assert.match(svg, /已完成 1 \/ 2 组/);
  assert.doesNotMatch(svg, /NO_CODE_IN_REPORT|NaN|undefined/);
});

test('折线图 · 数值间隔、断点、零值、近邻标签和原有运行顺序', () => {
  const values = [1500, 700, 900, 907, 908];
  const rows = values.map((value, index) => ({ value, index, results: [{ actual: [0, 3, 2, null, 2][index] }] }));
  const { points, path } = curveData({ rows, metric: 0 });
  assert.deepEqual(rows.map(r => r.value), values);
  assert.deepEqual(points.map(p => p.value), [700, 900, 907, 908, 1500]);
  assert.deepEqual(points.filter(p => p.label).map(p => p.value), [700, 900, 1500]);
  assert.equal(points[1].x - points[0].x, (points[4].x - points[0].x) / 4);
  assert.equal(points[2].y, undefined);
  assert.equal(points[4].y, 180);
  assert.equal(path.replace(/[^ML]/g, ''), 'MLML');
  assert.equal(curveData({ rows: [rows[3]], metric: 0 }).path, '');
  assert.doesNotMatch(curveData({ rows: [rows[0]], metric: 0 }).path, /NaN|Infinity/);
});

test('实测范围 · 区分同名设备和通信流，不同结束时刻提示核对观测时长', () => {
  const metric = { label: '发出帧', unit: '帧' };
  assert.equal(metricTitle({ nodeId: 'R1', flowId: 'R1' }, metric), '发出帧（帧） · 设备 R1 · 流 R1');
  const row = endMs => ({ replay: { result: { endMs } } });
  assert.equal(durationNote([row(2500), row(2500)]), '');
  assert.match(durationNote([row(2500), row(3500)]), /观测时长/);
});
