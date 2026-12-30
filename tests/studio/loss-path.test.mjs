import assert from 'node:assert/strict';
import test from 'node:test';
import synthetic from '../../contracts/v1/examples/run.completed.json' with { type: 'json' };
import recordings from '../../studio/examples/recordings.json' with { type: 'json' };
import { unpack } from '../../studio/src/lessons.js';
import { presets } from '../../studio/src/project.js';
import { Replay } from '../../studio/src/replay.js';

// Keep the two real TX/RX pairs of the second original, but lose it locally.
function localLoss(reason = 'ttl_expired') {
  const message = structuredClone(synthetic);
  const { events, metrics } = message.payload;
  const drop = events.at(-1), rx = events[drop.parentSeq - 1];
  Object.assign(drop, { kind: 'DROP', data: { reason } });
  const lost = { ...drop, kind: 'LOST', seq: drop.seq + 1, parentSeq: drop.seq, data: { reason } };
  events.push(lost);
  metrics.delivered--;
  metrics.lost++;
  const packet = metrics.packets.at(-1);
  Object.assign(packet, { status: 'lost', reason });
  return { events, rx, drop, lost, packet, replay: () => new Replay(presets.lan3, message) };
}

test('X-07 已收帧并在本机丢弃的未分片原报不能仅保留起点或漏掉终点', () => {
  const { packet, replay } = localLoss();
  const path = packet.path;
  assert.deepEqual(replay().result.metrics.packets[1].path, ['A', 'S1', 'B']);
  for (const length of [1, path.length - 1]) {
    packet.path = path.slice(0, length);
    assert.throws(replay, { path: '/payload/metrics/packets/1/path' });
  }
  packet.path = ['A', 'B'];
  assert.throws(replay, { path: '/payload/metrics/packets/1/path/1' });
});

test('X-07 不从缺失、跨设备、跨原报或不同原因的父事件推断终点', () => {
  for (const change of [
    ({ lost }) => { lost.parentSeq = null; },
    ({ drop }) => { drop.parentSeq = null; },
    ({ drop }) => { drop.data.reason = 'no_route'; },
    ({ drop }) => { drop.traceId = 'udp-1'; },
    ({ drop, rx, events }) => { drop.parentSeq = events[rx.parentSeq - 1].parentSeq; },
  ]) {
    const sample = localLoss();
    sample.packet.path.pop();
    change(sample);
    assert.doesNotThrow(sample.replay);
  }
});

test('X-07 链路中途丢帧、泛洪过滤和重复副本不要求追加接收端', () => {
  for (const reason of ['mac_filter', 'duplicate', 'link_changed_in_flight']) {
    const { packet, rx, drop, lost, events, replay } = localLoss(reason);
    packet.path.pop();
    if (reason === 'link_changed_in_flight') {
      rx.kind = 'WIRE_DROP';
      rx.data.reason = reason;
      events.splice(drop.seq - 1, 1);
      lost.seq--;
      lost.parentSeq = rx.seq;
    }
    assert.doesNotThrow(replay);
  }
});

test('X-07 同一原报的 ARP 和 ICMP 控制帧不能证明数据到达', () => {
  for (const kind of ['ARP', 'ICMP']) {
    const { packet, events, replay } = localLoss();
    const lookup = events.find(e => e.traceId === packet.traceId && e.kind === 'ARP');
    if (kind === 'ARP') lookup.data.outcome = 'sent';
    else Object.assign(lookup, { kind, data: { type: 11, code: 0, mtu: null, phase: 'generated' } });
    packet.path = ['A'];
    assert.doesNotThrow(replay);
  }
});

test('X-07 校园网 DF 超 MTU 拦截截短路径，缺片超时保留首片语义', async () => {
  for (const [id, reason] of [['df', 'df_mtu'], ['missing', 'reassembly_timeout']]) {
    const { project, message } = await unpack(recordings[id]);
    const { packets } = message.payload.metrics;
    const index = packets.findIndex(p => p.reason === reason);
    assert.ok(index >= 0);
    const packet = packets[index];
    const replay = () => new Replay(project, message);
    assert.doesNotThrow(replay);
    packet.path.pop();
    if (id === 'df') assert.throws(replay, { path: `/payload/metrics/packets/${index}/path` });
    else assert.doesNotThrow(replay);
  }
});
