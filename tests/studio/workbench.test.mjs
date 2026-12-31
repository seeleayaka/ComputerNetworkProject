import { layoutKey, decodeLayout, encodeLayout, routePrefixes } from '../../studio/src/device-layout.js';
import { fieldLabel, inputSummary } from '../../studio/src/comparison-labels.js';
import { networkInputIssue } from '../../studio/src/network-inputs.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { addNodes, Draft, keyOf, sourceKey, problems, unboundServices, bindSelectedDefaults } from '../../studio/src/project.js';
import { actionBase, actionForm, packetChanges, appendAction, appendLinkChange, chooseTarget, targets, sendTypes, payloadOf }
  from '../../studio/src/quick-model.js';
import { firstDifference, firstEventDifference, singleVariable } from '../../studio/src/report.js';
import { wiring, extractPlan } from '../../studio/src/snapshot.js';
import { saveScene, setGoal } from '../../studio/src/lab-model.js';
import { pageDocument } from '../../studio/src/page-document.js';
import { stepsOf, reschedule } from '../../studio/src/plan-model.js';

function lan() {
  const p = new Draft().data;
  addNodes(p, { host: 3, switch: 1 });
  for (let i = 1; i <= 3; i++) p.links.push({ id: 'L' + i, a: { nodeId: 'H' + i, portId: 'eth0' },
    b: { nodeId: 'S1', portId: 'p' + i }, up: true, delayMs: 1, rateKbps: 10000 });
  return p;
}

function action(p, kind = 'ethernet', index = 0) {
  const form = actionForm(p, p.nodes[index], null, kind);
  chooseTarget(form, targets(p, form.from, kind)[0]);
  return form;
}

test('immediate frames are independent of draft, address configuration and saved plans', () => {
  const draft = lan(), before = structuredClone(draft);
  let p = draft;
  for (const from of [0, 1, 0]) p = appendAction(p, action(p, 'ethernet', from)).project;
  assert.deepEqual(draft, before);
  assert.deepEqual(p.lab.inputs.map(t => t.startMs), [100, 200, 300]);
  assert.deepEqual(p.lab.enabled, ['line', 'ethernet', 'bridge']);
  assert.equal(p.flows.length, 0);
  assert.equal(sourceKey(p), sourceKey(draft));
  assert.deepEqual(p.nodes, draft.nodes);
  const job = { baseKey: keyOf(draft), run: { project: p } };
  draft.nodes[0].x += 10;
  assert.deepEqual(actionBase(draft, job).lab, p.lab);
  assert.equal(actionBase(draft, job).nodes[0].x, draft.nodes[0].x);
  draft.links[0].up = false;
  assert.equal(actionBase(draft, job), draft);
  assert.deepEqual(sendTypes(p, p.nodes[0]), ['ethernet']);
  assert.throws(() => appendAction(p, action(p, 'udp')), /不支持/);
});

test('target fields, payloads and real IP prerequisites are checked before a run', () => {
  const p = lan();
  const frame = action(p);
  assert.throws(() => appendAction(p, { ...frame, dst: '' }), /目的 MAC/);
  assert.throws(() => appendAction(p, { ...frame, etherType: 'GG' }), /EtherType/);
  assert.throws(() => payloadOf({ encoding: 'hex', content: 'AA 0' }), /十六进制/);
  assert.equal(payloadOf({ encoding: 'hex', content: 'AA 00' }), 'aa00');
  assert.throws(() => appendAction(p, action(p, 'udp')), /H1 · eth0/);
  for (const [i, n] of p.nodes.slice(0, 3).entries()) Object.assign(n.ports[0], { ip: '192.168.1.' + (i + 1), bits: 24 });
  const send = { ...action(p, 'udp'), content: '网络', ttl: 3, df: true };
  const { project: q } = appendAction(p, send);
  assert.equal(q.flows[0].ipBytes, 34);
  assert.equal(q.flows[0].traffic.payload, 'e7bd91e7bb9c');
  assert.equal(q.flows[0].ttl, 3);
  assert.equal(q.flows[0].df, true);
  assert.deepEqual(q.nodes, p.nodes);
  assert.ok(!q.lab.enabled.includes('rip'));
  assert.equal(appendAction(p, action(p, 'arp')).project.lab.inputs[0].body.targetIp, '192.168.1.2');
  assert.equal(appendAction(p, action(p, 'bits')).project.lab.inputs[0].body.payload, 'a5');
});

test('steps and ruler share inputs, conditional actions never acquire invented timestamps', () => {
  const p = lan(), { project: q } = appendAction(p, action(p));
  q.actions = [{ linkId: 'L1', up: false, tMs: 2, when: { event: 'RX', nth: 1 } },
    { linkId: 'L2', up: false, tMs: 50 }];
  const steps = stepsOf(q);
  assert.deepEqual(steps.map(s => s.time), [50, 100, null]);
  assert.ok(steps[0].detail.includes('H2 · eth0'));
  reschedule(q, steps[0], 60);
  reschedule(q, steps[1], 90);
  reschedule(q, steps[2], 100);
  assert.deepEqual(q.actions.map(a => a.tMs), [2, 60]);
  assert.equal(q.lab.inputs[0].startMs, 90);
});

test('wiring never retains programs, network settings, annotations or scenes', () => {
  const p = lan();
  const { project: q } = appendAction(p, action(p));
  q.nodes[0].ports[0].ip = '192.168.0.1';
  q.nodes[0].ports[0].mtu = 620;
  saveScene(q, '实验');
  const before = structuredClone(q);
  const out = wiring(q);
  assert.deepEqual(q, before);
  assert.equal(out.nodes[0].ports[0].ip, null);
  assert.equal(out.nodes[0].ports[0].mtu, 620);
  assert.deepEqual(out.links, q.links);
  assert.deepEqual(out.programs, []);
  assert.deepEqual(out.nodes[3].bindings, {});
  for (const k of ['protocols','lab','scenes','extensions','objective']) assert.ok(!(k in out));
  out.links[0].up = false;
  assert.ok(q.links[0].up);
});

test('空拓扑按已选服务明确绑定，保留已有程序、地址、连线和输入', () => {
  const p = wiring(lan());
  const before = structuredClone(p);
  const pending = problems(p);
  assert.equal(pending.length, 1);
  assert.ok(pending[0].awaitingGoal);
  assert.deepEqual([...unboundServices(p, ['line'])], []);
  assert.deepEqual([...unboundServices(p, ['bridge'])], [['bridge', ['S1']]]);
  assert.deepEqual(p, before);
  setGoal(p, 'bridge', ['bridge'], 3000);
  bindSelectedDefaults(p, new Set());
  assert.equal(p.programs.length, 0);
  assert.equal(problems(p)[0].awaitingGoal, false);
  bindSelectedDefaults(p, new Set(['bridge']));
  assert.deepEqual(problems(p), []);
  assert.equal(p.programs.length, 1);
  assert.deepEqual(wiring(p), before);
  assert.deepEqual(p.lab.inputs, []);
  assert.deepEqual(p.flows, []);
  p.programs[0].source += '\n# 保留自写逻辑';
  const custom = structuredClone(p);
  bindSelectedDefaults(p, new Set(['bridge']));
  assert.deepEqual(p, custom);
  p.nodes[3].bindings.bridge = 'unknown';
  assert.deepEqual([...unboundServices(p, ['bridge'])], []);
  assert.ok(problems(p).some(e => !e.awaitingGoal && e.path.endsWith('/bindings')));
});

test('staged plan import checks actual wiring and exact implementation without altering target', () => {
  const target = lan(), before = structuredClone(target);
  const { project: source } = appendAction(target, action(target));
  saveScene(source, '备选');
  const plan = extractPlan(target, source, 0, '引入');
  assert.deepEqual(target, before);
  assert.deepEqual(plan.lab, source.lab);
  assert.equal(plan.name, '引入');
  assert.throws(() => extractPlan(source, source, 0, '备选'), /重名/);
  const source2 = structuredClone(source);
  source2.links[0].b.portId = 'p4';
  assert.throws(() => extractPlan(target, source2, -1, '接线变化'), /L1/);
  source.programs[0].source += '\n# other version';
  assert.throws(() => extractPlan(target, source, 0, '其他实现'), /同名/);
  assert.deepEqual(target, before);
});

test('PDF object references use binary byte offsets across multiple pages', async () => {
  const pdf = pageDocument([new Uint8Array([255, 216, 0, 0, 255, 217]), new Uint8Array([255, 216, 255, 217])], 1, 1);
  const str = Buffer.from(await pdf.arrayBuffer()).toString('latin1');
  const pointer = Number(str.match(/startxref\n(\d+)/)[1]);
  assert.equal(str.slice(pointer, pointer + 4), 'xref');
  const offsets = [...str.slice(pointer).matchAll(/(\d{10}) 00000 n /g)];
  assert.equal(offsets.length, 8);
  offsets.forEach(([, offset], i) => assert.ok(str.slice(Number(offset)).startsWith((i + 1) + ' 0 obj')));
});

test('a disconnect and recovery need no traffic and retain a complete independent schedule', () => {
  const p = lan();
  const down = appendLinkChange(p, 'L2', false, 100);
  const both = appendLinkChange(down.project, 'L2', true, 220).project;
  assert.deepEqual(p.actions, []);
  assert.equal(both.lab.goal, 'line');
  assert.deepEqual(both.lab.inputs, []);
  assert.deepEqual(both.flows, []);
  assert.deepEqual(both.actions, [{ linkId: 'L2', tMs: 100, up: false }, { linkId: 'L2', tMs: 220, up: true }]);
  assert.equal(both.links[1].up, true);
  assert.throws(() => appendLinkChange(p, 'L4', false, 10), /重新选择/);
  assert.throws(() => appendLinkChange(p, 'L1', false, 90001), /90000/);
  assert.throws(() => appendLinkChange({ ...p, actions: both.actions }, 'L1', false, 100), /确认原有任务/);
});

test('a routed quick send never supplies a gateway for the student', () => {
  const p = lan();
  Object.assign(p.nodes[0].ports[0], { ip: '10.0.0.1', bits: 24 });
  Object.assign(p.nodes[1].ports[0], { ip: '10.0.1.1', bits: 24 });
  assert.throws(() => appendAction(p, action(p, 'udp')), /H1 · eth0.*网关/);
  assert.equal(p.nodes[0].ports[0].gateway, null);
  p.nodes[0].ports[0].bits = 16;
  assert.equal(appendAction(p, action(p, 'udp')).project.nodes[0].ports[0].gateway, null);
  assert.equal(appendAction(p, action(p, 'ethernet')).project.lab.goal, 'ethernet');
});

test('one changed field requires matching sources, build, input order and verified initial conditions', () => {
  const project = lan();
  const left = { project, result: { build: 'protocols-v1', sourceDigests: { bridge: 'a' },
    initial: { nodes: { H1: { ports: { eth0: { mtu: 1500 } } } } } },
    events: [{ seq: 1, tMs: 5 }, { seq: 2, tMs: 5 }] };
  const right = structuredClone(left);
  right.project.nodes[0].ports[0].mtu = right.result.initial.nodes.H1.ports.eth0.mtu = 620;
  right.events.pop();
  assert.equal(firstEventDifference(left, right), 2);
  assert.equal(firstDifference(left, right), '初始状态不同');
  assert.equal(singleVariable(left, right), true);
  for (const invalidate of [
    r => { r.result.initial.nodes.H1.ports.eth0.up = false; },
    r => { r.result.build = 'other'; },
    r => { delete r.result.sourceDigests; },
    r => { r.result.sourceDigests.bridge = 'b'; },
    r => { r.project.links.reverse(); },
    r => { r.project.links[0].delayMs++; },
    r => { r.unverified = true; },
  ]) {
    const changed = structuredClone(right);
    invalidate(changed);
    assert.equal(singleVariable(left, changed), false);
  }
  assert.equal(left.result.initial.nodes.H1.ports.eth0.mtu, 1500);
  assert.equal(firstEventDifference(left, structuredClone(left)), null);
});

test('planned IP sends use explicit addresses, while frames and transparent services need none', () => {
  const p = lan();
  assert.equal(networkInputIssue(appendAction(p, action(p)).project), null);
  const udp = action(p, 'udp');
  for (const [i, n] of p.nodes.slice(0, 2).entries()) Object.assign(n.ports[0], { ip: '192.168.3.' + (i + 1), bits: 24 });
  const { project: q } = appendAction(p, udp);
  assert.equal(networkInputIssue(q), null);
  q.nodes[1].ports[0].ip = '192.168.4.1';
  assert.equal(networkInputIssue(q).path, '/nodes/0/ports/0/gateway');
  q.nodes[0].ports[0].gateway = '192.168.3.250';
  assert.equal(networkInputIssue(q), null, 'allow an intentionally incorrect gateway');
  q.nodes[1].ports[0].bits = null;
  assert.equal(networkInputIssue(q).path, '/nodes/1/ports/0/bits');
  q.lab.enabled = ['udp'];
  assert.equal(networkInputIssue(q), null);
  q.lab = undefined;
  assert.equal(networkInputIssue(q), null, 'legacy projects retain the original run path');
});

test('comparison labels identify the actual task and port without hiding the raw path', () => {
  const p = lan();
  const q = appendAction(p, action(p)).project;
  assert.equal(fieldLabel('/nodes/R1/ports/eth1/mtu'), 'R1 · eth1 · 出口 MTU (B)');
  assert.equal(fieldLabel('/lab/inputs/I1'), '实验输入 · I1');
  assert.equal(fieldLabel('/programs/bridge-v1/source'), '程序源码 · bridge-v1');
  assert.match(inputSummary(q, '/lab/inputs/I1'), /H1 · eth0 → H2 · eth0 · 100 ms/);
  assert.equal(inputSummary(q, '/lab/inputs/I2'), '');
});

test('instrument layouts store only the ordered selections and are scoped to wiring and practice', () => {
  const p = lan(), q = structuredClone(p);
  q.nodes.reverse();
  q.links.reverse();
  for (const link of q.links) [link.a, link.b] = [link.b, link.a];
  q.nodes[0].ports[0].ip = '192.168.10.1';
  const key = layoutKey(p, false);
  assert.equal(layoutKey(q, false), key);
  assert.notEqual(layoutKey(p, true), key);
  q.links.pop();
  assert.notEqual(layoutKey(q, false), key);
  const meter = { devices: ['S1', 'H1'], tables: new Map([['S1', 'fdb']]), prefix: 'hidden', seq: 42 };
  const text = encodeLayout(meter);
  assert.deepEqual(JSON.parse(text), [['S1', 'fdb'], ['H1', '']]);
  const stored = decodeLayout(text, p.nodes);
  assert.deepEqual(stored.devices, meter.devices);
  assert.equal(stored.tables.get('S1'), 'fdb');
  for (const data of [null, 'bad', '[]', '[["R9",""]]', '[["H1",""],["H1",""]]', '[["S1","unknown"]]'])
    assert.equal(decodeLayout(data, p.nodes), null);
});

test('route prefix choices only reflect the visible routers at this cursor', () => {
  const nodes = { R1: { routes: [{ prefix: '10.0.0.0/8' }] }, R2: { routes: [{ prefix: '192.168.2.0/24' }] } };
  assert.deepEqual(routePrefixes(nodes, ['R1']), ['10.0.0.0/8']);
  nodes.R1.routes.length = 0;
  assert.deepEqual(routePrefixes(nodes, ['R1']), []);
});

test('header edits count only fields the selected input actually uses', () => {
  const f = action(lan(), 'udp');
  assert.deepEqual(packetChanges(f, true), []);
  Object.assign(f, { ttl: 19, df: true, encoding: 'hex', etherType: '0806' });
  assert.deepEqual(packetChanges(f, true), ['encoding', 'ttl', 'df']);
  assert.deepEqual(packetChanges(f, false), ['encoding']);
  assert.deepEqual(packetChanges({ ...f, kind: 'ethernet' }, false), ['encoding', 'etherType']);
  assert.deepEqual(packetChanges({ ...f, kind: 'bits' }, false), []);
});
