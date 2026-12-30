import assert from 'node:assert/strict';
import test from 'node:test';
import recordings from '../../studio/examples/recordings.json' with { type: 'json' };
import { lessons, lessonLayout, unpack } from '../../studio/src/lessons.js';
import { chapters, lessonMoment, packetView, splitMoment } from '../../studio/src/trace.js';
import { Replay } from '../../studio/src/replay.js';
import { keyOf } from '../../studio/src/project.js';

async function replay(id) {
  const { project, message } = await unpack(recordings[id]);
  return new Replay(project, message);
}

test('五个校园网回放均为配对的协议记录，展示坐标不改变输入', async () => {
  const expected = {
    campus: ['TX', 28, 2, 30], 'campus-reject': ['DROP', 18, 12, 0],
    mtu1500: ['FORWARD', 28, 2, 0], df: ['ICMP', 18, 12, 0], missing: ['WIRE_DROP', 27, 3, 30],
  };
  assert.deepEqual(Object.keys(recordings), [...lessons.map(([id]) => id), 'arp', 'quiet']);
  for (const id of Object.keys(expected)) {
    const run = await replay(id);
    assert.equal(run.result.build, 'protocols-v1');
    assert.equal(run.result.captureBuiltins, true);
    assert.ok(run.events.some(e => e.data.protocol === 'line' && e.data.inputs));
    assert.equal(run.runId, recordings[id].runId);
    assert.equal(run.key, keyOf(lessonLayout(run.project)));
    assert.equal(packetView(run), null);
    lessonMoment(run, id);
    const event = run.current;
    const view = packetView(run);
    assert.ok(view.history.every(e => e.seq <= event.seq));
    if (id === 'mtu1500') {
      assert.equal(event.nodeId, 'R2');
      assert.equal(event.data.egress, 'ppp23');
      assert.equal(event.data.mtu, 1500);
    }
    if (id === 'missing') {
      assert.equal(view.packet.status, 'pending');
      assert.equal(view.packet.reason, null);
    }
    run.seekTime(run.result.endMs);
    const { delivered, lost, fragments, sent, pending } = run.state.counts;
    assert.deepEqual([event.kind, delivered, lost, fragments], expected[id]);
    assert.equal(sent, 30);
    assert.equal(pending, 0);
  }
});

test('箭头仅取已发送的 UDP 帧，回退时同步撤销分片、路由和链路变化', async () => {
  const r = await replay('campus');
  const marks = chapters(r);
  assert.deepEqual(marks.map(m => m.time), [5000, 6474, 11000]);
  const split = r.events[marks[1].seq - 1];
  const time = splitMoment(r, split);
  assert.equal(time, 6524);
  r.seekTime(time);
  const view = packetView(r);
  assert.equal(r.current.kind, 'TX');
  assert.equal(r.current.tMs, 6514);
  assert.equal(view.packet.ordinal, 13);
  assert.equal(view.lastHeader.ttl, 62);
  assert.deepEqual(view.hops.map(e => [e.nodeId, e.kind]), [['PC-A','SEND'], ['R1','FORWARD'], ['R2','SPLIT']]);
  assert.deepEqual([...view.legs.keys()], ['PC-A-S1', 'S1-R1', 'R1-R2', 'R2-R3']);
  assert.deepEqual([...r.state.flights.values()].map(e => [e.data.linkId, e.tMs]),
    [['R2-R3',6474], ['R2-R3',6494], ['R2-R3',6514]]);
  assert.equal(r.state.links['R1-R4'].up, false);
  r.seek(split.seq);
  assert.equal(packetView(r).legs.has('R2-R3'), false);
  assert.equal(r.state.flights.size, 0);
  r.seek(split.seq - 1);
  assert.equal(packetView(r).split, null);
  r.seekTime(3000);
  assert.equal(r.state.links['R1-R4'].up, true);
  assert.deepEqual([...packetView(r).legs.keys()], ['PC-A-S1', 'S1-R1', 'R1-R4', 'S2-R4']);
  assert.deepEqual(r.state.counts, { sent: 6, delivered: 5, lost: 0, pending: 1, fragments: 0 });
  assert.equal(r.state.nodes.R1.routes.find(row => row.prefix === '192.168.20.0/24').via, '10.0.14.2');
  r.seek(0);
  assert.equal(packetView(r), null);
  assert.equal(r.state.flights.size, 0);
});
