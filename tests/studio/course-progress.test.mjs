import test from 'node:test';
import assert from 'node:assert/strict';
import { Draft, addNodes, connect, portAt, renameNode } from '../../studio/src/project.js';
import { setGoal, choices } from '../../studio/src/lab-model.js';
import { courses, courseById } from '../../studio/src/course-catalog.js';
import { courseProgress } from '../../studio/src/course-progress.js';
import { courseEvidence } from '../../studio/src/course-evidence.js';

const endpoint = (nodeId, portId) => ({ nodeId, portId });

test('每课都从零设备开始，进度检查只读，未学完原理不计后续步骤', () => {
  const draft = new Draft().data;
  const before = structuredClone(draft);
  assert.equal(courseById.size, courses.length);
  for (const course of courses) {
    assert.equal(courseProgress(course, draft, null, false).active.id, 'study');
    const state = courseProgress(course, draft, null);
    assert.equal(state.active.id, 'place');
    assert.equal(state.count, 1);
    assert.equal(state.list.filter(s => s.done).length, 1);
    assert.equal(state.result, undefined);
  }
  assert.deepEqual(draft, before);
});

test('反向接线和重命名不影响角色。改错网关、出口或 DF 会回到对应步骤', () => {
  const p = new Draft().data;
  const state = () => courseProgress(courseById.get('fragments'), p, null);
  addNodes(p, { host: 2, router: 1 });
  const a = endpoint('H1', 'eth0'), b = endpoint('H2', 'eth0');
  const left = endpoint('R1', 'lan2'), right = endpoint('R1', 'lan1');
  connect(p, left, a);
  assert.deepEqual(state().active.count, [1, 2]);
  connect(p, b, right);
  assert.equal(state().active.id, 'goal');
  setGoal(p, 'ipv4', choices(p, 'ipv4'), 5000);
  assert.equal(state().active.id, 'address');
  Object.assign(portAt(p, a), { ip: '192.168.10.10', bits: 24, gateway: '192.168.10.1' });
  Object.assign(portAt(p, b), { ip: '192.168.20.10', bits: 24, gateway: '192.168.20.1' });
  Object.assign(portAt(p, left), { ip: '192.168.10.1', bits: 24, mtu: 620 });
  Object.assign(portAt(p, right), { ip: '192.168.20.1', bits: 24 });
  assert.equal(state().active.port, 'lan1');
  portAt(p, right).mtu = 620;
  renameNode(p, 'R1', 'Gate');
  assert.equal(state().active.id, 'input');
  p.flows.push({ id: 'F1', source: 'H1', target: 'H2', ipBytes: 1500, count: 1, ttl: 64, df: true, traffic: { kind: 'ipv4' } });
  assert.match(state().active.hint, /DF/);
  p.flows[0].df = false;
  assert.equal(state().active.id, 'test');
  portAt(p, b).gateway = '192.168.20.2';
  assert.match(state().active.hint, /H2.*默认网关.*192\.168\.20\.1/);
  p.links[1].up = false;
  assert.equal(state().active.id, 'wire');
  assert.match(state().active.hint, /Gate.*H2/);
  assert.equal(state().list.find(s => s.id === 'input').done, false);
});

test('交换机证据要求同一轮去回帧匹配，回退时隐藏未来的结果', () => {
  const p = new Draft().data;
  addNodes(p, { host: 3, switch: 1 });
  const c = courseById.get('lan');
  const frame = (src, dst, ingress, outputs) => [
    { kind: 'LAB_INPUT', nodeId: src, data: { body: { kind: 'ethernet' } } },
    { kind: 'SWITCH', nodeId: 'S1', data: { srcMac: src, dstMac: dst, learn: true, ingress, outputs } },
    { kind: 'LAB_OUTPUT', nodeId: dst, data: {} },
  ].map(e => ({ ...e, traceId: src }));
  const events = [...frame('H1', 'H2', 'p2', ['p1', 'p3']), ...frame('H2', 'H1', 'p1', ['p2'])]
    .map((e, i) => ({ ...e, seq: i + 1 }));
  const run = { project: p, events, state: { seq: 6 } };
  assert.equal(courseEvidence(c, run).result.seq, 6);
  run.state.seq = 3;
  assert.ok(courseEvidence(c, run).first);
  assert.ok(!courseEvidence(c, run).result);
  run.state.seq = 6;
  const broken = structuredClone(run);
  broken.events[4].data.outputs = ['p3'];
  assert.ok(!courseEvidence(c, broken).result);
  const broadcast = structuredClone(run);
  broadcast.events[1].data.dstMac = 'ff:ff:ff:ff:ff:ff';
  assert.ok(!courseEvidence(c, broadcast).first);
  assert.ok(!courseEvidence(c, broadcast).result);
});

test('路由切换必须来自目标链路，按本轮真实端口和地址匹配下一跳', () => {
  const p = new Draft().data;
  addNodes(p, { host: 2, router: 4 });
  const main = endpoint('R4', 'ppp2'), backup = endpoint('R2', 'ppp1');
  const id = connect(p, main, endpoint('R1', 'ppp2'));
  const wrong = connect(p, endpoint('R1', 'ppp1'), backup);
  portAt(p, main).ip = '10.0.14.2';
  portAt(p, backup).ip = '10.0.12.2';
  const route = (via, portId) => ({ kind: 'ROUTE', nodeId: 'R1',
    data: { prefix: '192.168.20.0/24', after: { via, metric: 2, portId } } });
  const events = [route('10.0.14.2', 'ppp2'), { kind: 'LINK', tMs: 5000, data: { linkId: id, up: false } },
    route('10.0.12.2', 'ppp1'), { kind: 'LINK', tMs: 11000, data: { linkId: id, up: true } }, route('10.0.14.2', 'ppp2')];
  const result = () => courseEvidence(courseById.get('failover'), { project: p, state: { seq: events.length },
    events: events.map((e, i) => ({ ...e, seq: i + 1 })) }).result;
  assert.match(result().text, /R4 → R2 → R4/);
  events[1].data.linkId = wrong;
  assert.ok(!result());
  events[1].data.linkId = id;
  events[2].data.after.portId = 'ppp2';
  assert.ok(!result());
});
