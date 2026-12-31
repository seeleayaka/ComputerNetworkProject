import test from 'node:test';
import assert from 'node:assert/strict';
import { activeFlows, inputKinds } from '../../studio/src/scope.js';
import { addNodes, Draft, renameNode } from '../../studio/src/project.js';
import { splitWorkspace, keepWorkspacePlan, uniquePlan, renameWorkspace, verifyPrepared } from '../../studio/src/workspace-model.js';
import { runtimeOf, putCommand } from '../../studio/src/runtime-model.js';
import { carrierActions, trackControl } from '../../studio/src/runtime-evidence.js';
import { reschedule, stepsOf } from '../../studio/src/plan-model.js';

test('工程改名与拓扑共享撤销顺序，同时保持回放、源码信任与快照内容不变', () => {
  const draft = new Draft();
  const { data, key } = draft;
  draft.trusted = true;
  draft.rename('局域网练习');
  draft.rename('局域网练习');
  assert.equal(draft.undoStack.length, 1);
  assert.equal(draft.dirty, true);
  assert.equal(draft.data, data);
  assert.equal(draft.key, key);
  draft.edit(p => addNodes(p, { host: 1 }));
  draft.rename('主机配置');
  draft.markSaved('wiring');
  assert.equal(draft.dirty, true, '仅保存接线无法代替完整快照');
  draft.markSaved();
  assert.equal(draft.dirty, false);
  draft.undo();
  assert.equal(draft.name, '局域网练习');
  assert.equal(draft.data.nodes.length, 1);
  draft.undo();
  assert.equal(draft.data, data);
  draft.undo();
  assert.equal(draft.name, '未命名工程');
  assert.equal(draft.customName, false);
  assert.equal(draft.trusted, true);
  for (let i = 0; i < 3; ++i) draft.undo(true);
  assert.equal(draft.name, '主机配置');
  assert.equal(draft.customName, true);
  assert.equal(draft.dirty, false);
  assert.equal(draft.trusted, true);
});

function setup() {
  const p = new Draft().data;
  addNodes(p, { host: 2 });
  p.links.push({ id: 'L1', a: { nodeId: 'H1', portId: 'eth0' }, b: { nodeId: 'H2', portId: 'eth0' },
    up: true, delayMs: 1, rateKbps: 10000 });
  p.lab = { layer: 'link', enabled: ['ethernet'], endMs: 1200, inputs: [] };
  p.runtime = { addressing: 'explicit' };
  putCommand(p, { kind: 'port', nodeId: 'H1', portId: 'eth0', up: false, tMs: 100 });
  return p;
}

test('inactive plans retain inherited settings, dynamic actions and a stable identity', () => {
  const p = setup(), baseline = keepWorkspacePlan(p, null, '原计划');
  const changed = structuredClone(p);
  changed.lab.endMs = 400;
  changed.settings.periodMs = 3500;
  changed.runtime.controls[0].tMs = 250;
  const { snapshot } = splitWorkspace(changed, baseline);
  const [active, backup] = snapshot.plans;
  assert.equal(active.lab.endMs, 400);
  assert.equal(snapshot.project.lab.endMs, 1200);
  assert.equal(snapshot.project.settings.periodMs, p.settings.periodMs);
  assert.equal(active.settings.periodMs, 3500);
  assert.equal(active.controls[0].tMs, 250);
  assert.equal(backup.controls[0].tMs, 100);
  assert.equal(snapshot.project.runtime.controls, undefined);
  assert.deepEqual(splitWorkspace(p, baseline), baseline.request);
  assert.throws(() => uniquePlan(snapshot.plans, active, ' 原计划 '), /名称已使用/);
  assert.throws(() => uniquePlan(snapshot.plans, active, ' '), /名称/);
});

test('workspace-only changes can be undone with the active draft and never grant trust', () => {
  const p = setup(), draft = new Draft(p);
  const copy = keepWorkspacePlan(draft.data, null, '备份');
  draft.edit(() => {}, copy);
  assert.ok(draft.dirty);
  draft.markSaved();
  draft.undo();
  assert.equal(draft.workspace, null);
  assert.ok(draft.dirty);
  draft.undo(true);
  assert.equal(draft.workspace, copy);
  assert.equal(draft.dirty, false);
  draft.reset(p);
  assert.equal(draft.workspace, null);
  assert.equal(draft.trusted, false);
});

test('renaming the target keeps controls, device parameters, and condition sources together', () => {
  const p = setup();
  const runtime = runtimeOf(p);
  runtime.devices = { H1: { arp: { retries: 2 } } };
  runtime.controls[0].when = { event: 'RX', nodeId: 'H1', nth: 1 };
  const original = keepWorkspacePlan(p, null, '另一个');
  const copy = renameWorkspace(original, 'H1', 'client', renameNode);
  assert.equal(copy.project.runtime.devices.client.arp.retries, 2);
  for (const plan of copy.request.snapshot.plans) {
    assert.equal(plan.controls[0].nodeId, 'client');
    assert.equal(plan.controls[0].when.nodeId, 'client');
  }
  assert.equal(original.request.snapshot.plans[1].controls[0].nodeId, 'H1');
});

test('absolute control times move on the ruler, relative times do not', () => {
  const p = setup();
  const [step] = stepsOf(p);
  assert.equal(step.kind, 'control');
  reschedule(p, step, 300);
  reschedule(p, step, -1);
  reschedule(p, step, 1201);
  assert.equal(p.runtime.controls[0].tMs, 300);
  p.runtime.controls[0].when = { event: 'RX', nth: 1 };
  assert.equal(stepsOf(p)[0].time, null);
  reschedule(p, step, 700);
  assert.equal(p.runtime.controls[0].tMs, 300);
  putCommand(p, null, 0);
  assert.equal(p.runtime.controls, undefined);
});

test('a port recovery cannot restore a broken cable or the remote admin state', () => {
  const p = setup(), active = new Map(), due = new Map();
  const events = ['H1', 'H2', 'H1', 'H2'].map((nodeId, i) => {
    const tMs = (i + 1) * 100, portId = 'eth0';
    const command = { kind: 'port', nodeId, portId, up: i >= 2, tMs };
    due.set(i, { item: command, start: tMs, parent: null });
    return { kind: 'CONTROL', seq: i + 1, tMs, nodeId, portId, parentSeq: null, data: { index: i, command } };
  });
  for (const [i, event] of events.entries()) {
    trackControl(active, event);
    assert.equal(active.size, [1,2,1,0][i]);
  }
  const actions = [{ linkId: 'L1', tMs: 250, up: false }, { linkId: 'L1', tMs: 450, up: true }];
  assert.throws(() => carrierActions(p, actions, new Map(due), events.slice(1)), /缺少已到期/);
  const states = carrierActions(p, actions, due, events).map(e => e.up);
  assert.deepEqual(states, [false,false,false,false,false,true]);
});

test('preflight must not change reviewed input, port state or explicit address configuration', () => {
  const p = setup(), project = structuredClone(p);
  assert.doesNotThrow(() => verifyPrepared(p, {project}));
  project.runtime.controls[0].up = true;
  assert.throws(() => verifyPrepared(p, {project}), /预检结果改变/);
  project.runtime.controls[0].up = false;
  project.nodes[0].ports[0].ip = '192.168.0.12';
  assert.throws(() => verifyPrepared(p, {project}), /预检结果改变/);
});

test('a v2 layer selection exposes only its selected inputs without guessing a v1 task', () => {
  const p = setup();
  assert.equal(inputKinds(p).primary, 'ethernet');
  assert.deepEqual(activeFlows(p), []);
  delete p.runtime;
  assert.deepEqual(inputKinds(p).kinds, []);
  p.runtime = { addressing: 'explicit' };
  p.lab.layer = 'transport';
  p.lab.enabled = ['udp', 'ethernet'];
  assert.deepEqual(activeFlows(p), ['udp']);
  assert.deepEqual(inputKinds(p).kinds, []);
});
