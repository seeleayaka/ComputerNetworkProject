// Run only the reviewed C fixtures from an assembled checkout. No imported
// project, paths or executable text are taken from the command line.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { Replay } from '../../studio/src/replay.js';
import { setRole } from '../../studio/src/roles.js';
import { receipts } from '../../studio/src/frames.js';
import { dnsStatus } from '../../studio/src/traffic.js';
import { framePair, meterSlice } from '../../studio/src/layers.js';

const root = fileURLToPath(new URL('../../',import.meta.url));
const dir = join(root,'studio/build/matrix');
mkdirSync(dir,{recursive:true});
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
  assert.equal(replay.result.metrics.delivered,2);
  assert.equal(dnsStatus(replay.history(absent.traceId),true).label,'名称不存在');
  assert.equal(dnsStatus(replay.history(lookup.traceId),true).label,drop ? '未收到应答' : '192.0.2.7');
  const pieces = receipts(replay,lookup.traceId,'reply');
  assert.equal(pieces.length,50);
  assert.equal(!!pieces.joined,!drop);
  assert.equal(!!pieces.gaps.length,drop);
  assert.equal(receipts(replay,lookup.traceId,'request'),null);
}
