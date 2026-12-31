// Cross-check Python's real outputs with Studio's independent verifier and meters.
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Replay } from '../../studio/src/replay.js';
import { taskScope, taskCounts, selectedLayers } from '../../studio/src/task.js';
import { eventPair } from '../../studio/src/readings.js';
import { sentDatagram, segment, parseDatagram, trafficRows } from '../../studio/src/datagrams.js';
import { summary } from '../../studio/src/report.js';

const folder = process.argv[2] ?? 'build/verify/cases';
const files = (await readdir(folder)).filter(x => x.endsWith('.replay.json'));
assert.ok(files.length);
let checked = 0;
for (const file of files) {
  try {
    const { project: p, message } = JSON.parse(await readFile(join(folder, file), 'utf8'));
    const run = new Replay(p, message);
    const reject = change => {
      const copy = structuredClone(message);
      change(copy.payload.events);
      assert.throws(() => new Replay(p, copy));
    };
    const last = run.events.at(-1);
    if (last?.kind === 'LAB_OUTPUT') reject(events => events.pop());
    if (run.events.some(e => e.kind === 'LAB_OUTPUT')) {
      reject(events => { events.find(e => e.kind === 'LAB_OUTPUT').data.payload = 'ddee'; });
      reject(events => { events.find(e => e.kind === 'LAB_OUTPUT').data.src = '02:de:ad:be:ef:ff'; });
    }
    if (file.includes('tcp-retry')) {
      reject(events => {
        for (const e of events) {
          if (e.data.reason === 'tcp_first_ack') e.data.reason = 'tcp_first_data';
          else if (e.data.reason === 'tcp_first_data') e.data.reason = 'tcp_first_ack';
        }
      });
    }
    if (file.includes('web-session')) reject(events => {
      events.find(e => e.kind === 'TRIGGER').parentSeq = 1;
    });
    if (file.includes('ipv4-loss')) {
      const edited = structuredClone(p);
      edited.settings.dropOnce.fragmentIndex = 1;
      assert.throws(() => new Replay(edited, message));
    }
    run.seek(run.events.length);
    const traffic = trafficRows(run);
    if (file.includes('burst')) assert.ok(traffic.some(r => r.fragments === 12));
    if (file.startsWith('30-')) assert.ok(traffic.length && traffic.every(r => r.transparent));
    if (file.startsWith('32-')) assert.deepEqual(traffic, []);
    for (const e of run.events) {
      const raw = sentDatagram(e);
      if (raw?.startsWith('45')) assert.equal(parseDatagram(raw).check.valid, true);
      if (e.kind === 'EXTENSION' && e.data.protocol === 'tcp' && e.data.action === 'down') {
        const sent = run.history(e.traceId).find(s => s.kind === 'SEND');
        const { src, dst } = sent.data;
        const t = segment(e.data.outputs.hex, src, dst);
        assert.equal(t.check.valid, true);
        assert.equal(t.seq, e.data.outputs.values.seq);
        assert.equal(t.ack, e.data.outputs.values.ack);
        if (file.includes('tcp-retry') && t.size) assert.ok(t.check.padded);
      }
    }
    run.seek(0);
    assert.deepEqual(trafficRows(run), []);
    const selected = selectedLayers(p).map(([id]) => id);
    if (p.lab.goal === 'rip' && !p.lab.enabled.includes('udp')) {
      assert.ok(!selected.includes('transport'), 'UDP 载送 RIP 通告时无需单列传输层');
      assert.ok(selected.includes('network'));
    }
    for (const e of run.events) {
      const readings = eventPair(e, 0, p);
      const text = summary(e);
      assert.doesNotMatch([text, ...readings].join(' '), /undefined|NaN/, e.kind + ' ' + JSON.stringify({ readings, text }));
    }
    const n = run.events.length;
    for (const seq of [...Array.from({ length: n + 1 }, (_, i) => i), 0, n, Math.floor(n / 2), 0]) {
      run.seek(seq);
      const scope = taskScope(run);
      for (const m of scope.meters) {
        assert.ok(selected.includes(m.layer));
        for (const e of m.scope.rows) {
          assert.ok(e.seq <= seq);
          assert.equal(e.traceId, scope.key);
        }
      }
      if (seq === 0) assert.equal(scope.trail.length, 0);
      const counts = taskCounts(run);
      if (seq === n || seq === 0) for (const kind of ['TX', 'LAB_INPUT', 'LAB_OUTPUT', 'SEND']) {
        assert.equal(counts[kind] ?? 0, run.events.slice(0, seq).filter(e => e.kind === kind).length);
      }
      for (const e of [...scope.trail, ...scope.siblings]) assert.ok(e.seq <= seq);
    }
    checked += n;
    console.log('OK', file, n);
  } catch (error) {
    console.error('FAIL', file, error.path ?? '', error.stack?.split('\n').slice(0, 4).join(' '));
    process.exitCode = 1;
  }
}
console.log('checked', checked, 'events');
