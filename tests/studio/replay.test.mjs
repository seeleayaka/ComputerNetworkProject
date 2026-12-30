import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Replay } from '../../studio/src/replay.js';
import { packetsCSV, pairPackets, differences, checksum, firstDifference } from '../../studio/src/report.js';
import { presets } from '../../studio/src/project.js';
import { Session } from '../../studio/src/transport.js';
import { limits, envelope } from '../../studio/src/contract.js';

const example = name => JSON.parse(readFileSync(new URL('../../contracts/v1/examples/' + name + '.json', import.meta.url)));
const sample = () => new Replay(presets.lan3, example('run.completed'));

test('D1 同毫秒单步、回退、拖动到毫秒末尾', () => {
  const r = sample();
  assert.equal(r.state.seq, 0);
  assert.equal(r.seek(5).nodes.S1.fdb.length, 0);
  assert.equal(r.seek(6).nodes.S1.fdb[0].portId, 'p2');
  assert.equal(r.seek(5).nodes.S1.fdb.length, 0);
  assert.equal(r.seekTime(261).seq, 8);
  assert.equal(r.state.flights.size, 2);
  assert.equal(r.seek(0).flights.size, 0);
  assert.equal(r.result.initial.nodes.S1.fdb.length, 0);
  assert.equal(r.seekTime(250).seq, 4);
  assert.equal(r.seekTime(249).seq, 0);
});

test('P0-09 游标之前的原报守恒，未交付时无未来路径或丢弃原因', () => {
  const r = sample();
  const before = JSON.stringify(r.result);
  for (let i = r.events.length; i >= 0; i--) {
    const { counts: c } = r.seek(i);
    assert.equal(c.sent, c.delivered + c.lost + c.pending);
    assert.ok(r.history('udp-1').every(e => e.seq <= i));
  }
  const p = r.seek(26).packets.get('udp-2');
  assert.equal(p.status, 'pending');
  assert.equal(p.reason, null);
  assert.equal(p.path, undefined);
  assert.equal(p.doneMs, null);
  assert.equal(r.seek(34).counts.delivered, 2);
  assert.equal(r.seekTime(r.result.endMs).flights.size, 0);
  assert.equal(JSON.stringify(r.result), before);
  r.seek(14);
  assert.equal(r.causes(r.current)[0].seq, 11);
});

test('非法补丁、错误端口、越序、因果环、错误指标均拒收', () => {
  for (const mutate of [
    p => { p.events[5].data.patch[0].path = '/nodes/S1/unknown'; },
    p => { p.events[5].data.patch[0].path = '/nodes/C/fdb'; },
    p => { p.events[5].data.patch[0].value[0].portId = 'p9'; },
    p => { p.events[6].seq++; },
    p => { p.events[6].tMs = 0; },
    p => { p.events[6].parentSeq = 7; },
    p => { p.events[3].data.to.portId = 'p3'; },
    p => { p.events[1].nodeId = 'Other'; },
    p => { p.metrics.packets[0].status = 'lost'; },
    p => { p.metrics.sent++; },
  ]) {
    const msg = example('run.completed');
    mutate(msg.payload);
    assert.throws(() => new Replay(presets.lan3, msg));
  }
});

test('断链跨代时移除在途帧，撤销时恢复；补丁不可污染初态', () => {
  const msg = example('run.completed');
  const { events } = msg.payload;
  const tx = events.find(e => e.kind === 'TX' && e.data.to.nodeId === 'C');
  const rx = events.find(e => e.parentSeq === tx.seq && e.kind === 'RX');
  rx.kind = 'WIRE_DROP';
  rx.data.reason = 'disconnected';
  const { linkId, from, to } = tx.data;
  const patch = [
    { path: `/links/${linkId}/up`, value: false }, { path: `/links/${linkId}/epoch`, value: 1 },
    ...[from, to].map(end => ({ path: `/nodes/${end.nodeId}/ports/${end.portId}/up`, value: false })),
  ];
  const cut = { seq: tx.seq + 1, tMs: tx.tMs, kind: 'LINK', nodeId: null, portId: null,
    traceId: 'control-cut', parentSeq: null, data: { linkId, up: false, epoch: 1, patch } };
  for (const e of events.slice(tx.seq)) {
    e.seq++;
    if (e.parentSeq > tx.seq) e.parentSeq++;
  }
  events.splice(tx.seq, 0, cut);
  assert.throws(() => new Replay(presets.lan3, msg), /通断动作/);
  const project = structuredClone(presets.lan3);
  project.actions.push({ linkId, up: false, tMs: cut.tMs });
  const replay = new Replay(project, msg);
  assert.equal(replay.seek(cut.seq).flights.has(tx.data.frameId), false);
  assert.equal(replay.state.nodes.C.ports.eth0.up, false);
  assert.equal(replay.seek(cut.seq - 1).flights.has(tx.data.frameId), true);
  assert.equal(replay.state.nodes.C.ports.eth0.up, true);
  assert.equal(msg.payload.initial.links[linkId].epoch, 0);
});

test('跨轮按流与序号匹配，忽略布局，源文本与 CSV 按数据导出', () => {
  const a = sample(), b = sample();
  b.project.nodes[0].x++;
  b.result.metrics.packets.reverse();
  assert.equal(pairPackets(a, b)[0].pair[1].flowId, 'flow-B-A');
  assert.deepEqual(differences(a.project, b.project), []);
  b.project.flows[0].ttl--;
  assert.equal(differences(a.project, b.project)[0][0], '/flows/flow-B-A/ttl');
  b.events[5].data.reason = 'changed';
  assert.match(firstDifference(a, b), /#6/);
  b.result.metrics.packets[0].reason = '=SUM(1,2)';
  assert.match(packetsCSV(b.result), /"'=SUM\(1,2\)"/);
  assert.equal(checksum('450005dc000900003f11d6a3c0a80a0ac0a8140a'), 'FFFF');
});

function setup() {
  const notifications = [], sockets = [];
  let issued = 0;
  const request = async url => ({ ok: true, json: async () => url.endsWith('session') ?
    { token: 'one-time-' + ++issued } : { v: 1, status: 'ready' } });
  const session = new Session((tag, detail) => notifications.push({ tag, detail }), request, () => {
    const socket = { sent: [], send(frame) { this.sent.push(JSON.parse(frame)); }, close() {} };
    sockets.push(socket);
    return socket;
  });
  async function connect() {
    await session.connect();
    const s = sockets.at(-1);
    s.onopen();
    s.reply = msg => s.onmessage({ data: JSON.stringify(msg) });
    s.reply(envelope('session.ready', null, { build: 'd1-synthetic', limits: { ...limits, maxTasks: 100000 } }));
    return s;
  }
  return { session, notifications, connect };
}

test('信任与单次运行、计算中编辑、取消与完成竞争、迟到终态', async t => {
  const { session, notifications, connect } = setup();
  t.after(() => session.disconnect());
  const s = await connect();
  assert.equal(s.sent.length, 1);
  const p = structuredClone(presets.lan3);
  assert.throws(() => session.start(p, false), /信任/);
  session.start(p, true);
  assert.throws(() => session.start(p, true));
  p.flows[0].ttl--;
  const { runId } = session.active;
  session.cancel();
  session.cancel();
  s.reply({ ...example('run.accepted'), runId });
  assert.equal(session.active.phase, 'cancelling');
  assert.deepEqual(s.sent.map(m => m.type), ['session.open', 'run.start', 'run.cancel']);
  s.reply({ ...example('run.completed'), runId });
  s.reply(envelope('run.cancelled', runId, { reason: 'user' }));
  const last = notifications.at(-1);
  assert.equal(last.tag, 'completed');
  assert.equal(last.detail.replay.project.flows[0].ttl, 64);
  assert.equal(last.detail.replay.state.seq, 0);
  session.start(p, true);
  const id = session.active.runId;
  s.reply(envelope('run.cancelled', id, { reason: 'user' }));
  s.reply({ ...example('run.completed'), runId: id });
  assert.equal(notifications.at(-1).tag, 'cancelled');
});

test('P0-11 重连新令牌，不自动发送，旧连接消息无效，脚本行号保留', async t => {
  const { session, notifications, connect } = setup();
  t.after(() => session.disconnect());
  const old = await connect();
  session.start(presets.lan3, true);
  const { runId } = session.active;
  old.onclose();
  assert.match(notifications.at(-1).detail.message, /未知/);
  const s = await connect();
  assert.notEqual(s.sent[0].payload.token, old.sent[0].payload.token);
  old.reply({ ...example('run.completed'), runId });
  assert.equal(s.sent.length, 1);
  assert.equal(notifications.at(-1).tag, 'ready');
  session.start(example('script.project'), true);
  s.reply({ ...example('script.error'), runId: session.active.runId });
  assert.equal(notifications.at(-1).detail.error.line, 4);
  session.start(presets.lan3, true);
  const bad = example('run.completed');
  bad.payload.events[5].data.patch[0].path = '/nodes/S1/__proto__';
  s.reply({ ...bad, runId: session.active.runId });
  assert.equal(notifications.at(-1).tag, 'offline');
  assert.match(notifications.at(-1).detail.message, /状态未知.*#6/);
  assert.equal(session.status, 'offline');
  assert.equal(session.active, null);
  const again = await connect();
  s.reply({ ...example('run.completed'), runId: bad.runId });
  assert.equal(again.sent.length, 1);
  assert.equal(notifications.at(-1).tag, 'ready');
});
