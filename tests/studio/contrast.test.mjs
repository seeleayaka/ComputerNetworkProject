import test from 'node:test';
import assert from 'node:assert/strict';
import { contrasts } from '../../studio/src/contrast.js';
import { byId, Draft, presets, problems, remove, renameNode } from '../../studio/src/project.js';
import { choose, direct, programmable, samples, standard } from '../../studio/src/library.js';
import { differences, relatedBaseline, sameNetwork } from '../../studio/src/report.js';
import { unpack } from '../../studio/src/lessons.js';
import { Replay } from '../../studio/src/replay.js';
import recordings from '../../studio/examples/recordings.json' with { type: 'json' };
import flood from '../../studio/examples/flood.json' with { type: 'json' };
import { extendedCampus, routedPair } from './contrast-fixture.mjs';

const keys = p => contrasts(p).groups.map(g => g.key);
const options = (p, key, run) => contrasts(p, run).groups.find(g => g.key === key)?.options ?? [];

function exercise(p, edit, path) {
  const draft = new Draft(p);
  draft.trusted = true;
  draft.edit(q => edit.set(q));
  assert.deepEqual(differences(p, draft.data).map(d => d[0]), [path]);
  assert.equal(draft.trusted, !edit.code);
  assert.deepEqual(problems(draft.data), []);
  const changed = draft.data;
  draft.undo();
  assert.deepEqual(draft.data, p);
  draft.undo(true);
  assert.deepEqual(draft.data, changed);
  draft.edit(q => edit.set(q, true));
  assert.deepEqual(draft.data, p);
  return changed;
}

test('M16 空白、两主机和无备选的交换网均不注入程序或校园网操作', () => {
  assert.deepEqual(keys(new Draft().data), []);
  for (const [p, missing] of [[direct, 'ARP 示例库'], [presets.lan3, '泛洪程序']]) {
    const before = structuredClone(p);
    assert.deepEqual(contrasts(p).missing, [missing]);
    assert.deepEqual(keys(p), []);
    assert.deepEqual(p, before);
  }
  const p = structuredClone(presets.lan3);
  p.programs.push({ ...flood, id: 'other' });
  renameNode(p, 'S1', 'DeskSwitch');
  const changed = exercise(p, options(p, 'bridge-flood')[0], '/nodes/DeskSwitch/bindings/bridge');
  assert.equal(byId(changed.nodes, 'DeskSwitch').bindings.bridge, 'other');
});

test('M16 自建工程只对实际接通的流和方向提供操作，撤销与重做重算', () => {
  const draft = new Draft(routedPair());
  const p = draft.data;
  assert.deepEqual(keys(p), ['ttl-one', 'prefix-16']);
  const targets = options(p, 'ttl-one');
  assert.deepEqual(targets.map(o => o.target), ['request · Desk → Lab', 'reply · Lab → Desk']);
  assert.equal(exercise(p, targets[1], '/flows/reply/ttl').flows[1].ttl, 1);
  exercise(p, options(p, 'prefix-16')[1], '/nodes/Lab/ports/eth0/bits');
  draft.edit(q => remove(q, { linkId: q.links[0].id }));
  assert.deepEqual(keys(draft.data), []);
  draft.undo();
  assert.deepEqual(keys(draft.data), keys(p));
  draft.undo(true);
  assert.deepEqual(keys(draft.data), []);
  draft.undo();
  draft.edit(q => { byId(q.nodes, 'Edge').ports[1].mtu = 92; });
  const muted = draft.data;
  assert.equal(options(muted, 'df').length, 1);
  assert.equal(options(muted, 'df')[0].target, targets[0].target);
  exercise(muted, options(muted, 'mtu-1500')[0], '/nodes/Edge/ports/port1/mtu');
  draft.edit(q => { q.flows[0].ipBytes = 70; });
  assert.deepEqual(keys(draft.data), ['ttl-one', 'prefix-16']);
});

test('M16 同网段主机出口也受 MTU 和 DF 约束，未接线的端口不作为目标', () => {
  const p = structuredClone(direct);
  byId(p.nodes, p.flows[0].source).ports[0].mtu = 100;
  assert.deepEqual(keys(p), ['mtu-1500', 'df']);
  assert.equal(options(p, 'df').length, 1);
  const pair = routedPair();
  byId(pair.nodes, 'Edge').ports[2].mtu = 80;
  assert.equal(options(pair, 'mtu-1500').length, 0);
});

test('M16 备用出口与有效角色决定操作，不能修改被全局程序覆盖的单机绑定', () => {
  const p = structuredClone(presets.campus);
  renameNode(p, 'R1', 'Access');
  p.nodes.reverse();
  const choices = options(p, 'rip-reject');
  assert.equal(choices.length, 1);
  exercise(p, choices[0], '/nodes/Access/bindings/rip');
  const cut = structuredClone(p);
  remove(cut, { linkId: 'R1-R2' });
  assert.equal(options(cut, 'rip-reject').length, 0);
  p.protocols = structuredClone(standard);
  assert.equal(options(p, 'rip-reject').length, 0);
  const reject = p.programs.find(v => v.id === 'reject-v1');
  p.protocols.programs.push({ id: 'custom-receive', name: '过滤', revision: 2, protocol: 'rip', source: reject.source });
  const changed = exercise(p, options(p, 'rip-reject')[0], '/protocols/roles/rip/receive');
  assert.equal(changed.protocols.roles.rip.receive, 'custom-receive');
  assert.equal(changed.protocols.roles.rip.send, p.protocols.roles.rip.send);
  assert.deepEqual(changed.nodes, p.nodes);
});

test('M16 扩展校园网从 H2 发包，备路分叉在中间路由器，不能把入站当作出口', () => {
  const p = extendedCampus();
  assert.equal(p.flows[0].source, 'H2');
  assert.deepEqual(problems(p), []);
  const choices = options(p, 'rip-reject');
  assert.deepEqual(choices.map(c => c.target), ['R2 · RIP · 接收']);
  exercise(p, choices[0], '/nodes/R2/bindings/rip');
  const ingress = p.links.at(-1).b;
  byId(byId(p.nodes, 'R2').ports, ingress.portId).mtu = 100;
  assert.deepEqual(options(p, 'mtu-1500').map(c => c.target), ['R2 · ppp23 → R3 · ppp23']);
});

test('M16 全局交换备选与其他自定义角色只使用工程现有源码', () => {
  const p = structuredClone(presets.lan3);
  p.programs.push(flood);
  p.protocols = structuredClone(standard);
  assert.equal(options(p, 'bridge-flood').length, 0);
  p.protocols.programs.push({ id: 'flood-all', name: '备用转发', protocol: 'bridge', revision: 1, source: flood.source });
  const changed = exercise(p, options(p, 'bridge-flood')[0], '/protocols/roles/bridge/forward');
  assert.deepEqual(changed.nodes, p.nodes);
  assert.equal(changed.protocols.roles.bridge.forward, 'flood-all');
  const q = structuredClone(programmable);
  const lib = q.protocols;
  const udp = byId(lib.programs, lib.roles.udp.send);
  lib.programs.push({ ...udp, id: 'udp-alt', revision: 2, source: udp.source + '\n' });
  const alt = options(q, 'role-version').find(o => o.target === '全局 UDP · 发送');
  const output = exercise(q, alt, '/protocols/roles/udp/send');
  assert.equal(output.protocols.roles.udp.send, 'udp-alt');
  assert.equal(output.protocols.roles.udp.receive, udp.id);
});

test('M17 ARP 版本、标准处理和显式关闭分别保留，角色变化撤销信任', () => {
  const p = structuredClone(samples.arp.project);
  const quiet = exercise(p, options(p, 'arp-quiet')[0], '/protocols/roles/arp/responder');
  assert.equal(quiet.protocols.roles.arp.responder, samples.quiet.project.protocols.roles.arp.responder);
  choose(p, 'arp', 'responder', undefined);
  const off = exercise(p, options(p, 'arp-off')[0], '/protocols/roles/arp/responder');
  assert.equal(off.protocols.roles.arp.responder, null);
  assert.equal(options(off, 'arp-off').length, 0);
  assert.equal(options(off, 'arp-quiet').length, 2);
});

test('M16、M17 仅为未过期且已到达的 SPLIT 构造单次丢片，回退不能提前选择', async () => {
  const { project, message } = await unpack(recordings.campus);
  const run = new Replay(project, message);
  const events = run.events.filter(e => e.kind === 'SPLIT');
  const drops = p => options(p, 'drop-second', run);
  const draft = new Draft(project);
  run.seek(events[0].seq - 1);
  assert.deepEqual(drops(project), []);
  run.seek(events[0].seq);
  assert.equal(drops(project).length, 1);
  run.seek(events.at(-1).seq);
  assert.equal(drops(project).length, events.length);
  draft.edit(p => { p.nodes[0].x += 23; });
  const selected = events[1], packet = run.state.packets.get(selected.traceId);
  const after = exercise(draft.data, drops(draft.data)[1], '/settings/dropOnce');
  assert.deepEqual(after.settings.dropOnce, { flowId: packet.flowId, ordinal: packet.ordinal,
    nodeId: selected.nodeId, portId: selected.data.egress, fragmentIndex: 2 });
  draft.edit(p => { p.links[0].delayMs += 1; });
  assert.deepEqual(drops(draft.data), []);
  draft.undo();
  assert.equal(drops(draft.data).length, events.length);
  run.seek(0);
  assert.deepEqual(drops(draft.data), []);
});

test('M17 局部位移与单变量可以配对，跨拓扑或多处不同的外部工程须显式确认', () => {
  const project = routedPair();
  const ui = { baseline: { project }, baselineDocument: 1, documentId: 2 };
  const other = structuredClone(project);
  const related = () => relatedBaseline(ui, other, differences(project, other));
  other.protocols = structuredClone(standard);
  assert.ok(!related());
  delete other.protocols;
  other.nodes[0].x += 50;
  other.flows[1].ttl = 1;
  assert.ok(related());
  other.links[1].delayMs += 1;
  assert.ok(!related());
  ui.documentId = 1;
  assert.ok(related());
  other.flows[0].id = 'unrelated';
  assert.ok(!related());
  assert.ok(!sameNetwork(project, direct));
});
