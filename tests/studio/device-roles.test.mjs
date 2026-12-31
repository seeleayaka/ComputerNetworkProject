import assert from 'node:assert/strict';
import test from 'node:test';
import { Draft, presets, problems, renameNode, remove, byId } from '../../studio/src/project.js';
import { standard, choose, samples, validDecision, checkTrial, exampleFor } from '../../studio/src/library.js';
import { sourceFor, overrides, setRole, capabilities } from '../../studio/src/roles.js';
import { Replay } from '../../studio/src/replay.js';
import { singleRole } from '../../studio/src/capture.js';
import { differences } from '../../studio/src/report.js';
import { checkDraft } from '../../studio/src/contract.js';
import { contrasts } from '../../studio/src/contrast.js';

test('本机对照可关闭、恢复继承或换用另一版本，不改变同协议的其他设备', () => {
  const p = structuredClone({ ...presets.lan3, protocols: standard });
  const id = p.protocols.roles.udp.receive;
  p.protocols.programs.push({ ...byId(p.protocols.programs, id), id: 'alternative' });
  setRole(byId(p.nodes, 'B'), 'udp', 'receive', id);
  const options = contrasts(p).groups.find(g => g.key === 'device-role').options;
  assert.equal(options.length,3);
  for (const choice of options) {
    const q = structuredClone(p);
    choice.set(q);
    assert.deepEqual(differences(p, q).map(d => d[0]), ['/nodes/B/protocolRoles/udp/receive']);
    assert.equal(sourceFor(q,byId(q.nodes,'C'),'udp','receive').id,id);
    choice.set(q,true);
    assert.deepEqual(q,p);
  }
});

test('本机只覆盖单设备单角色，来源、快照、撤销、重命名及删除一致', () => {
  const d = new Draft({ ...presets.lan3, protocols: standard });
  d.trusted = true;
  const read = n => sourceFor(d.data, byId(d.data.nodes, n), 'udp', 'receive');
  const change = id => d.edit(p => setRole(byId(p.nodes, 'B'), 'udp', 'receive', id));
  const original = d.data;
  assert.equal(read('B').origin, '全局');
  change(null);
  assert.equal(d.trusted, false);
  assert.deepEqual(read('B'), { origin: '本机', id: null });
  assert.equal(read('A').origin, '全局');
  assert.deepEqual(differences(original, d.data), [['/nodes/B/protocolRoles/udp/receive', undefined, null]]);
  const copy = new Draft(JSON.parse(JSON.stringify(d.data)));
  copy.edit(p => renameNode(p, 'B', 'Beta'));
  assert.deepEqual(overrides(copy.data), { Beta: { udp: { receive: null } } });
  copy.edit(p => remove(p, { nodes: ['Beta'] }));
  assert.deepEqual(overrides(copy.data), {});
  d.undo();
  assert.deepEqual(d.data, original);
  change(standard.roles.udp.receive);
  assert.equal(read('B').origin, '本机');
  change(undefined);
  assert.deepEqual(d.data, original);
});

test('显式关闭可不留旧槽，继承时按全局、旧槽和内置处理选择', () => {
  const p = structuredClone(presets.lan3), sw = byId(p.nodes, 'S1');
  const read = () => sourceFor(p, sw, 'bridge', 'forward');
  assert.equal(read().origin, '设备绑定');
  p.protocols = structuredClone(standard);
  assert.equal(read().origin, '全局');
  setRole(sw, 'bridge', 'forward', null);
  delete sw.bindings;
  delete p.protocols;
  assert.equal(read().id, null);
  assert.deepEqual(problems(checkDraft(p)), []);
  setRole(sw, 'bridge', 'forward', undefined);
  assert.ok(problems(p).some(e => e.path.endsWith('/bindings')));
  assert.equal(sourceFor(p, sw, 'ethernet', 'send').origin, '内置');
});

test('本机角色与库按协议配对，禁止错误设备、未知版本、旧槽、缺失采集及替换库后的悬空引用', () => {
  assert.deepEqual(Object.values(capabilities).map(v => Object.values(v).flat().length), capabilities.host.line ? [15, 5, 17] : [9, 3, 15]);
  const d = new Draft({ ...presets.lan3, protocols: standard });
  const i = d.data.nodes.findIndex(n => n.type === 'host');
  for (const [protocol, role, value] of [
    ['ppp', 'send', null], ['ipv4', 'forward', null], ['icmp', 'send', null],
    ['udp', 'receive', 'absent'], ['udp', 'receive', standard.roles.ppp.receive],
    ['udp', 'receive', d.data.programs[0].id],
  ]) {
    assert.throws(() => d.edit(p => { p.nodes[i].protocolRoles = { [protocol]: { [role]: value } }; }),
      { path: `/nodes/${i}/protocolRoles/${protocol}/${role}` });
  }
  assert.throws(() => d.edit(p => { p.settings.captureBuiltins = true; }), /内置/);
  d.edit(p => setRole(p.nodes[i], 'udp', 'send', standard.roles.udp.send));
  const prior = d.data;
  assert.throws(() => d.edit(p => { p.protocols = samples.arp.project.protocols; }), /本机选择/);
  assert.equal(prior, d.data);
});

test('ARP 单独应答版本可以直接试验，无发起程序时不允许仅关闭全局应答', () => {
  const p = structuredClone(samples.arp.project);
  choose(p, 'arp', 'initiator', undefined);
  assert.ok(checkDraft(p));
  const v = byId(p.protocols.programs, p.protocols.roles.arp.responder);
  assert.equal(checkTrial(singleRole('arp', 'responder', v), exampleFor('arp', 'responder', 'on_request')), v.id);
  assert.throws(() => choose(p, 'arp', 'responder', null), /发起端/);
});

test('设备快照、实际版本、停用事件与内置采集必须互相匹配', () => {
  const { project, message } = structuredClone(samples.arp);
  const event = message.payload.events.find(e => e.data.callback === 'on_request');
  const n = byId(project.nodes, event.nodeId);
  const replay = () => new Replay(project, message);
  setRole(n, 'arp', 'responder', 'quiet-v1');
  assert.throws(replay, /本机协议/);
  message.payload.deviceRoles = overrides(project);
  assert.throws(replay, /协议决策/);
  event.data.programId = 'quiet-v1';
  assert.doesNotThrow(replay);
  setRole(n, 'arp', 'responder', null);
  message.payload.deviceRoles = overrides(project);
  assert.throws(replay, /协议决策/);
  event.kind = 'PROTOCOL_OFF';
  event.data = { protocol: 'arp', role: 'responder' };
  assert.doesNotThrow(replay);
  event.data.role = 'initiator';
  assert.throws(replay, /关闭/);
  const data = { ...exampleFor('udp', 'send', 'on_encode'), programId: null, builtin: true, action: 'send',
    reason: 'ok', outputs: { raw: '00' } };
  assert.equal(validDecision(project, n, data), false);
  project.settings.captureBuiltins = project.settings.captureInputs = true;
  assert.equal(validDecision(project, n, data), true);
  setRole(n, 'udp', 'send', null);
  assert.equal(validDecision(project, n, data), false);
  const sample = structuredClone(samples.arp);
  sample.message.payload.captureBuiltins = true;
  assert.throws(() => new Replay(sample.project, sample.message), /内置/);
});
