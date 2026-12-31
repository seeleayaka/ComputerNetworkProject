import assert from 'node:assert/strict';
import test from 'node:test';
import { checkDraft, checkLibrary, envelope } from '../../studio/src/contract.js';
import { Draft, presets, problems, addNodes, remove, bound, localBound } from '../../studio/src/project.js';
import {
  samples, standard, catalog, cases, direct, programmable, roleEntries, globalId, effectiveId, choose, program,
  templatesFor, useTemplate, addVersion, checkTrial, isResult, exampleFor, sameRoles, specFor,
} from '../../studio/src/library.js';
import { Replay } from '../../studio/src/replay.js';
import { splitMoment, switchInput } from '../../studio/src/trace.js';
import { Session } from '../../studio/src/transport.js';
import { arpWait, transmission } from '../../studio/src/observations.js';

const copy = structuredClone;
const arp = samples.arp.project.protocols;

test('协议目录、角色和试运行算例一一对应，支持无设备工程', () => {
  const all = Object.values(catalog.protocols).flatMap(p => Object.values(p)).flat();
  const extra = !!catalog.protocols.line;
  assert.equal(Object.keys(catalog.protocols).length, extra ? 10 : 8);
  assert.equal(Object.values(catalog.protocols).flatMap(p => Object.keys(p)).length, catalog.protocols.icmp.initiator ? 22 : extra ? 20 : 16);
  assert.equal(roleEntries(standard.roles).length, 16);
  assert.equal(all.length, catalog.protocols.icmp.initiator ? 24 : extra ? 22 : 17);
  assert.equal(new Set(cases.map(c => specFor(c.case))).size, all.length);
  for (const { case: input, result } of cases) {
    const spec = specFor(input);
    const id = checkTrial(templatesFor(input.protocol), input);
    assert.deepEqual(Object.keys(input.inputs).sort(), [...spec.inputs].sort());
    assert.equal(isResult(input, { ...input, result, programId: id }, id), true);
  }
  const draft = new Draft();
  draft.edit(p => { p.protocols = copy(arp); });
  assert.equal(draft.data.nodes.length, 0);
  const sample = exampleFor('arp', 'initiator', 'on_resolve');
  assert.equal(checkTrial(draft.data.protocols, sample), 'arp-v1');
  const invalid = copy(exampleFor('ethernet', 'receive', 'on_decode'));
  invalid.inputs.raw = 'f ff';
  assert.throws(() => checkTrial(standard, invalid), /十六进制/);
  assert.throws(() => checkTrial(arp, { ...sample, inputs: {} }), /字段/);
});

test('拒绝重复、无效引用、额外设备字段和超限源码，未选源码始终只读', () => {
  const bad = fn => { const lib = copy(arp); fn(lib); return () => checkLibrary(lib); };
  assert.throws(bad(l => l.programs.push(l.programs[0])), /重复/);
  assert.throws(bad(l => l.roles.rip = { receive: 'arp-v1' }), e => e.path === '/roles/rip/receive');
  assert.throws(bad(l => l.roles.arp.responder = 'absent'), /不匹配/);
  assert.throws(bad(l => l.roles.arp.device = 'S1'), e => e.path === '/roles/arp/device');
  assert.throws(bad(l => l.programs[0].source = '中'.repeat(23000)), /64 KiB/);
  assert.throws(() => checkLibrary(arp, [{ id: 'arp-v1' }]), /重复/);
  const lib = copy(arp);
  lib.programs[1].source = 'raise RuntimeError("unused")';
  assert.deepEqual(checkLibrary(lib), lib);
  assert.ok(checkDraft({ ...direct, protocols: lib }));
});

test('M04 省略、指定、关闭独立保存，修改版本会撤销信任且不改变拓扑', () => {
  const d = new Draft(samples.arp.project);
  for (const id of [undefined, 'quiet-v1', null]) {
    d.trusted = true;
    d.edit(p => choose(p, 'arp', 'responder', id));
    assert.equal(d.trusted, false);
    const reopened = new Draft(JSON.parse(JSON.stringify(d.data))).data;
    assert.equal(Object.hasOwn(reopened.protocols.roles.arp, 'responder'), id !== undefined);
    assert.equal(reopened.protocols.roles.arp.responder, id);
    assert.equal(reopened.protocols.roles.arp.initiator, 'arp-v1');
    const { protocols, ...rest } = reopened;
    assert.deepEqual(rest, direct);
    assert.deepEqual(protocols.programs, arp.programs);
  }
  const before = copy(d.data);
  assert.throws(() => d.edit(p => choose(p, 'arp', 'initiator', undefined)), /应答端/);
  assert.deepEqual(d.data, before);
  d.edit(p => addVersion(p, 'arp', 'responder', { name: '静默接收', source: '# new\r\n' }));
  const v = d.data.protocols.programs.at(-1);
  assert.equal(v.revision, 2);
  assert.equal(v.source, '# new\n');
  assert.equal(d.data.protocols.roles.arp.responder, v.id);
  assert.deepEqual(d.data.protocols.programs.slice(0, 2), arp.programs);
  d.undo();
  assert.deepEqual(d.data, before);
});

test('M05、M06 全局优先，撤回后恢复单机版本，删除实体不删除源码', () => {
  for (const base of [direct, presets.lan3, presets.direct, presets.campus, programmable]) {
    assert.deepEqual(problems(checkDraft(copy(base))), []);
  }
  const d = new Draft(presets.campus);
  const r = d.data.nodes.find(n => n.type === 'router');
  const old = effectiveId(d.data, r, 'rip');
  d.edit(p => useTemplate(p, standard, 'rip', 'receive'));
  assert.equal(effectiveId(d.data, r, 'rip'), 'std-rip-receive');
  assert.equal(bound(d.data, r).id, 'std-rip-receive');
  assert.equal(localBound(d.data, r).id, old);
  d.edit(p => choose(p, 'rip', 'receive', undefined));
  assert.equal(effectiveId(d.data, r, 'rip'), old);
  assert.equal(bound(d.data, r).id, old);
  d.edit(p => useTemplate(p, standard, 'bridge', 'forward'));
  assert.equal(globalId(d.data, 'bridge'), 'std-bridge');
  d.edit(p => remove(p, { nodes: p.nodes.map(n => n.id) }));
  assert.equal(d.data.nodes.length, 0);
  assert.ok(program(d.data.protocols, 'std-bridge'));
  const p = copy(programmable);
  addNodes(p, { switch: 1 });
  assert.equal(p.programs, undefined);
  assert.deepEqual(p.nodes.at(-1).bindings, {});
  assert.equal(effectiveId(p, p.nodes.at(-1), 'bridge'), 'std-bridge');
});

test('IPv4 三个角色共享模板，另存转发版本后不影响发送、接收和旧工程', () => {
  const base = standard.roles.ipv4.forward;
  const template = program(standard, base);
  assert.deepEqual(programmable.protocols.roles.ipv4, standard.roles.ipv4);
  assert.deepEqual(program(programmable.protocols, base), template);
  const draft = new Draft(programmable);
  draft.trusted = true;
  draft.edit(p => addVersion(p, 'ipv4', 'forward', { ...template, source: template.source + '\n# local copy\n' }));
  assert.equal(draft.trusted, false);
  const saved = checkDraft(JSON.parse(JSON.stringify(draft.data))).protocols;
  const edited = program(saved, saved.roles.ipv4.forward);
  assert.notEqual(edited.id, base);
  assert.equal(edited.revision, template.revision + 1);
  assert.equal(saved.roles.ipv4.send, base);
  assert.equal(saved.roles.ipv4.receive, base);
  assert.deepEqual(program(saved, base), template);
  draft.undo();
  assert.deepEqual(draft.data, programmable);
  assert.equal(draft.trusted, false);
});

test('M03、M04、M11 两份实测回放同毫秒按事件顺序回退，决策与交付分开', () => {
  for (const [id, { project, message }] of Object.entries(samples)) {
    const run = new Replay(project, message);
    assert.equal(run.seekTime(51).seq >= 7, true);
    for (const seq of [7, 6, 7, 8, 6]) {
      run.seek(seq);
      const actions = run.history(run.current.traceId).filter(e => e.kind === 'PROTOCOL');
      assert.equal(actions.length, seq === 6 ? 1 : 2);
      if (seq >= 7) assert.equal(actions.at(-1).data.action, id === 'arp' ? 'reply' : 'ignore');
      assert.equal(run.state.counts.pending, 1);
      assert.equal(run.state.counts.delivered, 0);
      assert.equal(run.state.counts.lost, 0);
    }
    assert.equal(run.seekTime(154).counts.delivered, id === 'arp' ? 1 : 0);
    assert.equal(run.seekTime(1500).counts.lost, 0);
    assert.equal(run.seekTime(2500).counts.lost, id === 'arp' ? 0 : 1);
    const invalid = copy(message);
    invalid.payload.events[6].data.programId = 'other';
    assert.throws(() => new Replay(project, invalid), /决策/);
    invalid.payload.protocolRoles.arp.responder = 'other';
    assert.throws(() => new Replay(project, invalid), /角色/);
  }
  assert.equal(sameRoles({arp:{responder:null}}, {arp:{}}), false);
  assert.equal(sameRoles({arp:{initiator:'i', responder:'r'}}, {arp:{responder:'r', initiator:'i'}}), true);
});

test('分片到发帧之间允许插入编码决策，忽略其他端口和同一时刻的无关帧', () => {
  const split = { seq: 1, tMs: 30, nodeId: 'R2', data: { headersOut: [1, 2], egress: 'p' } };
  const chain = [split, { seq: 2, nodeId: 'R2', parentSeq: 1, kind: 'PROTOCOL' },
    { seq: 3, nodeId: 'R2', parentSeq: 2, kind: 'PROTOCOL' }];
  for (const [seq, parentSeq, portId, tMs] of [[4, 2, 'p', 31], [5, 2, 'q', 32], [6, 3, 'p', 41]]) {
    chain.push({ seq, parentSeq, nodeId: 'R2', portId, tMs, kind: 'TX', data: { arrivalMs: tMs + 40 } });
  }
  assert.equal(splitMoment({ traces: new Map([[undefined, chain]]) }, split), 51);
});

test('交换入口沿父事件穿过解码决策，按端口和帧引用配对', () => {
  const ref = { traceId: 'packet-1', nodeId: 'S1', portId: 'p1' };
  const tx = { seq: 1, kind: 'TX', data: { frameId: 'frame1' } };
  const rx = { ...ref, seq: 2, kind: 'RX', parentSeq: 1, data: { frameId: 'frame1' } };
  const decode = { ...ref, seq: 3, kind: 'PROTOCOL', parentSeq: 2 };
  const decision = { ...ref, seq: 4, kind: 'SWITCH', parentSeq: 3, data: { ingress: 'p1' } };
  assert.equal(switchInput([tx, rx, decode], decision), tx);
  assert.equal(switchInput([tx, rx, decode], { ...decision, parentSeq: 2 }), tx);
  assert.equal(switchInput([tx, rx, decode], { ...decision, data: { ingress: 'p2' } }), null);
  assert.equal(switchInput([tx, rx, decode], { ...decision, traceId: 'packet-2' }), null);
  assert.equal(switchInput([tx, { ...rx, data: { frameId: 'other' } }, decode], decision), null);
});

test('M11 仅可查看已发生的帧、等待时长和决定，重复跳转不重复计数', () => {
  for (const example of Object.values(samples)) {
    const replay = new Replay(example.project, example.message);
    const frame = replay.events.find(e => e.kind === 'TX');
    const response = replay.events.find(e => e.kind === 'ARP' && (e.data.outcome === 'timeout' ||
      (e.data.outcome === 'learned' && e.data.op === 'reply')));
    for (const n of [0, 5, 6, 7, 8, 6, replay.events.length, 3, 5]) {
      replay.seek(n);
      const visible = replay.events.slice(0, n);
      assert.equal(replay.decision, visible.findLast(e => e.kind === 'PROTOCOL') || null);
      for (const k of ['TX', 'RX', 'WIRE_DROP']) assert.equal(replay.state.frames[k], visible.filter(e => e.kind === k).length);
      const info = transmission(replay, frame);
      assert.equal(info?.status, n < 5 ? undefined : n === 5 ? '在途' : '对端已收帧');
      assert.equal(arpWait(replay, response)?.ms, n < response.seq ? undefined : response.tMs);
    }
  }
});

test('拒绝类型不匹配的回调输出，未实现的可选回调保留 null', () => {
  const packet = cases.find(c => c.case.callback === 'on_forward');
  const invalid = { ...packet.result, packets: ['not hex'] };
  const id = standard.roles.ipv4.forward;
  assert.equal(isResult(packet.case, { ...packet.case, programId: id, result: invalid }, id), false);
  const optional = exampleFor('arp', 'initiator', 'on_reply');
  assert.equal(isResult(optional, { ...optional, programId: 'arp-v1', result: null }, 'arp-v1'), true);
});

test('协议目录不可用或不一致时不执行，简化栈不声明额外角色', async () => {
  const session = new Session(() => {});
  const directory = copy(catalog);
  const data = url => new Response(JSON.stringify(url.endsWith('/standard') ? standard : directory));
  session.fetch = data;
  session.status = 'ready';
  session.build = 'd2-lan-probe';
  assert.throws(() => session.trial(arp, cases[0].case, true), /不支持/);
  await session.discover();
  assert.equal(session.trials, true);
  assert.equal(session.supports('arp', 'initiator'), true);
  assert.equal(session.supports('ipv4', 'send'), false);
  assert.throws(() => session.start(programmable, true), /未确认支持/);
  session.build = 'protocols-v1';
  assert.equal(session.supports('ipv4', 'send'), true);
  directory.protocols.arp.initiator[0].inputs.reverse();
  await session.discover();
  assert.match(session.protocolIssue, /目录/);
  assert.equal(session.trials, false);
});

test('独立试运行冻结输入，校验版本，取消只发一次且迟到结果不覆盖下一轮', t => {
  const sent = [], replies = [];
  const s = new Session((type, data) => replies.push({ type, data }));
  t.after(() => s.disconnect());
  Object.assign(s, { status: 'ready', build: 'protocols-v1', directory: catalog, standard,
    socket: { send: raw => sent.push(JSON.parse(raw)), close() {} } });
  const input = copy(exampleFor('arp', 'responder', 'on_request'));
  assert.throws(() => s.trial(arp, input, false), /信任/);
  s.trial(arp, input, true);
  input.inputs.now_ms++;
  assert.equal(sent[0].type, 'protocol.test');
  assert.notEqual(s.active.case.inputs.now_ms, input.inputs.now_ms);
  assert.throws(() => s.start(direct, true), /已有/);
  const first = s.active.runId;
  s.cancel(); s.cancel();
  assert.equal(sent.length, 2);
  s.receive(envelope('run.cancelled', first, { reason: 'user' }));
  s.trial(arp, input, true);
  const id = s.active.runId;
  s.receive(envelope('run.accepted', id, { warnings: [] }));
  const payload = { protocol: 'arp', role: 'responder', callback: 'on_request',
    programId: 'arp-v1', result: { action: 'reply', reason: 'OK' } };
  s.receive(envelope('protocol.completed', first, payload));
  assert.equal(s.active.runId, id);
  assert.throws(() => s.receive(envelope('protocol.completed', id, { ...payload, programId: 'other' })), /版本/);
  assert.throws(() => s.receive({ ...samples.arp.message, runId: id }), /无效/);
  s.receive(envelope('protocol.completed', id, payload));
  assert.equal(replies.at(-1).type, 'tested');
  assert.deepEqual(replies.at(-1).data.result, payload);
  assert.equal(s.active, null);
});
