import test from 'node:test';
import assert from 'node:assert/strict';
import { calculation, parseDatagram, subnet, segment } from '../../studio/src/datagrams.js';
import { frameFields } from '../../studio/src/frames.js';
import { activeFlows, deviceScope, flowScope, clearVisibleRoles, inputKinds } from '../../studio/src/scope.js';
import { entries, names, purposes, priorPlan, setGoal, addNative, adjustedPlan, saveScene, recall, choices, labProblems } from '../../studio/src/lab-model.js';
import { addNodes, connect, keyOf, sourceKey } from '../../studio/src/project.js';

function project() {
  const p = { nodes: [], links: [], settings: {}, programs: [], flows: [], actions: [] };
  addNodes(p, { host: 2, switch: 1 });
  return p;
}

test('计算校验和保留回卷、奇数字节与伪首部，解析验证真实长度', () => {
  const h = '450000140001000040060000c0000201c6336402';
  const check = calculation(h, 10);
  assert.equal(check.result, '8EAC');
  const good = parseDatagram(h.slice(0, 20) + check.result + h.slice(24));
  assert.equal(good.check.valid, true);
  assert.equal(good.header.src, '192.0.2.1');
  assert.equal(good.header.dst, '198.51.100.2');
  assert.equal(parseDatagram(h).check.valid, false);
  assert.throws(() => parseDatagram(h + '00'), /总长/);
  assert.throws(() => parseDatagram('4600' + h.slice(4)), /首部/);
  assert.throws(() => parseDatagram('zz'), /十六进制/);
  const tcp = segment('9ca400500000044c0000000050021000414e0000', '192.168.1.1', '192.168.1.2');
  assert.equal(tcp.flags, 'SYN');
  assert.equal(tcp.seq, 1100);
  assert.equal(tcp.pseudo.toLowerCase(), 'c0a80101c0a8010200060014');
  assert.ok(calculation(h + 'ff', 10).padded);
  assert.equal(segment('1', '1.2.3.4', '1.2.3.5'), undefined);
});

test('子网计算拒绝无效 IPv4，支持非整字节前缀、/0 和 /32', () => {
  const r = subnet('192.0.2.129', 25, '192.0.2.127');
  assert.equal(r.mask, '255.255.255.128');
  assert.equal(r.localNet, '192.0.2.128');
  assert.equal(r.same, false);
  assert.equal(subnet('255.255.255.255', 0, '0.0.0.0').same, true);
  assert.equal(subnet('192.0.2.129', 32, '192.0.2.128').same, false);
  for (const bad of ['001.0.0.0', '999.1.1.1', '192.168.0', '1.2.3.-1', '1.2.3.']) {
    assert.throws(() => subnet(bad, 26, '1.1.1.1'), /地址/);
  }
  for (const bad of [-1, 33, 3.2, null]) assert.throws(() => subnet('1.1.1.1', bad, '1.1.1.1'), /前缀/);
});

test('按实际记录分辨 IEEE 802.3 长度、填充、LLC 和 SNAP', () => {
  const head = 'ffffffffffff020000000001000c';
  const fields = Object.fromEntries(frameFields({ medium: 'ethernet',
    frameHex: head + 'aaaa0300000c200002b40000' + '00'.repeat(38) }).fields);
  assert.equal(fields['长度字段'], '12 B');
  assert.equal(fields['填充'], '34 B');
  assert.equal(fields['SNAP · PID'], '2000');
  assert.equal(fields['CDP · TTL'], '180 s');
});

test('先选目标再接线，作用域只显示所需角色，清除选择保留隐藏的版本', () => {
  const p = project(), [host, sw] = ['host', 'switch'].map(t => p.nodes.find(n => n.type === t));
  setGoal(p, 'ethernet', [], 600);
  connect(p, { nodeId: host.id, portId: host.ports[0].id }, { nodeId: sw.id, portId: sw.ports[0].id });
  assert.deepEqual(deviceScope(p, host).ids, ['ethernet']);
  assert.deepEqual(deviceScope(p, sw).ids, ['ethernet', 'bridge']);
  host.protocolRoles = { ethernet: { receive: null }, dns: { responder: null } };
  clearVisibleRoles(host, deviceScope(p, host).ids);
  assert.deepEqual(host.protocolRoles, { dns: { responder: null } });
  assert.equal(inputKinds(p).primary, 'ethernet');
  addNative(p, 'ethernet');
  saveScene(p, '二层');
  setGoal(p, 'http', ['http', 'ipv4'], 2000);
  const t = { kind: 'extension', protocol: 'http' };
  assert.deepEqual(flowScope(p, t).path, ['http']);
  assert.equal(flowScope(p, t).network, false);
  setGoal(p, 'http', ['tcp', 'ipv4'], 2000);
  assert.deepEqual(flowScope(p, t).path, ['http', 'tcp', 'ipv4']);
  p.flows.push({ id: 'first', traffic: { ...t, fault: 'first_ack' } });
  assert.ok(adjustedPlan(p, ['http']).clearTcp);
  saveScene(p, '三层承载');
  setGoal(p, 'http', [], 2000);
  assert.ok(!p.flows[0].traffic.fault);
  recall(p, 1);
  assert.equal(p.flows[0].traffic.fault, 'first_ack');
  recall(p, 0);
  assert.equal(p.lab.inputs.length, 1);
});

test('VLAN 空转与未选择 TCP 的故障都有预检位置', () => {
  const p = project(), issues = [];
  setGoal(p, 'vlan', choices(p, 'vlan'), 1000);
  labProblems(p, (m, path) => issues.push(path));
  assert.ok(issues.includes('/lab/goal'));
  setGoal(p, 'mail', [], 3000);
  p.flows.push({ id: 'smtp', count: 1, startMs: 0, intervalMs: 2,
    traffic: { kind: 'extension', protocol: 'mail', fault: 'first_data' } });
  labProblems(p, (m, path) => issues.push(path));
  assert.ok(issues.includes('/flows/0/traffic/fault'));
});

test('目录的每个目标都能从空工程选用，输入与设备无关', () => {
  for (const [id, entry] of Object.entries(entries)) {
    const p = { nodes: [], links: [], settings: {}, programs: [], flows: [], actions: [] };
    setGoal(p, id, [id], 3000);
    assert.ok(names[id] && purposes[id]);
    assert.equal(p.lab.goal, id);
    assert.equal(p.nodes.length, 0);
    assert.equal(p.flows.length, 0);
    if (entry.input === 'flow') assert.ok(activeFlows(p).includes(id), id);
    else if (entry.input !== 'timer') assert.ok(inputKinds(p).kinds.includes(entry.input), id);
  }
});

test('未选目标时实验输入保持关闭，旧流量只用于建议，标注层与驱动层可不同', () => {
  const p = project();
  const closed = () => {
    assert.deepEqual(inputKinds(p).kinds, []);
    assert.deepEqual(activeFlows(p), []);
  };
  closed();
  assert.equal(priorPlan(p), null);
  p.flows.push({ id: 'old', startMs: 75, count: 2, intervalMs: 300 });
  p.actions.push({ linkId: 'L1', tMs: 4500, up: false });
  const before = structuredClone(p);
  p.objective = { layer: 'network', question: '断链后路由如何收敛？' };
  const plan = priorPlan(p);
  assert.equal(plan.goal, 'udp');
  assert.ok(plan.endMs > 4500);
  assert.equal(keyOf(p), keyOf(before));
  assert.equal(sourceKey(p), sourceKey(before));
  assert.ok(!p.lab);
  closed();
  saveScene(p, '整网');
  setGoal(p, plan.goal, plan.enabled, plan.endMs);
  assert.deepEqual(p.flows, before.flows);
  assert.deepEqual(p.actions, before.actions);
  assert.equal(p.objective.layer, 'network');
  assert.deepEqual(activeFlows(p), ['udp']);
  assert.deepEqual(inputKinds(p).kinds, []);
  setGoal(p, 'rip', [], 12000);
  assert.equal(p.objective, undefined);
  closed();
  assert.deepEqual(p.flows, []);
  recall(p, 0);
  assert.equal(p.objective.layer, 'network');
  assert.deepEqual(p.flows, before.flows);
  closed();
});

test('无业务旧工程保留时序，旧分层工程的空目标不会开启输入编辑器', () => {
  const p = project();
  p.actions = [{ linkId: 'L1', tMs: 1500, up: false }];
  const plan = priorPlan(p);
  assert.equal(plan.goal, 'line');
  setGoal(p, 'bridge', [], 5000);
  assert.deepEqual(p.actions, [{ linkId: 'L1', tMs: 1500, up: false }]);
  assert.deepEqual(p.flows, []);
  addNative(p, 'ethernet');
  p.lab.goal = null;
  assert.deepEqual(inputKinds(p).kinds, []);
  assert.deepEqual(activeFlows(p), []);
  const { goal, enabled, endMs } = priorPlan(p);
  setGoal(p, goal, enabled, endMs);
  assert.equal(p.lab.inputs.length, 1);
  assert.equal(inputKinds(p).primary, 'ethernet');
});
