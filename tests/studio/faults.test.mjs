import test from 'node:test';
import assert from 'node:assert/strict';
import { faultRows } from '../../studio/src/faults.js';

const make = () => ({
  atEnd: true, result: { endMs: 1500 }, project: {
    settings: {}, lab: { inputs: [] }, actions: [], flows: [],
  }, events: [],
});

test('scheduled, triggered and unchanged links remain distinct and point to their own events', () => {
  const r = make();
  r.project.actions = [
    { linkId: 'L1', tMs: 0, up: true }, { linkId: 'L1', tMs: 50, up: false, when: {} },
    { linkId: 'L1', tMs: 0, up: true, when: {} }, { linkId: 'L1', tMs: 1200, up: true, when: {} },
  ];
  const cause = { kind: 'TRIGGER', seq: 4, tMs: 500, data: { group: 'actions', index: 1, dueMs: 550 } };
  const change = { kind: 'LINK', seq: 5, parentSeq: 4, tMs: 550, data: { linkId: 'L1', up: false } };
  r.events = [cause, change, { kind: 'TRIGGER', seq: 9, tMs: 1100, data: { group: 'actions', index: 3, dueMs: 2300 } }];
  const rows = faultRows(r);
  assert.deepEqual(rows.map(x => x.status), ['无状态变化', '状态已切换', '条件未触发', '已触发，执行时刻超出本轮']);
  assert.equal(rows[1].event, change);
  assert.equal(rows[1].cause, cause);
  assert.match(rows[1].title, /550 ms/);
  assert.deepEqual(faultRows({ ...r, atEnd: false }), []);
  assert.deepEqual(faultRows({ ...r, unverified: true }), []);
});

test('a coincident fragment drop never counts as TCP fault injection or another flow', () => {
  const r = make();
  r.project.flows = ['A', 'B'].map(id => ({ id, source: 'H1', target: 'H2', traffic: { fault: 'first_ack' } }));
  r.project.settings.dropOnce = { flowId: 'A', ordinal: 3, fragmentIndex: 2, nodeId: 'R1', portId: 'lan1' };
  r.events.push({ kind: 'SEND', traceId: 'T', data: { flowId: 'B', ordinal: 2 } },
    { kind: 'WIRE_DROP', traceId: 'T', data: { reason: 'link_changed_in_flight' } });
  assert.deepEqual(faultRows(r).map(row => row.status), ['未命中', '未命中', '未命中']);
  r.events.push({ kind: 'HANDOFF', data: { reason: 'injected' } },
    { kind: 'WIRE_DROP', traceId: 'T', data: { reason: 'tcp_first_ack' } });
  const rows = faultRows(r);
  assert.deepEqual(rows.map(row => row.status), ['该片已丢弃', '未命中', '原报 #2 已注入丢失']);
  assert.match(rows[2].title, /H2 → H1/);
  assert.match(rows[0].title, /原报 #3 第 2 片/);
});

test('ordinary traffic does not occupy a fault control', () => {
  const r = make();
  r.project.flows = [{ id: 'F1', traffic: { kind: 'udp' } }];
  assert.deepEqual(faultRows(r), []);
  r.project.lab.inputs.push({ id: 'frame', when: { event: 'LINK' } });
  assert.equal(faultRows(r)[0].status, '条件未触发');
});
