import assert from 'node:assert/strict';
import test from 'node:test';
import recordings from '../../studio/examples/recordings.json' with { type: 'json' };
import { unpack } from '../../studio/src/lessons.js';
import { Replay } from '../../studio/src/replay.js';
import { Draft, presets, workspaceProject } from '../../studio/src/project.js';
import { activity, allMeters, meterSlice, signalBits } from '../../studio/src/layers.js';
import { eventPair, lineSample, sampleStart } from '../../studio/src/readings.js';
import { fragmentRanges, meterSeries } from '../../studio/src/series.js';
import { verifySources } from '../../studio/src/capture.js';
import { lessonMoment } from '../../studio/src/trace.js';
import { samples } from '../../studio/src/library.js';

async function open(id) {
  const { project, message } = await unpack(recordings[id]);
  return new Replay(project, message);
}

test('新建及场景默认完整记录，关闭的设置和旧回放原样保留', () => {
  for (const project of [new Draft().data, ...Object.values(presets).map(workspaceProject)]) {
    assert.equal(project.settings.captureBuiltins, true);
    assert.equal(project.settings.captureInputs, true);
  }
  const old = samples.arp.project;
  assert.notEqual(workspaceProject(old), old);
  assert.deepEqual(new Draft(old).data, old);
  const explicit = structuredClone(old);
  explicit.settings.captureInputs = true;
  explicit.settings.captureBuiltins = false;
  assert.deepEqual(workspaceProject(explicit), explicit);
  const legacy = new Replay(old, samples.arp.message);
  legacy.seek(legacy.events.length);
  assert.equal(lineSample(legacy, legacy.events.find(e => e.kind === 'TX')), null);
  assert.equal(meterSlice(legacy, { layer: 'transport' }).rows.length, 0);
});

test('工作台八个回放的摘要、程序输入和线路记录均可核对', async () => {
  for (const key of Object.keys(recordings)) {
    const r = await open(key);
    await verifySources(r.project, r.result);
    assert.equal(r.result.captureBuiltins, true);
    r.seek(r.events.length);
    const events = new Set();
    for (const { layer, scope } of allMeters(r, {}).meters) {
      for (const [position, e] of scope.rows.entries()) {
        if (events.has(e)) continue;
        events.add(e);
        const pair = eventPair(e);
        assert.equal(pair.length, 2);
        for (const item of pair) {
          assert.equal(typeof item, 'string', key + ' #' + e.seq);
          assert.doesNotMatch(item, /undefined|NaN/);
        }
        if (e.kind === 'TX') {
          const sample = lineSample(r, e);
          assert.ok(sample?.result.raw);
          assert.equal(sample.inputs.payload, e.data.frameHex);
          assert.ok(sample.event.seq <= e.seq);
        }
        if (position % 31 === 0) {
          const spec = meterSeries(layer, { ...scope, position, event: e });
          assert.ok(spec.points.every(p => p.seq <= e.seq));
        }
      }
    }
  }
});

test('五层共用一个游标，回退、同毫秒单步和设备筛选均不会显示未来记录', async () => {
  const run = await open('five-layers');
  lessonMoment(run, 'five-layers');
  const selected = allMeters(run, {});
  assert.deepEqual(selected.meters.map(m => m.scope.event.seq), [82,81,80,77,75]);
  assert.deepEqual(eventPair(selected.meters[3].scope.event), ['49153 → 53 · 载荷 26 B', 'UDP 段 34 B']);
  assert.deepEqual(eventPair(run.events[191]), ['lab.test · ID 1', '客户端收到应答 · 192.0.2.7']);
  for (const n of [192, 191, 156, 82, 74, 73, 72, 0, 299, 0]) {
    run.seek(n);
    for (const options of [{}, { nodeId:'H2' }, { trace:'packet-1' }]) {
      const current = activity(run, options);
      for (const { layer, scope } of allMeters(run, options).meters) {
        assert.equal(current[layer].count, scope.rows.length);
        assert.equal(current[layer].latest, scope.event);
        assert.ok(scope.rows.every(e => e.seq <= n));
        if (!n) assert.equal(scope.event, undefined);
        if (scope.event) assert.ok(meterSeries(layer, scope).points.every(p => p.seq <= n));
      }
    }
  }
  run.seek(191);
  const before = activity(run, {}).app;
  run.seek(192);
  const after = activity(run, {}).app;
  assert.equal(after.count, before.count + 1);
  assert.equal(after.latest.tMs, before.latest.tMs);
  run.seek(191);
  assert.deepEqual(activity(run, {}).app, before);
  run.seek(189);
  assert.deepEqual(fragmentRanges(run.current), [[0,48],[48,50]]);
  assert.deepEqual(fragmentRanges(run.events[155]), [[0,48],[48,50]]);
});

test('排队分片使用各自编码，发送期间按进度读取真实样值且不越界', async () => {
  const run = await open('campus');
  lessonMoment(run, 'campus');
  const frames = [...run.state.flights.values()];
  const sources = frames.map(f => lineSample(run, f));
  assert.equal(new Set(sources.map(s => s.event.seq)).size, 3);
  for (const [i, tx] of frames.entries()) {
    const sample = sources[i], raw = sample.result.raw;
    assert.equal(sample.event.seq, tx.parentSeq);
    assert.equal(sampleStart(tx, sample, tx.tMs), 0);
    const mid = sampleStart(tx, sample, tx.tMs + tx.data.txMs / 2);
    assert.ok(mid > 0 && mid < raw.length * 4);
    assert.equal(signalBits(raw, mid, 32), signalBits(raw, 0, raw.length * 4).slice(mid, mid + 32));
    assert.equal(sampleStart(tx, sample, run.result.endMs), raw.length * 4 - 32);
  }
  run.seek(frames[0].seq - 1);
  assert.equal(lineSample(run, frames[0]), null);
});
