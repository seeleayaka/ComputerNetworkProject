// Use real output from python -m tests.core.recheck_layers in an assembled source tree.
// The two offline file inputs share a validator. Never execute an imported program.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { root, withBrowser } from './helpers.mjs';
import { Replay, verifyAssembly } from '../../studio/src/replay.js';
import { verifySources } from '../../studio/src/capture.js';
import { echoStatus } from '../../studio/src/traffic.js';
import { packetsCSV } from '../../studio/src/report.js';

const dir = resolve(process.argv[2]);
const load = async key => JSON.parse(await readFile(join(dir, key + '.json'), 'utf8'));
const validate = async ({ project, message }) => {
  const replay = new Replay(project, message);
  await verifySources(replay.project, replay.result);
  return replay;
};
const fixtures = {};
for (const key of ['traffic', 'both-None', 'both-R2', 'both-R3', 'warm-823', 'warm-824', 'warm-825']) {
  const file = { format: 'python-lab-replay', version: 1, project: await load(key + '.project'), message: await load(key) };
  fixtures[key] = file;
  const replay = await validate(file);
  if (key === 'warm-824') {
    const returned = replay.events.find(e => e.data.phase === 'returned');
    assert.equal(echoStatus(replay.traces.get(returned.traceId)).rttMs, 1690);
    assert.equal(replay.events[0].data.callback, 'on_decode');
  }
}
console.log('7 份整网回放可读，含预热跨零点，824 ms 组 RTT 为 1690 ms');

const both = fixtures['both-None'];
const splitHistory = events => {
  const send = events.find(e => e.kind === 'SEND' && e.data.flowId === 'split');
  return events.filter(e => e.traceId === send.traceId);
};
const last = (events, kind) => splitHistory(events).findLast(e => e.kind === kind);
const mutations = [
  ['X-08 延后回执', events => { last(events, 'ECHO').tMs++; }],
  ['X-08 错误回执父帧', events => { last(events, 'ECHO').parentSeq = last(events, 'TX').seq; }],
  ['X-08 标识', events => { last(events, 'ECHO').data.identifier++; }],
  ['X-09 关联 SEND', events => { last(events, 'REASSEMBLED').data.relatedSeq[0] = last(events, 'SEND').seq; }],
  ['X-09 同机 TX', events => {
    last(events, 'REASSEMBLED').data.relatedSeq[0] = splitHistory(events).find(e => e.kind === 'TX').seq;
  }],
  ['X-09 篡改归并范围', events => { last(events, 'REASSEMBLED').data.ranges[0][1]--; }],
  ['X-09 线上字节', events => {
    const frame = last(events, 'TX').data;
    frame.frameHex = frame.frameHex.slice(0, -1) + (frame.frameHex.endsWith('0') ? '1' : '0');
  }],
  ['X-11 完整首部错向', events => {
    const [out, back] = splitHistory(events).filter(e => e.kind === 'SPLIT');
    back.data.headerIn = structuredClone(out.data.headerIn);
  }],
  ['X-15 重复第一片', events => {
    const headers = last(events, 'SPLIT').data.headersOut;
    headers[1] = structuredClone(headers[0]);
  }],
];
const query = events => events.find(e => e.data.callback === 'on_resolve');
const installation = (events, action) => {
  const e = events.find(e => e.kind === 'RIP_RX' && e.data.entries.some(r => r.action === action));
  return events[e.seq];
};
const captured = [
  ['X-10 查询错误目标', events => { query(events).data.inputs.target_ip = query(events).data.inputs.local_ip; }],
  ['X-10 同时修改请求和输入', events => {
    const e = query(events);
    events[e.seq].data.targetIp = e.data.inputs.target_ip = e.data.inputs.local_ip;
  }],
  ['X-10 脱离收帧', events => {
    const e = events.find(e => e.data.callback === 'on_reply');
    e.parentSeq = null;
    e.data.inputs.sender_ip = e.data.inputs.local_ip;
  }],
  ['X-10 修改封装输入', events => {
    const encode = events[query(events).seq + 1];
    assert.equal(encode.data.callback, 'on_encode');
    encode.data.inputs.payload = encode.data.inputs.payload.slice(0, 48) + '00000000';
  }],
  ['X-13 RIP 安装度量矛盾', events => {
    const e = events.find(e => e.kind === 'RIP_RX' && e.data.entries.some(r => r.action === 'install'));
    const row = e.data.entries.find(r => r.action === 'install');
    row.decisionMetric = row.decisionMetric === 15 ? 1 : 15;
  }],
  ['X-13 RIP 旧路由矛盾', events => { installation(events, 'install').data.before.metric = 1; }],
  ['X-13 RIP 断开因果', events => { installation(events, 'install').data.causeSeq = null; }],
  ['X-13 RIP 修改下一跳', events => { installation(events, 'install').data.after.via = '10.0.0.1'; }],
  ['X-13 RIP 刷新时改度量', events => { installation(events, 'refresh').data.after.metric = 15; }],
  ['X-13 RIP 表补丁与安装不符', events => {
    const { patch, prefix } = installation(events, 'install').data;
    patch[0].value.find(r => r.prefix === prefix).metric = 15;
  }],
  ['RIP 忽略后仍安装', events => {
    const e = events[installation(events, 'install').parentSeq - 1];
    const row = e.data.entries.find(r => r.action === 'install');
    row.action = 'ignore';
    row.decisionMetric = null;
  }],
  ['RIP 缺少路由表补丁', events => { installation(events, 'install').data.patch = []; }],
  ['ROUTE 连续更新时暗改前一条路由', events => {
    const e = events.find((e, i) => e.kind === 'ROUTE' && events[i - 1].kind === 'ROUTE' &&
      events[i - 1].nodeId === e.nodeId && events[i - 1].data.prefix !== e.data.prefix);
    const prefix = events[e.seq - 2].data.prefix;
    e.data.patch.find(p => p.path.endsWith('/routes')).value.find(r => r.prefix === prefix).metric = 11;
  }],
  ['调用时间不符', events => { query(events).data.inputs.now_ms++; }],
  ['程序摘要不符', (_, result) => { result.sourceDigests[Object.keys(result.sourceDigests)[0]] = '0'.repeat(64); }],
];
const damage = (file, mutate) => {
  const copy = structuredClone(file), payload = copy.message.payload;
  mutate(payload.events, payload);
  return copy;
};
const crossing = [
  ['X-12 跨零点删除解码父引用', events => { events[1].parentSeq = null; }],
  ['X-12 删除父引用并改发送方', events => {
    events[1].parentSeq = null;
    events[1].data.inputs.sender_ip = events[1].data.inputs.local_ip;
  }],
];
const groups = [[both, mutations], [fixtures.traffic, captured], [fixtures['warm-824'], crossing]];
const count = groups.reduce((n, [, cases]) => n + cases.length, 0);
for (const [file, cases] of groups) {
  for (const [label, mutate] of cases) await assert.rejects(validate(damage(file, mutate)), Error, label);
}
const altered = structuredClone(fixtures.traffic);
altered.project.protocols.programs[0].source += '\n# changed';
await assert.rejects(validate(altered), /源码/);
console.log(count + 1, '项回放、程序和帧篡改均被拒绝');

if (process.argv.includes('--browser')) {
  await withBrowser(pathToFileURL(join(root, 'studio/dist/index.html')).href, async ctx => {
    const { click, page, messages, upload, save, fill, events, wait, btn } = ctx;
    page.setDefaultTimeout(20000);
    const exported = async title => {
      await click('导出整轮记录');
      const download = page.waitForEvent('download');
      await page.locator('#modal button').filter({ hasText: title }).click();
      return readFile(await (await download).path(), 'utf8');
    };
    for (const [file, cases] of groups) {
      assert.ok(verifyAssembly(await validate(file)));
      await upload(file);
      await click('仅导入草稿');
      const cursor = file === both ? last(file.message.payload.events, 'ECHO').seq - 1 :
        file === fixtures.traffic ? query(file.message.payload.events).seq : 2;
      await fill('事件序号', cursor);
      await click('固定当前轮为基线');
      for (const [label, mutate] of cases) {
        const bad = damage(file, mutate);
        for (const data of [bad, bad.message]) {
          await upload(data);
          await wait('.notice-bar.error');
          assert.equal(await events(), String(cursor), label);
          assert.ok(await btn('已固定基线').isVisible());
          await click('关闭提示');
        }
      }
      assert.deepEqual(JSON.parse(await save()), file.project);
      assert.deepEqual(JSON.parse(await exported('工程与回放')), file);
      assert.equal(await exported('逐包 CSV'), '\uFEFF' + packetsCSV(file.message.payload));
      await click('清除基线');
    }
    await upload(altered);
    await wait('.notice-bar.error');
    assert.match(await page.locator('.notice-bar.error').innerText(), /源码/);
    assert.deepEqual(messages, []);
    console.log('离线双入口拒绝', 2 * count, '次篡改，另拒绝同 ID 改源码，草稿、游标、基线、整轮与 CSV 保留');
  });
}
