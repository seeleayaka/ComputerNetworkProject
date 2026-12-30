import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import { Replay } from '../../studio/src/replay.js';
import { checkDraft } from '../../studio/src/contract.js';
import { dnsMessage } from '../../studio/src/evidence.js';
import { dnsStatus, direction } from '../../studio/src/traffic.js';
import { setFlow } from '../../studio/src/project.js';
import { cases, direct, standard, templatesFor, useTemplate, catalog } from '../../studio/src/library.js';
import { setRole, sourceFor } from '../../studio/src/roles.js';

const dns = { kind:'dns', name:'lab.test', answerIp:'192.0.2.7' };
const options = { skip: !catalog.protocols.dns };

const fixture = new URL('../core/fixtures/dns-wire.json', import.meta.url);
test('DNS 无采集回放仍须核对真实查询、应答、交付和到达记录', { skip: options.skip || !existsSync(fixture) }, () => {
  const {project, envelope} = JSON.parse(readFileSync(fixture));
  const run = new Replay(project,envelope);
  const history = run.events.filter(e => e.kind === 'DNS');
  assert.deepEqual(history.map(e => e.data.phase), ['query','received','reply','returned']);
  for (const e of history) {
    run.seek(e.seq);
    const status = dnsStatus(run.history(e.traceId));
    assert.equal(status.phase,e.data.phase);
    assert.equal(status.rttMs,e.data.phase === 'returned' ? e.tMs : null);
  }
  for (const [phase,key,value] of [
    ['query','name','wrong.test'],['query','txid',2],['query','address','192.0.2.7'],
    ['received','raw','00'],['received','phase','returned'],['reply','phase','ignored'],
    ['returned','address',null],['returned','raw','00'],
  ]) {
    const changed = structuredClone(envelope);
    changed.payload.events.find(e => e.kind === 'DNS' && e.data.phase === phase).data[key] = value;
    assert.throws(() => new Replay(project,changed));
  }
  const missing = structuredClone(envelope);
  missing.payload.events.pop();
  assert.throws(() => new Replay(project,missing),/DNS/);
});
test('DNS 业务的 IP 长度、消息字节与回程地址随输入改变', options, () => {
  const p = structuredClone(direct);
  setFlow(p,0,'traffic',dns);
  checkDraft(p);
  assert.equal(p.flows[0].ipBytes,54);
  const data = { packetId:1, src:'a', dst:'b', traffic:dns };
  const byHook = callback => cases.find(c => c.case.protocol === 'dns' && c.case.callback === callback);
  assert.equal(dnsMessage(data,false),byHook('on_query').result.raw);
  assert.equal(dnsMessage(data,true),byHook('on_request').result.raw);
  assert.equal(direction({ ident:1, src:'b', dst:'a', protocol:17 },data),'reply');
  setFlow(p,0,'traffic',{ ...dns, name:'missing.test', answerIp:null });
  assert.equal(p.flows[0].ipBytes,58);
  assert.ok(checkDraft(p));
  p.flows[0].ipBytes++;
  assert.throws(() => checkDraft(p), e => e.path === '/flows/0/ipBytes');
});
test('DNS 仅在收到应答后计算 RTT，名称不存在与无应答分开', () => {
  const history = [{ kind:'SEND',data:{traffic:dns},tMs:5 }, { kind:'DNS',data:{phase:'reply'},tMs:10 }];
  assert.equal(dnsStatus(history).rttMs,null);
  assert.equal(dnsStatus(history,true).label,'未收到应答');
  history.push({kind:'DNS',data:{phase:'returned',address:null},tMs:35});
  assert.equal(dnsStatus(history).text,'名称不存在 · RTT 30 ms');
});
test('扩展模板可以只绑定一台设备，不改变 16 个标准角色及其他设备', options, () => {
  const p = structuredClone({ ...direct, protocols:standard });
  for (const [key, role] of [['line','send'],['dns','initiator']]) {
    const lib = templatesFor(key), id = useTemplate(p,lib,key,role,false);
    setRole(p.nodes[0],key,role,id);
    assert.equal(useTemplate(p,lib,key,role,false),id);
    assert.equal(sourceFor(p,p.nodes[0],key,role).id,id);
    assert.equal(sourceFor(p,p.nodes[1],key,role).origin,'内置');
  }
  assert.deepEqual(p.protocols.roles,standard.roles);
  assert.ok(checkDraft(p));
});
