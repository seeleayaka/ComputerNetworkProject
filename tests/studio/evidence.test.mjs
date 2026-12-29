import test from 'node:test';
import assert from 'node:assert/strict';
import recordings from '../../studio/examples/recordings.json' with { type: 'json' };
import { unpack } from '../../studio/src/lessons.js';
import { Replay } from '../../studio/src/replay.js';
import { captureEvidence } from '../../studio/src/evidence.js';

test('X-15 旧 UDP 回放允许乱序输出，拒绝重复偏移、截短和错向', async () => {
  const { project, message } = await unpack(recordings.campus);
  const { headerIn, headersOut } = message.payload.events.find(e => e.kind === 'SPLIT').data;
  assert.equal(headerIn.protocol, 17);
  const replay = () => new Replay(project, message);
  headersOut.reverse();
  const order = headersOut.map(h => h.offset);
  assert.doesNotThrow(replay);
  assert.deepEqual(headersOut.map(h => h.offset), order);
  for (const change of [{ ...headersOut[0] }, { len: 21 }, { src: headerIn.dst }, { df: true }]) {
    const old = headersOut[1];
    headersOut[1] = { ...old, ...change };
    assert.throws(replay, /分片/);
    headersOut[1] = old;
  }
});

test('X-12 没有可编程以太网接收角色的预热调用可从 ARP 开始，启用后必须保留解码父事件', () => {
  const project = { settings: { warmupMs: 1650, coldArp: false } };
  const ip = '10.0.0.1';
  const result = { sourceDigests: {}, initial: { nodes: { H: { ports: { eth0: { ip } } } } },
    protocolRoles: {}, events: [{ seq: 1, kind: 'PROTOCOL', nodeId: 'H', portId: 'eth0', parentSeq: null,
      data: { protocol: 'arp', callback: 'on_reply', inputs: { local_ip: ip } } }] };
  assert.doesNotThrow(() => captureEvidence(project, result));
  result.protocolRoles.ethernet = { receive: 'eth-v1' };
  assert.throws(() => captureEvidence(project, result), /解码证据/);
});

test('X-13 一次通告可连续安装、忽略和刷新，逐项核对前后路由、因果和对应前缀补丁', () => {
  const call = { traceId: 'control-1', nodeId: 'R1', portId: 'ppp12', tMs: 53 };
  const via = '10.0.12.2', portId = call.portId;
  const first = { prefix: '192.168.10.0/24', direct: false, via, portId, metric: 4 };
  const last = { ...first, prefix: '192.168.20.0/24', metric: 3 };
  const current = { prefix: last.prefix, via, port: portId, direct: false, metric: last.metric };
  const entries = [
    { prefix: first.prefix, action: 'install', decisionMetric: 4, inputs: { current: null } },
    { action: 'ignore', inputs: {} },
    { prefix: last.prefix, action: 'refresh', decisionMetric: null, inputs: { current } },
  ];
  const route = (seq, before, after) => ({ ...call, kind: 'ROUTE', seq, parentSeq: seq - 1,
    data: { before, after, prefix: after.prefix, causeSeq: seq - 1,
      patch: [{ path: '/nodes/R1/routes', value: [first, last] }] } });
  const events = [{ ...call, kind: 'RIP_RX', seq: 1, data: { neighborIp: via, entries } },
    route(2, null, first), route(3, last, last)];
  const check = log => captureEvidence({}, { events: log, sourceDigests: {} });
  assert.doesNotThrow(() => check(events));
  for (const mutate of [
    e => { e.data.causeSeq = 1; },
    e => { e.parentSeq = 1; },
    e => { e.data.after = { ...last, portId: 'ppp14' }; },
    e => { e.data.before = null; },
    e => { e.data.patch[0].value.push(last); },
    e => { e.data.patch[0].value.pop(); },
  ]) {
    const copy = structuredClone(events);
    mutate(copy[2]);
    assert.throws(() => check(copy), /RIP/);
  }
});
