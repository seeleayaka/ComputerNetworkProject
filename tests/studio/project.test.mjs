import assert from 'node:assert/strict';
import test from 'node:test';
import { parseJSON, checkDraft } from '../../studio/src/contract.js';
import {
  Draft, addNodes, addPort, renameNode, byId, affected, remove, connect, problems,
  saveVersion, bind, presets, users, bound, templates,
} from '../../studio/src/project.js';

const end = (nodeId, portId = 'eth0') => ({ nodeId, portId });
export function doubleSwitch() {
  const model = new Draft();
  model.edit(p => addNodes(p, { host: 4, switch: 2 }));
  model.edit(p => {
    for (let i = 0; i < 4; i++) {
      Object.assign(p.nodes[i].ports[0], { ip: '192.168.30.' + (i + 1), bits: 24 });
      connect(p, end('H' + (i + 1)), end(i < 2 ? 'S1' : 'S2', i % 2 ? 'p2' : 'p1'));
    }
    connect(p, end('S1', 'p3'), end('S2', 'p3'));
    p.flows.push({ id: 'F1', source: 'H1', target: 'H4', startMs: 250, count: 1,
      intervalMs: 500, ipBytes: 128, ttl: 64, df: false });
  });
  return model;
}

test('空白、孤立设备与三种预设严格按 v1 保存', () => {
  const draft = new Draft();
  assert.equal(draft.data.nodes.length, 0);
  assert.equal(draft.data.links.length, 0);
  assert.ok(problems(draft.data).length);
  draft.edit(p => addNodes(p, { router: 1 }));
  for (const project of [draft.data, ...Object.values(presets)]) {
    assert.deepEqual(checkDraft(parseJSON(JSON.stringify(project))), project);
    assert.deepEqual(problems(project), []);
  }
});

test('拒绝重复键、未知字段、旧格式、原型名、重复 ID 和超限源码', () => {
  assert.throws(() => parseJSON('{"a":{"id":1,"\\u0069d":2}}'), /重复键/);
  assert.throws(() => parseJSON('{"a":[1,]}'), /无效/);
  assert.throws(() => parseJSON('{"n":1e400}'), /有限/);
  assert.throws(() => checkDraft({}), /不兼容/);
  const draft = new Draft(presets.lan3);
  assert.throws(() => draft.edit(p => { p.settings.cmd = 'test'; }), /未知字段/);
  assert.throws(() => draft.edit(p => { p.nodes[0].id = 'constructor'; }), /保留/);
  assert.throws(() => draft.edit(p => { p.programs[0].source = '字'.repeat(25000); }), /64 KiB/);
  assert.throws(() => draft.edit(p => renameNode(p, 'A', 'B')), /重复/);
  assert.deepEqual(draft.data, presets.lan3);
});

test('P0-00 四台主机、两台交换机，改线及删除端口后整组撤销', () => {
  const model = doubleSwitch();
  assert.deepEqual(problems(model.data), []);
  const original = model.data;
  const target = { port: end('S1', 'p3') };
  assert.deepEqual(affected(model.data, target).map(l => l.id), ['L5']);
  model.edit(p => remove(p, target));
  assert.equal(model.data.links.length, 4);
  model.undo();
  assert.deepEqual(model.data, original);
  model.edit(p => {
    remove(p, { linkId: 'L4' });
    connect(p, end('H4'), end('S2', 'p4'));
    renameNode(p, 'H1', 'PC-A');
  });
  assert.equal(model.data.flows[0].source, 'PC-A');
  assert.equal(model.data.links.at(-1).b.portId, 'p4');
  const saved = JSON.stringify(model.data);
  model.reset(parseJSON(saved));
  assert.equal(model.data.nodes.length, 6);
  assert.equal(model.data.links.length, 5);
  assert.equal(JSON.stringify(model.data), saved);
  model.edit(p => remove(p, { nodes: ['PC-A', 'S2'] }));
  assert.ok(problems(model.data).some(e => e.path === '/flows/0'));
  model.undo();
  assert.equal(JSON.stringify(model.data), saved);
});

test('批量添加和第 49 条连线保持原工程不变', () => {
  const model = new Draft();
  model.edit(p => addNodes(p, { router: 32 }));
  assert.throws(() => model.edit(p => addNodes(p, { host: 2, switch: 1 })), /32.*0 台/);
  model.edit(p => {
    const link = (i, j) => {
      const a = p.nodes[i], b = p.nodes[j];
      connect(p, end(a.id, addPort(a, 'ppp')), end(b.id, addPort(b, 'ppp')));
    };
    for (let i = 0; i < 32; i++) link(i, (i + 1) % 32);
    for (let i = 0; i < 16; i++) link(i, i + 16);
  });
  const before = model.data;
  assert.throws(() => model.edit(p => connect(p, end('R1', 'ppp1'), end('R8', 'ppp1'))), /48.*0 条/);
  assert.equal(model.data, before);
  assert.equal(model.data.nodes.length, 32);
  assert.equal(model.data.links.length, 48);
});

test('阻止端口复用、介质混接、自环、平行边与二层环路', () => {
  const model = doubleSwitch();
  model.edit(p => addNodes(p, { router: 1, switch: 1 }));
  const attempt = (a, b) => () => model.edit(p => connect(p, a, b));
  assert.throws(attempt(end('H1'), end('S1', 'p4')), /占用/);
  assert.throws(attempt(end('R1', 'ppp1'), end('S1', 'p4')), /介质/);
  assert.throws(attempt(end('R1', 'ppp1'), end('R1', 'ppp2')), /同一台/);
  assert.throws(attempt(end('S1', 'p4'), end('S2', 'p4')), /只能/);
  attempt(end('S1', 'p4'), end('S3', 'p1'))();
  assert.throws(attempt(end('S2', 'p4'), end('S3', 'p2')), /环路/);
});

test('共享版本按选中的引用者更新，副本和旧版本不被覆盖', () => {
  const model = doubleSwitch();
  model.edit(p => addNodes(p, { switch: 1 }));
  const initial = model.data;
  const old = bound(initial, byId(initial.nodes, 'S1'));
  model.trusted = true;
  model.edit(p => { p.nodes[0].x++; });
  assert.equal(model.trusted, true);
  model.edit(p => saveVersion(p, 'S1', '# copy\r\n'));
  assert.equal(model.trusted, false);
  model.edit(p => saveVersion(p, 'S2', '# shared', ['S2', 'S3']));
  const p = model.data;
  assert.equal(users(p, p.programs.at(-1).id).length, 2);
  assert.equal(bound(p, byId(p.nodes, 'S1')).source, '# copy\n');
  assert.deepEqual(byId(p.programs, old.id), old);
  assert.throws(() => model.edit(q => saveVersion(q, 'S1', '', ['S2'])));
  assert.throws(() => model.edit(q => bind(q, 'S1', templates.find(v => v.slot === 'rip'))));
  model.edit(q => bind(q, 'S1', old.id));
  assert.equal(bound(model.data, byId(model.data.nodes, 'S1')).source, old.source);
});

test('删除会标记失效的计划，重复地址和错误绑定可定位', () => {
  const draft = new Draft(presets.campus);
  draft.edit(p => {
    remove(p, { linkId: p.actions[0].linkId });
    p.nodes[0].bindings = {};
    p.nodes[0].ports[0].ip = p.nodes[1].ports[0].ip;
  });
  const errors = problems(draft.data);
  assert.ok(errors.find(e => e.path.startsWith('/actions/')));
  assert.ok(errors.find(e => e.path.includes('/bindings')));
  assert.ok(errors.find(e => e.path.endsWith('/ip')));
});
