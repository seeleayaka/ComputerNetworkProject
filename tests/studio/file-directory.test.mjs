import assert from 'node:assert/strict';
import test from 'node:test';
import { FileDirectory, builtins, fileKind, filePage } from '../../studio/src/file-directory.js';
import { indexFiles } from '../../studio/src/file-import.js';
import { editableSchedule, splitWorkspace } from '../../studio/src/workspace-model.js';
import { wiring } from '../../studio/src/snapshot.js';
import { presets } from '../../studio/src/project.js';

test('large catalogs cross source boundaries without missing or repeating rows', () => {
  const files = n => Array.from({ length: n }, (_, i) => ({ name: '文件 ' + i }));
  const sources = [['本页', files(3)], ['本机服务', files(10000)], ['网页内置', files(6)]];
  const seen = [];
  for (let i = 0; i < Math.ceil(10009 / 9); i++) {
    const { visible, page, count } = filePage(sources, '', i, 9);
    assert.equal(page, i);
    assert.equal(count, 10009);
    const rows = visible.flatMap(([, rows]) => rows);
    assert.ok(rows.length <= 9);
    seen.push(...rows);
  }
  assert.deepEqual(seen, sources.flatMap(([, rows]) => rows));
  const match = filePage(sources, '本机服务 文件 ９９９９', 99, 8);
  assert.equal(match.count, 1);
  assert.equal(match.page, 0);
  assert.equal(match.visible[0][1][0], sources[1][1].at(-1));
  assert.deepEqual(filePage(sources, '查无此项', 1, 8).visible, []);
});

test('wiring and configured files stay distinct regardless of old project names', () => {
  const file = wiring(presets.campus);
  assert.equal(fileKind(file, 'campus.project.json'), 'topology');
  assert.equal(fileKind(file, 'empty.snapshot.json'), 'snapshot');
  assert.equal(fileKind(presets.campus, 'campus.project.json'), 'snapshot');
  for (const template of builtins('topology')) {
    assert.deepEqual(template.project.flows, []);
    assert.deepEqual(template.project.actions, []);
    assert.ok(template.project.nodes.every(n => n.ports.every(p => p.ip === null && p.gateway === null)));
  }
});

test('remembering a file resets filters, keeps the draft independent and preserves both same-name revisions', () => {
  const dir = new FileDirectory();
  const file = structuredClone(presets.campus);
  dir.query = 'search';
  dir.pages.snapshot = 12;
  const entry = dir.remember('snapshot', '课堂', file);
  assert.equal(dir.query, '');
  assert.equal(dir.pages.snapshot, 0);
  const lookup = query => filePage([['本页', dir.snapshot]], query, 0, 8).count;
  assert.equal(lookup('课堂.project.json'), 0);
  assert.equal(dir.remember('snapshot', '课堂', file, '课堂.project.json'), entry);
  assert.equal(lookup('课堂.project.json'), 1);
  assert.equal(dir.remember('snapshot', '课堂', file, '课堂.snapshot.json'), entry);
  assert.equal(lookup('课堂.snapshot.json'), 1);
  assert.equal(lookup('课堂.project.json'), 1);
  file.nodes[0].x++;
  assert.notEqual(entry.project.nodes[0].x, file.nodes[0].x);
  assert.equal(dir.remember('snapshot', '课堂', file).label, '课堂 (2)');
  assert.equal(dir.snapshot.length, 2);
  assert.equal(new FileDirectory().snapshot.length, 0);
});

test('bulk indexing keeps lightweight geometry, discards duplicates and never publishes a canceled batch', async () => {
  const dir = new FileDirectory();
  const name = '小组.project.json';
  const file = new File([JSON.stringify(presets.lan3)], name);
  const other = new File([JSON.stringify(presets.campus)], name);
  const bad = new File(['{'], 'invalid.json');
  const stop = { done: 0 };
  const pending = indexFiles(dir, [file, other], stop, () => {});
  stop.cancelled = true;
  await pending;
  assert.equal(dir.snapshot.length, 0);
  const result = await indexFiles(dir, [file, file, other, bad], { done: 0 }, () => {});
  assert.deepEqual([result.added, result.repeated, result.skipped.length], [2, 1, 1]);
  assert.equal(dir.snapshot[1].label, '小组 (2)');
  assert.equal(dir.snapshot[0].local, file);
  assert.equal(dir.snapshot[0].project.programs, undefined);
  assert.equal(dir.snapshot[0].project.nodes[0].ports, undefined);
});

test('incomplete simple plans keep their broken references editable without applying unverified overrides', () => {
  const { snapshot, planId } = splitWorkspace(presets.campus);
  const plan = snapshot.plans.find(p => p.id === planId);
  plan.actions[0].linkId = 'removed';
  const draft = editableSchedule(snapshot, planId);
  assert.equal(draft.actions[0].linkId, 'removed');
  assert.equal(draft.flows.length, presets.campus.flows.length);
  assert.deepEqual(snapshot.project.actions, []);
  plan.devices = { R1: {} };
  assert.equal(editableSchedule(snapshot, planId), null);
});
