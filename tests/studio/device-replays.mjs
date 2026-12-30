// Read X's saved white-box inputs. No service, program execution or source approval.
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { root, withBrowser } from './helpers.mjs';
import { Replay } from '../../studio/src/replay.js';
import { verifySources } from '../../studio/src/capture.js';
import { dnsStatus } from '../../studio/src/traffic.js';

const [matrix, samples] = process.argv.slice(2);
const read = async (...path) => JSON.parse(await readFile(join(...path),'utf8'));
async function files(group) {
  const dir = join(matrix,group);
  const names = (await readdir(dir)).filter(f => f.endsWith('.replay.json'));
  assert.ok(names.length);
  return Promise.all(names.map(name => read(dir,name)));
}
async function check({project,message}) {
  const replay = new Replay(project,message);
  await verifySources(project,message.payload);
  return replay;
}
const normal = await files('output'), damaged = await files('counterexamples');
const extra = process.argv.indexOf('--adjacent');
if (extra > 0) {
  const dir = process.argv[extra + 1];
  for (const name of ['send-owner','dns-send-owner','program-dropped','send-dropped','off-omits-parent',
    'off-direct-control','port-control','receive-owner-control']) {
    damaged.push(await read(dir,'adjacent',name + '.replay.json'));
  }
  for (const role of ['send','receive']) {
    const file = await read(dir,'evidence','genuine-' + role + '.replay.json');
    assert.equal(file.message.payload.metrics.lost,1);
    normal.push(file);
  }
}
for (const file of normal) await check(file);
for (const file of damaged) await assert.rejects(check(file));
const cold = await read(samples,'4-first-queue.fixed.json');
await check(cold);
for (const ms of [1,5000]) {
  const copy = structuredClone(cold);
  copy.message.payload.events.find(e => e.kind === 'TX').data.queuedMs = ms;
  await assert.rejects(check(copy),/排队/);
  damaged.push(copy);
}
const cases = [];
for (const [name,label] of [['drop','未收到应答'],['ignore','客户端忽略应答']]) {
  const file = await read(samples,'2-dns-' + name + '.fixed.json');
  const run = await check(file);
  const history = run.traces.get(run.events.find(e => e.kind === 'SEND').traceId);
  assert.equal(dnsStatus(history,true).label,label);
  const i = history.findIndex(e => e.data.callback === 'on_response');
  if (name === 'ignore') {
    assert.ok(i > 0);
    assert.equal(dnsStatus(history.slice(0,i)).label,'发出应答');
    assert.equal(dnsStatus(history.slice(0,i+1)).label,label);
  }
  cases.push({file,name,label});
}
console.log(normal.length,'份设备回放和 3 份白盒工程通过，拒绝',damaged.length,'份损坏记录');
if (process.argv.includes('--browser')) {
  await withBrowser(pathToFileURL(join(root,'studio/dist/index.html')).href, async ctx => {
    const { click, page, messages, upload, save, events, wait, shot } = ctx;
    page.setDefaultTimeout(25000);
    if (extra > 0) {
      for (const file of normal.slice(-2)) {
        await upload(file);
        await click('仅导入草稿');
        await click('跳到终点');
        await click('逐包记录');
        assert.match(await page.locator('#modal tbody').first().innerText(), /udp_(send|receive)_drop/);
        await click('关闭窗口');
      }
    }
    for (const {file,label,name} of cases) {
      await upload(file);
      await click('仅导入草稿');
      await click('跳到终点');
      await click('逐包记录');
      assert.ok((await page.locator('#modal tbody').first().innerText()).includes(label));
      await shot('dns-' + name);
      await click('关闭窗口');
    }
    const cursor = await events(), project = await save();
    for (const file of damaged) {
      await upload(file);
      await wait('.notice-bar.error');
      assert.equal(await events(),cursor);
      await click('关闭提示');
    }
    assert.equal(await save(),project);
    assert.deepEqual(messages,[]);
    console.log('两种应答状态显示正确，异常导入保留草稿与游标，未发起执行');
  });
}
