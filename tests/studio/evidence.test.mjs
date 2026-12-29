import test from 'node:test';
import assert from 'node:assert/strict';
import recordings from '../../studio/examples/recordings.json' with { type: 'json' };
import { unpack } from '../../studio/src/lessons.js';
import { Replay } from '../../studio/src/replay.js';
import { captureEvidence, serviceEvidence } from '../../studio/src/evidence.js';

test('UDP 主动拒发、拒收与本机丢弃相连，停用的父事件不能被改写', () => {
  const here = {nodeId:'B',portId:'eth0',traceId:'packet-1',tMs:25};
  for (const role of ['send','receive']) {
    const origin = {...here,seq:1,kind:role === 'send' ? 'SUBNET' : 'RX'};
    const call = {...here,seq:2,parentSeq:1,kind:'PROTOCOL',data:{protocol:'udp',role,action:'drop'}};
    const drop = {...here,seq:3,parentSeq:2,kind:'DROP',data:{reason:'udp_' + role + '_drop'}};
    const check = () => serviceEvidence(call,[origin,call,drop],origin,false);
    check();
    for (const change of [{nodeId:'C'},{portId:'eth1'},{traceId:'packet-2'},{tMs:26}]) {
      Object.assign(call,change);
      assert.throws(check);
      Object.assign(call,here);
      Object.assign(drop,change);
      assert.throws(check);
      Object.assign(drop,here);
    }
    drop.kind = role === 'send' ? 'TX' : 'DELIVER';
    assert.throws(check);
    drop.kind = 'DROP';
    drop.data.reason = 'disabled_udp_' + role;
    call.kind = 'PROTOCOL_OFF';
    delete call.data.action;
    check();
    drop.parentSeq = 1;
    assert.throws(check);
    assert.throws(() => serviceEvidence(drop,[origin,call,drop]),/停用原因/);
  }
});

test('RIP 定时通告允许空触发端口，预热接收与独立启动允许无父事件', () => {
  const here = {nodeId:'R1',traceId:'control-7',tMs:0};
  const timer = {...here,seq:1,kind:'RIP_TX',portId:null};
  const call = {...here,seq:2,parentSeq:1,kind:'PROTOCOL',portId:'wan',data:{protocol:'udp',role:'send',action:'drop'}};
  const drop = {...here,seq:3,parentSeq:2,kind:'DROP',portId:null,data:{reason:'udp_send_drop'}};
  serviceEvidence(call,[timer,call,drop]);
  call.parentSeq = null;
  serviceEvidence(call,[call]);
  call.data = {protocol:'udp',role:'receive',action:'accept'};
  serviceEvidence(call,[call]);
  assert.throws(() => serviceEvidence(call,[call],timer),/来源/);
});

test('无预热时发送口的首帧不可凭空增加排队时间', async () => {
  const { project, message } = await unpack(recordings.campus);
  const tx = message.payload.events.find(e => e.kind === 'TX' && e.parentSeq);
  assert.ok(tx);
  for (const duration of [tx.tMs + 1,tx.tMs + 5000]) {
    tx.data.queuedMs = duration;
    assert.throws(() => new Replay(project,message),/排队/);
  }
});

test('ROUTE 按初态逐前缀核对整表，顺序可变，其他前缀不能被覆盖、删除或复制', async () => {
  const { project, message } = await unpack(recordings.campus);
  const events = message.payload.events;
  const i = events.findIndex((e, i) => e.kind === 'ROUTE' && events[i - 1].kind === 'ROUTE' &&
    events[i - 1].nodeId === e.nodeId && events[i - 1].data.prefix !== e.data.prefix);
  assert.ok(i > 0);
  const { nodeId, data } = events[i], prior = events[i - 1].data.after;
  const rows = data.patch.find(p => p.path === `/nodes/${nodeId}/routes`).value;
  rows.reverse();
  const good = new Replay(project, message);
  assert.deepEqual(good.seek(i + 1).nodes[nodeId].routes, rows);
  const index = rows.findIndex(row => row.prefix === prior.prefix);
  assert.ok(index >= 0);
  for (const change of [
    r => { r[index].metric = 11; },
    r => { r.splice(index, 1); },
    r => { r[index] = r.find(v => v.prefix === data.prefix); },
  ]) {
    const copy = structuredClone(message);
    change(copy.payload.events[i].data.patch.find(p => p.path.endsWith('/routes')).value);
    assert.throws(() => new Replay(project, copy), /路由表补丁/);
  }
  const original = data.before;
  data.before = null;
  assert.throws(() => new Replay(project, message), /更新前的路由/);
  data.before = original;
  data.patch = [];
  assert.throws(() => new Replay(project, message), /整表补丁/);
});

test('ROUTE 无变化可省略补丁，仍须引用同一原因', async () => {
  const { project, message } = await unpack(recordings.campus);
  const events = message.payload.events, end = events.at(-1);
  const sample = events.findLast(e => e.kind === 'ROUTE' && e.data.after);
  const route = sample.data.after;
  events.push({ ...sample, seq: end.seq + 1, tMs: end.tMs, parentSeq: end.seq,
    data: { ...sample.data, patch: [], before: route, causeSeq: end.seq } });
  assert.doesNotThrow(() => new Replay(project, message));
  events.at(-1).data.causeSeq = null;
  assert.throws(() => new Replay(project, message), /原因与父事件/);
});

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

test('X-13 一次通告可连续安装、忽略和刷新，逐项核对前后路由和因果', () => {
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
  const ignored = structuredClone(events);
  ignored[0].data.entries.at(-1).action = 'ignore';
  assert.throws(() => check(ignored), /忽略条目/);
  ignored[2].portId = 'ppp14';
  assert.throws(() => check(ignored), /忽略条目/);
  ignored[2].parentSeq = null;
  assert.doesNotThrow(() => check(ignored));
  for (const mutate of [
    e => { e.data.causeSeq = 1; },
    e => { e.parentSeq = 1; },
    e => { e.data.after = { ...last, portId: 'ppp14' }; },
    e => { e.data.before = null; },
  ]) {
    const copy = structuredClone(events);
    mutate(copy[2]);
    assert.throws(() => check(copy), /RIP/);
  }
});
