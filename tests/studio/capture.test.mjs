import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { captureAt, checkRecord, checkCapture, verifySources } from '../../studio/src/capture.js';
import { samples } from '../../studio/src/library.js';

test('采集设置、每一份源码及回调时刻必须与同一份回放配对', async () => {
  const project = structuredClone(samples.arp.project);
  project.settings.captureInputs = true;
  const sourceDigests = Object.fromEntries(project.protocols.programs.map(v =>
    [v.id, createHash('sha256').update(v.source).digest('hex')]));
  const payload = { sourceDigests };
  checkCapture(project, payload);
  await verifySources(project, payload);
  assert.throws(() => checkCapture(project, {}));
  project.protocols.programs[0].source += '# 一处修改';
  await assert.rejects(verifySources(project, payload), /源码/);
  const e = structuredClone(samples.arp.message.payload.events.find(e => e.data.callback === 'on_resolve'));
  e.data.inputs = { now_ms: e.tMs, local_ip: '192.168.1.10', target_ip: '192.168.1.20' };
  checkRecord(e, sourceDigests);
  assert.throws(() => checkRecord(e, undefined));
  e.data.inputs.now_ms++;
  assert.throws(() => checkRecord(e, sourceDigests));
});

test('旧 RIP 绑定可单独提取，显式选行、保留 null 度量、游标前后和复制隔离', () => {
  const row = (prefix, metric) => ({ prefix, programId: 'R', action: 'ignore', reason: '忽略',
    decisionMetric: null, advertised: metric, candidate: metric + 1, inputs: { entry: { prefix, metric },
      now_ms: 1, ingress: 'p', neighbor_ip: '10.0.0.2', current: null } });
  const e = { seq: 1, kind: 'RIP_RX', tMs: 1, nodeId: 'A', portId: 'p', data: {
    neighborIp: '10.0.0.2', entries: [row('10.0.0.0/24', 1), row('10.0.1.0/24', 5)] } };
  const run = { project: { programs: [{ slot: 'rip', name: '路由', revision: 1, id: 'R', source: '# test' }] },
    result: { sourceDigests: { R: '0'.repeat(64) } }, state: { seq: 1 }, events: [e] };
  checkRecord(e, run.result.sourceDigests);
  assert.throws(() => captureAt(run, e));
  assert.throws(() => captureAt(run, e, -1));
  const value = captureAt(run, e, 1);
  assert.equal(value.case.inputs.entry.metric, 5);
  assert.equal(value.protocols.roles.rip.receive, 'R');
  assert.equal(value.result.metric, null);
  value.case.inputs.entry.metric = 7;
  assert.equal(e.data.entries[1].inputs.entry.metric, 5);
  run.state.seq = 0;
  assert.throws(() => captureAt(run, e, 1));
  e.data.entries[1].inputs.entry.metric = 4;
  assert.throws(() => checkRecord(e, run.result.sourceDigests));
});
