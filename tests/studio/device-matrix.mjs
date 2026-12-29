// Run only the reviewed C fixtures from an assembled checkout. No imported
// project, paths or executable text are taken from the command line.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { Replay } from '../../studio/src/replay.js';
import { setRole } from '../../studio/src/roles.js';
import { receipts } from '../../studio/src/frames.js';
import { dnsStatus } from '../../studio/src/traffic.js';
import { framePair, meterSlice } from '../../studio/src/layers.js';

const root = fileURLToPath(new URL('../../',import.meta.url));
const dir = mkdtempSync(join(root,'studio/build/matrix-'));
function run(name, sample, edit) {
  const project = JSON.parse(readFileSync(join(root,'scenarios/roles-' + sample + '.project.json')));
  edit?.(project);
  const input = join(dir,name + '.project.json'), output = join(dir,name + '.raw.json');
  writeFileSync(input,JSON.stringify(project));
  execFileSync(process.env.STUDIO_PYTHON || 'python', [
    '-m','netsim','run',input,'--stack','protocols','--trusted-local','--output',output,
  ],{cwd:root});
  const message = JSON.parse(readFileSync(output));
  const replay = new Replay(project,message);
  replay.seekTime(replay.result.endMs);
  console.log(name, replay.events.length,'事件，交付',replay.result.metrics.delivered);
  return replay;
}
for (const [sample,id,protocol,role,layer] of [
  ['lan','S1','bridge','forward','link'],
  ['rip','R1','rip','receive','network'],
  ['rip','R1','rip','send','network'],
  ['dns','R1','ipv4','forward','network'],
  ['dns','R1','ppp','send','link'],
  ['dns','R2','ppp','receive','link'],
]) {
  const replay = run(protocol + '-' + role,sample,p => setRole(p.nodes.find(n => n.id === id),protocol,role,null));
  const rows = meterSlice(replay,{layer,nodeId:id}).rows;
  const applies = e => e.data.protocol === protocol && e.data.role === role;
  assert.ok(rows.some(e => e.kind === 'PROTOCOL_OFF' && applies(e)),id + ' ' + protocol + ' ' + role);
  assert.ok(!rows.some(e => e.kind === 'PROTOCOL' && applies(e)));
  assert.equal(replay.result.metrics.delivered,0);
  if (protocol === 'rip') assert.ok(replay.state.nodes[id].routes.some(r => r.direct));
}

function reject(replay, event, edit, pattern) {
  const copy = structuredClone(replay.message);
  edit(copy.payload.events[event.seq - 1]);
  assert.throws(() => new Replay(replay.project,copy),pattern);
}
const receive = e => e.data.protocol === 'udp' && e.data.role === 'receive';
const twins = run('twins','lan',p => {
  for (const n of p.nodes.filter(n => ['B','C'].includes(n.id))) setRole(n,'udp','receive','count-udp-v2');
});
const call = twins.events.find(e => receive(e) && e.nodeId === 'B');
assert.equal(call.data.programId,'count-udp-v2');
reject(twins, call, e => e.nodeId = 'C', /本机来源/);
reject(twins, call, e => e.data.inputs.raw = '00', /UDP 输入/);
reject(twins, call, e => {
  e.data.action = 'drop';
  e.data.outputs = {src_port:null,dst_port:null,payload:null};
}, /UDP 拒绝/);

const native = run('udp-builtin','builtin');
const decoded = native.events.find(receive);
const encoded = native.events.find(e => e.data.protocol === 'udp' && e.data.role === 'send');
reject(native, encoded, e => e.nodeId = decoded.nodeId, /UDP 发送/);
reject(native, encoded, e => {
  e.data.action = 'drop';
  e.data.outputs.raw = null;
}, /UDP 拒绝/);
assert.ok(decoded.data.builtin);
reject(native, decoded, e => e.data.outputs.dst_port++, /UDP 端口/);
reject(native, decoded, e => e.data.action = 'drop', /内置 UDP/);
const off = run('dual-off','builtin',p => {
  const target = p.nodes.find(n => n.id === p.flows[0].target);
  for (const role of ['send','receive']) setRole(target,'udp',role,null);
});
const disabled = off.events.find(receive);
assert.equal(disabled.kind,'PROTOCOL_OFF');
reject(off, disabled, e => e.data.role = 'send', /UDP 发送与本机子网选择/);
reject(off, off.events[disabled.seq], e => e.parentSeq = disabled.parentSeq, /停用的协议角色/);
const redirected = structuredClone(off.message);
redirected.payload.events[disabled.seq-1].data.role = 'send';
redirected.payload.events[disabled.seq].parentSeq = disabled.parentSeq;
assert.throws(() => new Replay(off.project,redirected),/UDP 发送与本机子网选择/);

const lost = run('cable','builtin',p => {
  p.actions = [{ tMs:10, linkId:p.links[0].id, up:false }];
});
const tx = lost.events.find(e => e.kind === 'TX');
const end = framePair(lost,tx).end;
assert.equal(end.kind,'WIRE_DROP');
lost.seek(end.seq-1);
assert.equal(framePair(lost,tx).end,null);
lost.seek(end.seq);
assert.equal(framePair(lost,tx).end,end);

for (const drop of [false,true]) {
  const replay = run(drop ? 'dns-loss' : 'dns-return','dns',p => {
    if (drop) p.settings.dropOnce = {flowId:'lookup',ordinal:1,nodeId:'R2',portId:'wan',fragmentIndex:2};
  });
  const [lookup,absent] = replay.result.metrics.packets;
  const query = replay.events.find(e => e.traceId === lookup.traceId && e.data.protocol === 'udp' && e.data.role === 'send');
  reject(replay,query,e => e.nodeId = replay.project.flows[0].target,/UDP 发送/);
  assert.equal(replay.result.metrics.delivered,2);
  assert.equal(dnsStatus(replay.history(absent.traceId),true).label,'名称不存在');
  assert.equal(dnsStatus(replay.history(lookup.traceId),true).label,drop ? '未收到应答' : '192.0.2.7');
  const pieces = receipts(replay,lookup.traceId,'reply');
  assert.equal(pieces.length,50);
  assert.equal(!!pieces.joined,!drop);
  assert.equal(!!pieces.gaps.length,drop);
  assert.equal(receipts(replay,lookup.traceId,'request'),null);
}
