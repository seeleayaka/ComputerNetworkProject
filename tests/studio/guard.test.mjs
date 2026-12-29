import assert from 'node:assert/strict';
import test from 'node:test';
import { addNodes, addPort, byId, connect, Draft, nextFlowId, presets, problems, remove, renameNode,
  setFlow } from '../../studio/src/project.js';
import { samples } from '../../studio/src/library.js';
import { Replay, verifyAssembly } from '../../studio/src/replay.js';
import { equalJSON, firstDifference, differences } from '../../studio/src/report.js';
import synthetic from '../../contracts/v1/examples/run.completed.json' with { type: 'json' };
import { routedPair } from './contrast-fixture.mjs';

const replay = ({ project, message }) => new Replay(project, message);

test('X-01 删除或重开后，时序和发包引用的失效编号不会被复用', () => {
  const p = routedPair();
  const [link] = p.links;
  p.actions.push({ linkId: link.id, tMs: 100, up: false });
  renameNode(p, 'Desk', 'H1');
  const draft = new Draft(p);
  draft.edit(q => remove(q, { nodes: ['H1'] }));
  const reopened = new Draft(JSON.parse(JSON.stringify(draft.data)));
  draft.undo();
  assert.deepEqual(draft.data, p);
  reopened.edit(q => {
    const [name] = addNodes(q, { host: 1 });
    assert.equal(name, 'H2');
    assert.throws(() => renameNode(q, name, 'H1'), /引用/);
    const id = connect(q, { ...link.a, nodeId: name }, link.b);
    assert.notEqual(id, link.id);
    assert.ok(problems(q).some(e => e.message.includes('已失效')));
    assert.deepEqual(q.actions, p.actions);
    for (const [index, key] of [[0, 'source'], [1, 'target']]) setFlow(q, index, key, name);
    q.actions[0].linkId = id;
    assert.deepEqual(problems(q), []);
  });
});

test('X-01 换线或换业务端点前需明确清除丢片条件，流和端口编号同样保留', () => {
  const p = routedPair();
  const edge = byId(p.nodes, 'Edge');
  edge.ports[0].id = p.links[0].b.portId = 'lan1';
  p.flows[0].id = 'F1';
  p.settings.dropOnce = { flowId: 'F1', ordinal: 1, nodeId: edge.id, portId: 'lan1', fragmentIndex: 2 };
  const { a, b, id: linkId } = p.links[0];
  assert.throws(() => setFlow(p, 0, 'target', 'H3'), /丢片条件/);
  remove(p, { linkId });
  assert.throws(() => connect(p, a, b), /丢片条件/);
  remove(p, { port: b });
  const portId = addPort(edge, 'ethernet', p.settings.dropOnce);
  assert.notEqual(portId, b.portId);
  p.flows.shift();
  assert.equal(nextFlowId(p), 'F2');
  assert.ok(problems(p).some(e => e.path === '/settings/dropOnce'));
  delete p.settings.dropOnce;
  assert.equal(nextFlowId(p), 'F1');
  connect(p, a, { ...b, portId });
  assert.deepEqual(problems(p), []);
});

test('X-03 按节点和端口核对自动装配，忽略预检的 linkId 并单独检查链路', () => {
  const r = replay(samples.arp);
  const { nodes, links } = structuredClone(r.result.initial);
  const plan = { nodes, links: Object.fromEntries(Object.entries(links).map(([id, initial]) => [id, { initial }])) };
  const host = r.project.nodes[0], port = host.ports[0], assembled = nodes[host.id].ports[port.id];
  assembled.linkId = r.project.links[0].id;
  assert.ok(verifyAssembly(r));
  port.bits = null;
  assert.equal(verifyAssembly(r), false);
  assert.ok(verifyAssembly(r, plan));
  for (const [key, value] of [['bits', 16], ['ip', '10.0.0.7'], ['mac', '02:00:00:11:11:11'], ['gateway', '10.0.0.1']]) {
    const previous = assembled[key];
    assembled[key] = value;
    assert.throws(() => verifyAssembly(r, plan), e => e.path.endsWith('/' + key));
    assembled[key] = previous;
  }
  plan.links[assembled.linkId].initial.epoch++;
  assert.throws(() => verifyAssembly(r, plan), /链路初态/);
});

test('X-04 禁止用 ARP、重复路径、旁路副本和其他原报为逐跳路径作证', () => {
  const valid = new Replay(presets.lan3, synthetic);
  assert.equal(valid.result.metrics.sent, 2);
  for (const [i, path] of [
    [0, ['B', 'A']], [0, ['B', 'S1', 'S1', 'A']], [0, ['B', 'S1', 'C', 'S1', 'A']],
    [0, ['B', 'S1', 'A', 'S1', 'B', 'S1', 'A']], [1, ['A', 'S1', 'B', 'S1', 'A', 'S1', 'B']],
  ]) {
    const bad = structuredClone(synthetic);
    bad.payload.metrics.packets[i].path = path;
    assert.throws(() => new Replay(presets.lan3, bad), e => e.path?.startsWith(`/payload/metrics/packets/${i}/path/`));
  }
});

test('X-05 对象键无序，数组、类型、null 与省略严格区分', () => {
  const reverse = v => Array.isArray(v) ? v.map(reverse) : v && typeof v === 'object' ?
    Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, reverse(x)])) : v;
  const r = replay(samples.arp);
  const copy = structuredClone(samples.arp);
  copy.message.payload.events[6] = reverse(copy.message.payload.events[6]);
  for (const next of [copy, reverse(samples.arp)]) {
    assert.equal(firstDifference(r, replay(next)), '事件与统计一致');
    assert.deepEqual(differences(r.project, next.project), []);
    assert.ok(equalJSON(r.project.flows, next.project.flows));
  }
  assert.equal(firstDifference(r, replay(samples.quiet)), '首个不同事件 #7');
  assert.ok(!equalJSON([2, 1], [1, 2]));
  assert.ok(!equalJSON({}, { a: null }));
  assert.ok(!equalJSON([true, 1], [true, '1']));
  assert.ok(!equalJSON([], {}));
});
