import test from 'node:test';
import assert from 'node:assert/strict';
import { Draft, setFlow } from '../../studio/src/project.js';
import { contrasts } from '../../studio/src/contrast.js';
import { echoStatus, dnsStatus, checkEcho, direction } from '../../studio/src/traffic.js';
import materials from '../../studio/build/materials.json' with { type: 'json' };

test('DNS 按游标区分客户端忽略、服务端忽略和应答未返回，不生成 RTT', () => {
  const sent = {seq:1,nodeId:'PC',kind:'SEND',data:{traffic:{kind:'dns'}}};
  const reply = {seq:2,kind:'DNS',data:{phase:'reply'}};
  const ignore = {seq:3,nodeId:'PC',kind:'PROTOCOL',data:{protocol:'dns',callback:'on_response',action:'ignore'}};
  const history = [sent,reply,ignore];
  assert.equal(dnsStatus(history.slice(0,2)).label,'发出应答');
  assert.equal(dnsStatus(history.slice(0,2),true).label,'未收到应答');
  assert.equal(dnsStatus(history).phase,'client_ignored');
  assert.equal(dnsStatus(history,true).text,'客户端忽略应答 · RTT —');
  assert.equal(dnsStatus([sent,{kind:'DNS',data:{phase:'ignored'}}],true).label,'服务端忽略');
});

test('每流可选业务，旧 UDP 无新增字段，载荷与总长、端口范围分别校验', () => {
  const draft = new Draft(materials.services);
  const update = value => draft.edit(p => setFlow(p, 0, 'traffic', value));
  const udp = draft.data.flows[0].traffic;
  update(undefined);
  assert.ok(!Object.hasOwn(draft.data.flows[0], 'traffic'));
  update({ kind: 'udp', srcPort: 1, dstPort: 65535 });
  for (const edit of [{ srcPort: 0 }, { dstPort: 65536 }, { payload: '00f' }, { payload: 'xyz' }, { payload: '00' }]) {
    assert.throws(() => update({ ...udp, ...edit }), e => e.path.startsWith('/flows/0/traffic'));
  }
  update(udp);
  assert.deepEqual(draft.data, materials.services);
  const choices = contrasts(draft.data).groups.find(g => g.key === 'echo-reply').options;
  assert.equal(choices.length, 2);
  draft.edit(q => choices[1].set(q));
  const after = structuredClone(materials.services);
  after.flows[2].traffic.reply = true;
  assert.deepEqual(draft.data, after);
  draft.undo();
  assert.deepEqual(draft.data, materials.services);
});

test('RTT 从可见回执计算，静默、回程失效与去程丢失分开', () => {
  const flow = materials.services.flows[1];
  const send = { seq: 1, tMs: 9, nodeId: flow.source, kind: 'SEND', data: { ...flow, packetId: 1, src: 'a', dst: 'b' } };
  const echo = (seq, phase, tMs, nodeId = flow.target) => ({ seq, parentSeq: seq - 1, tMs, nodeId, kind: 'ECHO',
    data: { phase, sequence: 1, identifier: 1, payloadBytes: 4 } });
  const terminal = { seq: 4, parentSeq: 3, tMs: 14, kind: 'DELIVER', nodeId: flow.target, data: {} };
  const first = [send, echo(2, 'request', 9, flow.source), echo(3, 'received', 14), terminal];
  const history = [...first, echo(5, 'reply', 14), echo(6, 'returned', 21, flow.source)];
  for (let i = 1; i < history.length; i++) assert.equal(echoStatus(history.slice(0, i)).rttMs, null);
  assert.equal(echoStatus(history).rttMs, 12);
  assert.equal(echoStatus(history.slice(0, -1), true).label, '未收到回执');
  assert.equal(echoStatus([...first, echo(5, 'ignored', 14)]).rttMs, null);
  assert.equal(echoStatus([send, { kind: 'LOST' }]).phase, 'lost');
  const header = { protocol: 1, ident: 1, src: 'b', dst: 'a' };
  assert.equal(direction(header, send.data), 'reply');
  assert.equal(direction({ ...header, protocol: 17 }, send.data), null);
  assert.throws(() => checkEcho([send, echo(2, 'received', 9)], send, flow.target, terminal));
});
