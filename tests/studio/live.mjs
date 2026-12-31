import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { readFile, writeFile } from 'node:fs/promises';
import { root, withBrowser, buildNetwork, buildLan, example } from './helpers.mjs';
import { checkCapture, verifySources } from '../../studio/src/capture.js';
import { switchInput } from '../../studio/src/trace.js';

const existing = process.argv.includes('--running');
const packaged = process.argv.includes('--packaged');
const native = process.argv.includes('--native-port');
const isolated = existing && !native ? null : Number(process.env.STUDIO_TEST_PORT || 0);
if (isolated !== null && isolated !== 0) assert.ok(Number.isInteger(isolated) && isolated >= 49152 && isolated <= 65535);
if (native) assert.ok(isolated, '请设置独立的 STUDIO_TEST_PORT');
if (packaged) assert.ok(native && !existing && process.env.NETLAB_PACK && !process.argv.includes('--synthetic'),
  '解压版测试需要设置 NETLAB_PACK 并指定 --native-port，不能复用已有实例');
const url = 'http://127.0.0.1:' + (native ? isolated : 8792) + '/';
const project = resolve(process.env.STUDIO_LAB_ROOT || root);
const python = process.env.STUDIO_PYTHON || 'python';
const mode = process.argv.includes('--synthetic') ? 'synthetic' : 'protocols';

async function until(predicate, timeout = 20000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await predicate()) return;
    await delay(75);
  }
  throw new Error('等待服务或消息超时');
}

async function available() {
  try {
    const base = isolated ? 'http://127.0.0.1:' + isolated + '/' : url;
    const response = await fetch(base + 'api/v1/health', { signal: AbortSignal.timeout(1500), headers: { Connection: 'close' } });
    await response.body?.cancel();
    return true;
  } catch { return false; }
}

async function suite(ctx) {
  const { page, messages, click, btn, label, text, shot, fill, wait, events, resize, upload, save } = ctx;
  await until(() => messages.some(m => m.type === 'session.ready'));
  const starts = () => messages.filter(m => m.type === 'run.start').length;
  const trust = async () => {
    const before = starts();
    await click('待审阅');
    await click('确认信任源码');
    assert.equal(starts(), before);
  };
  const run = async (expected = 'run.completed', cancel = false) => {
    if (!await btn('运行').count()) await click('网络工作台');
    const index = messages.length;
    await click('运行');
    if (await btn('按原目标运行一次').count()) await click('按原目标运行一次');
    if (cancel) await click('取消');
    const terminal = () => messages.slice(index).find(m => ['run.completed', 'run.error', 'run.cancelled'].includes(m.type));
    await until(terminal);
    const msg = terminal();
    assert.equal(msg.type, expected, msg.payload.message);
    if (msg.type === 'run.completed') {
      await page.waitForFunction(length => document.querySelector('.seq input')?.max === String(length) &&
        !document.querySelector('.notice-bar.error') && document.querySelector('.seq input')?.value === '0',
      msg.payload.events.length);
      const initialMetrics = await page.locator('.metrics [data-metric]').allTextContents();
      assert.ok(initialMetrics.length > 0 && initialMetrics.every(value => value === '0'),
        '初始计数应全部为零，包括只观察协议和无业务的实验');
      const m = msg.payload.metrics;
      console.log(msg.payload.build, msg.payload.events.length, '条事件', m.sent, m.delivered, m.lost, m.fragments);
    }
    return msg.payload;
  };
  const binding = async () => {
    if (!await label('绑定版本').isVisible()) await page.getByText('设备程序绑定', { exact: true }).click();
  };
  const compareLast = async () => {
    await save('保存实验记录');
    await click('仪表查看');
    await click('实验记录');
    for (const row of (await page.locator('.record-row input:checked').all()).reverse()) await row.uncheck();
    await label('选择记录 2').check();
    await label('选择记录 1').check();
    await click('对比');
    await click('交换左右');
  };
  const open = async key => {
    const before = starts();
    await click('网络工作台');
    if (await btn('实验目录').getAttribute('aria-expanded') !== 'true') await click('实验目录');
    if (await btn('网络快照').getAttribute('aria-expanded') !== 'true') await click('网络快照');
    await label('搜索实验目录').fill(key + '.project.json');
    await page.locator('#files-snapshot [title="' + key + '.project.json"]').click();
    await btn('替换草稿').or(btn('信任并导入')).waitFor();
    if (await page.getByRole('dialog', { name: '替换未保存的草稿？' }).count()) await click('替换草稿');
    await click('信任并导入');
    assert.equal(starts(), before);
  };
  const seek = async n => {
    await fill('事件序号', n);
    assert.equal(await events(), String(n));
  };
  const atEnd = async () => {
    await click('跳到终点');
    await page.waitForFunction(() => document.querySelector('.seq input').value === document.querySelector('.seq input').max);
  };
  const evidence = {};
  const cleanShot = async name => {
    await page.locator('#toast.show').waitFor({ state: 'hidden', timeout: 8000 });
    await page.mouse.move(0, 0);
    await shot(name);
    const msg = messages.findLast(m => m.type === 'run.completed');
    const seq = await label('事件序号').count() ? Number(await events()) : null;
    const step = msg.payload.events[seq - 1];
    evidence[name] = { runId: msg.runId, seq, tMs: step?.tMs, kind: step?.kind };
  };

  if (process.argv.includes('--team-files')) {
    assert.ok(!existing && native && mode === 'protocols');
    const { teamFiles } = await import('./team/fixtures.mjs');
    return teamFiles(ctx, { run, seek, until, atEnd, starts, trust });
  }
  if (process.argv.includes('--catalog')) {
    const { catalogSuite } = await import('./directory-live.mjs');
    return catalogSuite(ctx, { starts, run, open, trust });
  }
  if (process.argv.includes('--persistence')) {
    const { persistenceSuite } = await import('./persistence-live.mjs');
    return persistenceSuite(ctx, { starts, run });
  }
  if (process.argv.includes('--files')) {
    const { directorySuite } = await import('./directory-live.mjs');
    return directorySuite(ctx, { starts, run });
  }
  if (process.argv.includes('--extensions')) {
    const { extensionSuite } = await import('./extensions-live.mjs');
    return extensionSuite(ctx, { run, seek, until, atEnd, starts, trust });
  }
  if (process.argv.includes('--steps')) {
    const { stepsSuite } = await import('./steps-live.mjs');
    return stepsSuite(ctx, { run, seek, starts, trust });
  }
  if (process.argv.includes('--study')) {
    const { studySuite } = await import('./study-live.mjs');
    return studySuite(ctx, { run, starts, until });
  }
  if (process.argv.includes('--challenges')) {
    const { challengeSuite } = await import('./study-live.mjs');
    return challengeSuite(ctx, { starts, until });
  }
  if (process.argv.includes('--chain')) {
    const { chainSuite } = await import('./chain-live.mjs');
    return chainSuite(ctx, { run, seek, until });
  }
  if (process.argv.includes('--devices')) {
    const { devicesSuite } = await import('./devices-live.mjs');
    return devicesSuite(ctx, { run, seek, until, atEnd, starts });
  }
  if (process.argv.includes('--peers') || process.argv.includes('--services')) {
    const { peerSuite, serviceSuite } = await import('./peers-live.mjs');
    const test = process.argv.includes('--peers') ? peerSuite : serviceSuite;
    return test(ctx, { run, seek, until, atEnd, starts });
  }
  if (process.argv.includes('--capture')) {
    const { captureSuite } = await import('./capture-live.mjs');
    return captureSuite(ctx, { run, seek, until });
  }
  if (process.argv.includes('--traffic')) {
    const { trafficSuite } = await import('./traffic-live.mjs');
    return trafficSuite(ctx, { starts, run, atEnd, seek, open, compareLast });
  }
  if (process.argv.includes('--contrasts')) {
    assert.equal(mode, 'protocols');
    const { contrastSuite } = await import('./contrast-live.mjs');
    return contrastSuite(ctx, { starts, trust, run, atEnd, cleanShot, evidence });
  }
  if (process.argv.includes('--guards')) {
    assert.equal(mode, 'protocols');
    const { guardSuite } = await import('./guard-live.mjs');
    return guardSuite(ctx, { starts, run, atEnd });
  }

  if (process.argv.includes('--library') || process.argv.includes('--library-failures')) {
    assert.equal(mode, 'protocols');
    const { librarySuite } = await import('./library-live.mjs');
    return librarySuite(ctx, { until, trust, run, open, seek, atEnd, cleanShot, evidence, compareLast });
  }

  if (process.argv.includes('--failures')) {
    assert.equal(mode, 'protocols');
    // Close only this test page's real socket, without stopping the service.
    await page.addInitScript(() => {
      const Native = window.WebSocket;
      window.WebSocket = class extends Native {
        constructor(...args) {
          super(...args);
          window.addEventListener('cut-test-session', () => this.close(), { once: true });
        }
      };
    });
    const before = messages.length;
    await page.reload();
    await until(() => messages.slice(before).some(m => m.type === 'session.ready'));
    await open('lan3');
    const good = await run();
    await seek(6);
    const program = async body => {
      await click('交换机 S1');
      await binding();
      await click('仅修改本设备');
      await wait('#modal .cm-content');
      await page.locator('.cm-content').press('Control+a');
      await page.keyboard.insertText('class Program:\n    def on_frame(self, ingress, frame, ports, fdb, now_ms):\n        ' + body + '\n');
      await click('保存新版本');
      await click('应用到所选设备');
      await trust();
    };
    for (const [body, code] of [['return (]', 'PROGRAM_SYNTAX'], ['raise ValueError("demo")', 'PROGRAM_RUNTIME']]) {
      await program(body);
      const err = await run('run.error');
      assert.equal(err.code, code);
      assert.equal(err.nodeId, 'S1');
      assert.equal(err.line, 3);
      await wait('#modal .cm-content');
      assert.match(await page.locator('#modal .notice').innerText(), /第 3 行/);
      await click('取消');
      assert.equal(await events(), '6');
    }
    await program('import time\n        time.sleep(18)');
    await run('run.cancelled', true);
    const index = messages.length;
    await click('运行');
    if (await btn('按原目标运行一次').count()) await click('按原目标运行一次');
    await until(() => messages.slice(index).some(m => m.type === 'run.accepted'));
    await page.evaluate(() => window.dispatchEvent(new Event('cut-test-session')));
    await page.locator('.notice-bar.error').getByText(/状态未知/).waitFor();
    assert.ok(await btn('运行').isDisabled());
    const count = starts();
    await until(() => page.evaluate(async () => (await (await fetch('/api/v1/health')).json()).status === 'ready'));
    await page.getByRole('status', { name: '本机已连接' }).waitFor();
    assert.equal(starts(), count);
    assert.equal(await events(), '6');
    const timeout = await run('run.error');
    assert.equal(timeout.code, 'TIMEOUT');
    assert.equal(await events(), '6');
    await click('回放上次结果');
    await binding();
    assert.equal(await label('绑定版本').inputValue(), 'bridge-v1');
    assert.ok(await label('绑定版本').isDisabled());
    await click('返回草稿');
    await click('交换机 S1');
    await binding();
    await label('绑定版本').selectOption('bridge-v1');
    await trust();
    const restored = await run();
    const project = messages.findLast(m => m.type === 'run.start').payload.project;
    // The three unused edits remain in the saved project and its source inventory.
    checkCapture(project, restored);
    await verifySources(project, restored);
    assert.notEqual(restored.inputDigest, good.inputDigest);
    assert.equal(restored.sourceDigests['bridge-v1'], good.sourceDigests['bridge-v1']);
    assert.equal(Object.keys(restored.sourceDigests).length, Object.keys(good.sourceDigests).length + 3);
    const results = ({ inputDigest, sourceDigests, ...payload }) => payload;
    assert.deepEqual(results(restored), results(good));
    console.log('P0-11 实际语法及回调错误定位、取消、断线与重连、超时和重跑恢复通过');
    return;
  }

  if (mode === 'synthetic') {
    // This fixture server only accepts the original, unmodified D1 documents.
    await upload(await example('lan3.project'));
    await click('信任并导入');
    await run('run.cancelled', true);
    await run();
    await seek(6);
    await upload(await example('script.project'));
    await click('信任并导入');
    const error = await run('run.error');
    assert.equal(error.line, 4);
    await wait('#modal .cm-content');
    assert.match(await page.locator('#modal .notice').innerText(), /第 4 行/);
    await click('取消');
    await upload(await example('invalid-port.project'));
    await click('仅导入草稿');
    assert.ok(await btn('运行').isDisabled());
    assert.match(await page.locator('.error-strip').innerText(), /eth9/);
    console.log('D1 WebSocket 取消、完成、脚本定位和非法端口提示通过');
    return;
  }

  if (!process.argv.includes('--scenes-only')) {
    await buildNetwork(ctx);
    await click('检查');
    await text('工程预检通过').waitFor();
    assert.match(await page.locator('#modal').innerText(), /192.168.30.4/);
    await page.locator('#modal footer button').click();
    await trust();
    const built = await run();
    assert.deepEqual(built.metrics.packets[0].path, ['H1', 'S1', 'S2', 'H4']);
    assert.equal(built.metrics.delivered, 1);
    await atEnd();
    await cleanShot('built');
    await buildLan(ctx);
    await click('网络工作台');
    await trust();
  } else {
    await open('lan3');
  }

  const learn = await run();
  const verifyUdp = (r, flood) => {
    const trace = r.events.filter(e => e.traceId === r.metrics.packets[1].traceId);
    const tx = trace.filter(e => e.kind === 'TX' && e.data.frameHex.slice(24, 28) === '0800' &&
      e.data.frameHex.slice(46, 48) === '11');
    const frames = new Set(tx.map(e => e.data.frameId));
    const rx = trace.filter(e => e.kind === 'RX' && frames.has(e.data.frameId));
    const decision = trace.find(e => e.kind === 'SWITCH' && tx.includes(switchInput(r.events, e)));
    assert.ok(decision, '沿解码事件反查实际到达交换机的 UDP 帧');
    assert.deepEqual(decision.data.outputs, flood ? ['p2', 'p3'] : ['p2']);
    assert.equal(rx.filter(e => e.nodeId === 'C').length, flood ? 1 : 0);
    assert.deepEqual(trace.filter(e => e.kind === 'DELIVER').map(e => e.nodeId), ['B']);
    assert.ok(tx.every(e => e.data.frameHex.slice(0, 12) === r.initial.nodes.B.ports.eth0.mac.replaceAll(':', '')));
    return decision.seq;
  };
  await seek(verifyUdp(learn, false));
  await save('保存实验记录');
  await click('查看属性');
  await binding();
  await click('仅修改本设备');
  await wait('#modal .cm-content');
  const flood = JSON.parse(await readFile(join(root, 'studio/examples/flood.json'), 'utf8'));
  await page.locator('.cm-content').press('Control+a');
  await page.keyboard.insertText(flood.source);
  await cleanShot('edit');
  await click('保存新版本');
  await click('应用到所选设备');
  await trust();
  const altered = await run();
  verifyUdp(altered, true);
  await compareLast();
  await label('比较原报').selectOption({ index: 1 });
  assert.match(await page.locator('.comparison').innerText(), /p2、p3/);
  await cleanShot('switch-compare');
  await click('网络工作台');
  await save();
  await open('lan3');
  verifyUdp(await run(), false);
  await open('lan3-flood');
  verifyUdp(await run(), true);
  await open('direct');
  const direct = await run();
  assert.equal(direct.metrics.delivered, 1);
  await click('实验编排');
  await click('实验输入');
  await click('选择实验目标');
  await click('应用目标');
  await fill('TTL', 1);
  const ttl = await run();
  assert.ok(ttl.events.some(e => e.kind === 'ICMP' && e.data.type === 11 && e.data.code === 0));
  await click('实验编排');
  await fill('TTL', 64);
  await click('网络工作台');
  await click('主机 PC-A');
  await fill('前缀长度', 16);
  const mask = await run();
  assert.equal(mask.metrics.packets[0].reason, 'arp_timeout');
  await save();

  await open('campus');
  const campus = await run();
  const counts = r => ['sent', 'delivered', 'lost', 'fragments'].map(k => r.metrics[k]);
  assert.deepEqual(counts(campus), [30, 28, 2, 30]);
  const route = campus.events.find(e => e.kind === 'ROUTE' && e.nodeId === 'R1' &&
    e.data.after?.prefix === '192.168.20.0/24' && e.data.after.metric === 4);
  const target = '192.168.20.0/24';
  assert.equal(campus.initial.nodes.R1.routes.find(row => row.prefix === target).metric, 2);
  const updates = campus.events.filter(e => e.kind === 'ROUTE' && e.nodeId === 'R1' &&
    e.data.prefix === target && e.data.before?.metric !== e.data.after?.metric);
  assert.deepEqual(updates.map(e => [e.tMs, e.data.after.metric]), [[5000, 16], [6053, 4], [11053, 2]]);
  const delivered = campus.metrics.packets.find(p => p.fragments > 0 && p.status === 'delivered');
  const chain = campus.events.filter(e => e.traceId === delivered.traceId);
  const split = chain.find(e => e.kind === 'SPLIT');
  const merged = chain.find(e => e.kind === 'REASSEMBLED');
  assert.deepEqual(split.data.headersOut.map(h => h.offset), [0, 75, 150]);
  assert.deepEqual(merged.data.ranges, [[0, 600], [600, 1200], [1200, 1480]]);
  const before = starts();
  await seek(route.seq);
  await click('设备详情');
  await cleanShot('reroute');
  const routeText = async () => page.locator('[data-table=routes]').innerText();
  assert.match(await routeText(), /10.0.12.2/);
  await click('上一步 (←)');
  assert.equal(await events(), String(route.seq - 1));
  assert.match(await routeText(), /16/);
  await click('逐包记录');
  assert.match(await page.locator('#modal').innerText(), /待决/);
  assert.doesNotMatch(await page.locator('#modal').innerText(), /no_route/);
  await click('关闭窗口');
  await click('下一步 (→)');
  await resize(1366, 768);
  await seek(split.seq);
  await click('数据报');
  await cleanShot('split-topology');
  await click('协议详情');
  await page.getByText('第 2 片 · 620 B').click();
  assert.match(await page.locator('#protocol').innerText(), /BAC4/);
  await cleanShot('split-laptop');
  await resize(1600, 1000);
  await click('收起详情');
  await cleanShot('split');
  await seek(merged.seq);
  assert.match(await page.locator('#protocol').innerText(), /1480/);
  assert.match(await page.locator('.receipts').innerText(), /已完成/);
  await click('上一步 (←)');
  assert.doesNotMatch(await page.locator('.receipts').innerText(), /已完成/);
  assert.equal(await page.locator('.ranges div').count(), 3);
  // Line and link decoding may separate the final receipt from reassembly.
  const lastReceipt = chain.findLast(e => e.kind === 'RX' && e.nodeId === merged.nodeId && e.seq < merged.seq);
  await seek(lastReceipt.seq);
  assert.equal(await page.locator('.ranges div').count(), 3);
  await click('上一步 (←)');
  assert.equal(await page.locator('.ranges div').count(), 2);
  await seek(merged.seq);
  await cleanShot('reassembled');
  await click('展开详情');
  await atEnd();
  assert.equal(await page.locator('[data-metric=delivered]').innerText(), '28');
  assert.equal(starts(), before);
  await click('逐包记录');
  assert.match(await page.locator('#modal').innerText(), /no_route/);
  assert.equal(await page.locator('#modal tbody tr').count(), 30);
  const outlets = page.getByRole('button', { name: 'IPv4 出口流量 · 14 个出口', exact: true });
  await outlets.click();
  assert.equal(await page.locator('#modal table').filter({ hasText: '其中分片' }).locator('tbody tr').count(), 14);
  await outlets.click();
  assert.equal(await page.locator('#modal tbody tr').count(), 30);
  await cleanShot('packets');
  await click('关闭窗口');
  await save('保存实验记录');
  await seek(split.seq);
  await page.getByText('第 2 片 · 620 B').click();
  await click('下一轮丢弃第 2 片');
  const missing = await run();
  assert.ok(missing.events.some(e => e.kind === 'WIRE_DROP' && e.data.reason === 'injected'));
  assert.ok(missing.events.some(e => e.kind === 'DROP' && e.data.reason === 'reassembly_timeout'));
  assert.equal(missing.metrics.delivered, 27);
  const expired = missing.events.find(e => e.kind === 'DROP' && e.data.reason === 'reassembly_timeout');
  await seek(expired.seq);
  await click('协议详情');
  assert.match(await page.locator('.receipts').innerText(), /\[600, 1200\)/);
  assert.match(await page.locator('.receipts').innerText(), /已超时/);
  await cleanShot('missing');
  await click('网络工作台');
  await click('实验编排');
  await click('时序与故障');
  await click('清除条件');
  await click('网络工作台');
  await click('路由器 R2');
  await click('ppp23');
  await fill('出口 MTU', 1500);
  assert.deepEqual(counts(await run()), [30, 28, 2, 0]);
  await click('查看属性');
  await fill('出口 MTU', 620);
  await click('实验编排');
  await click('实验输入');
  await click('选择实验目标');
  await click('应用目标');
  const configured = await run();
  assert.deepEqual(configured.metrics, campus.metrics);
  await click('实验编排');
  await click('实验输入');
  await label('DF').check();
  const df = await run();
  assert.deepEqual(counts(df), [30, 18, 12, 0]);
  assert.ok(df.events.some(e => e.kind === 'ICMP' && e.data.type === 3 && e.data.code === 4));
  await click('实验编排');
  await label('DF').uncheck();
  await click('网络工作台');
  await click('路由器 R1');
  await binding();
  await click('仅修改本设备');
  await wait('#modal .cm-content');
  const preset = JSON.parse(await readFile(join(root, 'studio/examples/campus.project.json'), 'utf8'));
  const reject = preset.programs.find(p => p.id === 'reject-v1').source;
  await page.locator('.cm-content').press('Control+a');
  await page.keyboard.insertText(reject);
  await page.locator('.cm-content').press('Control+Home');
  await cleanShot('rip-edit');
  await click('保存新版本');
  const staged = JSON.parse(await save());
  assert.ok(staged.project.nodes.filter(n => n.type === 'router').every(n => n.bindings.rip === 'rip-v1'));
  await click('测试新版本');
  const testIndex = messages.length;
  await click('试运行');
  await click('确认信任源码');
  await click('试运行');
  await until(() => messages.slice(testIndex).some(m => m.type === 'protocol.completed'));
  assert.deepEqual(JSON.parse(await save()), staged);
  await click('网络工作台');
  await click('应用到所选设备');
  await trust();
  const edited = await run();
  assert.deepEqual(counts(edited), [30, 18, 12, 0]);
  const project = messages.findLast(m => m.type === 'run.start').payload.project;
  const routers = project.nodes.filter(n => n.type === 'router');
  assert.ok(routers.every(n => n.id === 'R1' ? n.bindings.rip.startsWith('rip-edit-') : n.bindings.rip === 'rip-v1'));
  const declined = edited.events.find(e => e.kind === 'RIP_RX' && e.nodeId === 'R1' && e.tMs === route.tMs &&
    e.data.entries.some(item => item.prefix === target && item.reason === '实验拒绝备用通告' && item.action === 'ignore'));
  await seek(declined.seq);
  await click('协议详情');
  assert.match(await page.locator('#protocol').innerText(), /实验拒绝备用通告/);
  await cleanShot('rip-reject');
  await click('网络工作台');
  await click('撤销 (Ctrl+Z)');
  await click('撤销 (Ctrl+Z)');
  await trust();
  await click('查看属性');
  await binding();
  await label('绑定版本').selectOption('reject-v1');
  await trust();
  const rejected = await run();
  assert.deepEqual(counts(rejected), [30, 18, 12, 0]);
  await compareLast();
  await label('比较原报').selectOption({ index: delivered.ordinal - 1 });
  await cleanShot('compare');
  await click('网络工作台');
  await click('查看属性');
  await binding();
  await label('绑定版本').selectOption('rip-v1');
  await trust();
  assert.deepEqual(await run(), configured);
  const archive = JSON.parse(await save('保存实验记录'));
  assert.equal(archive.message.payload.metrics.packets.length, 30);
  await save();
  await open('campus-reject');
  assert.deepEqual(counts(await run()), [30, 18, 12, 0]);
  await open('direct');
  await click('主机 PC-A');
  await fill('出口 MTU', 620);
  const host = await run();
  assert.deepEqual(counts(host), [1, 1, 0, 3]);
  assert.ok(host.events.some(e => e.kind === 'SPLIT' && e.nodeId === 'PC-A'));
  await click('查看属性');
  await fill('出口 MTU', 1500);
  await click('路由器 R1');
  await click('lan2');
  await fill('出口 MTU', 620);
  const cold = await run();
  assert.equal(cold.metrics.delivered, 1);
  await seek(cold.events.find(e => e.kind === 'SPLIT').seq);
  await click('协议详情');
  await page.getByText('第 2 片 · 620 B').click();
  await click('下一轮丢弃第 2 片');
  assert.deepEqual(counts(await run()), [1, 0, 1, 3]);
  await click('路由器 R1');
  await click('lan2');
  await fill('出口 MTU', 1500);
  const missed = await run();
  assert.match(missed.warnings.join(' '), /未命中/);
  await page.locator('.notice-bar').getByText(/未命中/).waitFor();
  await click('实验编排');
  await click('时序与故障');
  await click('清除条件');
  await click('网络工作台');
  await save();
  await writeFile(join(root, 'studio/build/screenshots/index.json'), JSON.stringify(evidence, null, 2) + '\n');
  console.log('三主机与泛洪、掩码、TTL、选路回退、MTU、DF、缺片、RIP 拒收与恢复均通过');
}

if (existing) {
  await withBrowser(url, suite);
} else {
  if (await available()) throw new Error((isolated || 8792) + ' 已占用。请先核对本机服务，勿中断他人实验。');
  const options = { cwd: project, stdio: ['pipe', 'inherit', 'inherit'], windowsHide: true };
  let proc;
  if (packaged) {
    const cwd = resolve(process.env.NETLAB_PACK);
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      !/^(python.*|conda.*|venv|virtual_env|path|studio_python)$/i.test(key)));
    env.Path = join(process.env.SystemRoot, 'System32');
    proc = spawn(join(cwd, 'NetworkLab.exe'), ['serve', '--stack', 'protocols', '--trusted-local',
      '--port', String(isolated)], { ...options, cwd, env });
  } else {
    proc = spawn(python, [join(root, 'tests/studio/server.py'), mode, ...(native ? ['--native-port'] : [])], options);
  }
  const closed = once(proc, 'close');
  try {
    await until(async () => {
      if (proc.exitCode !== null) throw new Error('请核对 Python 环境和集成目录');
      return available();
    }, 45000);
    await withBrowser(url, suite, native ? null : isolated);
  } finally {
    if (packaged) proc.kill();
    else proc.stdin.end('q');
    await closed;
  }
}
