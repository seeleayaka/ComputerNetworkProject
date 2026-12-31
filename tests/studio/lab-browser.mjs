// Run against an isolated source server or the exact Windows bundle.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { inputTargetBrowser } from './input-target-browser.mjs';
import { workbenchBrowser, teachingMode, routingAndBatch, vlanAdmission, duplexBrowser } from './workbench-browser.mjs';
import { v2Browser, controlsBrowser, parametersBrowser } from './v2-browser.mjs';
import { courseBrowser } from './course-browser.mjs';
import { topicBrowser } from './topic-browser.mjs';
import { withBrowser, root } from './helpers.mjs';

const port = Number(process.env.STUDIO_TEST_PORT || 59479);
assert.ok(Number.isInteger(port) && port >= 49152 && port <= 65535);
const url = 'http://127.0.0.1:' + port + '/';

async function until(fn, timeout = 18000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await delay(60);
  }
  throw new Error('等待本机实验服务超时');
}

async function ready() {
  try {
    const r = await fetch(url + 'api/v1/health', { signal: AbortSignal.timeout(1000) });
    await r.body?.cancel();
    return r.ok;
  } catch { return false; }
}

async function suite(ctx, mode = 'lab') {
  const { page, btn, click, fill, label, save, shot, messages, resize } = ctx;
  page.on('pageerror', e => console.error('页面异常', e.message));
  await until(() => messages.some(m => m.type === 'session.ready'));
  const run = async () => {
    if (await btn('实验编排').getAttribute('aria-current') === 'page') await click('网络工作台');
    if (await btn('待审阅').count()) {
      await click('待审阅');
      await click('确认信任源码');
    }
    const from = messages.length;
    await click('运行');
    const terminal = () => messages.slice(from).find(m => ['run.completed', 'run.error'].includes(m.type));
    await until(terminal);
    const msg = terminal();
    assert.equal(msg.type, 'run.completed', msg.payload.message);
    await page.waitForFunction(n => document.querySelector('.seq input')?.max === String(n) ||
      document.querySelector('.notice-bar.error'), msg.payload.events.length);
    assert.equal(await page.locator('.notice-bar.error').count(), 0, (await page.locator('.notice-bar').allTextContents()).join(' '));
    return msg.payload;
  };
  if (mode === 'parameters') return parametersBrowser(ctx, run);
  if (mode === 'controls') return controlsBrowser(ctx, run);
  if (mode === 'v2') return v2Browser(ctx, run);
  if (mode === 'duplex') return duplexBrowser(ctx, run);
  if (mode === 'vlan') return vlanAdmission(ctx, run);
  if (mode === 'workbench') return workbenchBrowser(ctx);
  if (mode === 'courses') return courseBrowser(ctx, run);
  if (mode === 'teaching') return teachingMode(ctx);
  if (mode === 'routing') return routingAndBatch(ctx);
  if (mode === 'goals') return inputTargetBrowser(ctx, run);
  if (mode === 'topics') return topicBrowser(ctx, run);
  await click('新建工程');
  await click('批量添加');
  await fill('主机数量', 3);
  await fill('交换机数量', 1);
  await click('放入画布');
  await click('连接设备 (C)');
  for (let i = 1; i <= 3; i++) {
    await click('主机 H' + i);
    await click('交换机 S1');
    await page.locator('.port-options button').filter({ hasText: 'p' + i }).click();
  }
  await click('选择 (V)');
  await click('实验编排');
  await click('选择实验目标');
  await label('最高层').selectOption('link');
  await label('测试目标').selectOption('bridge');
  await fill('截止时间 (ms)', 1000);
  await shot('lab-plan');
  await click('应用目标');
  for (let i = 0; i < 3; i++) {
    await click('添加以太网帧');
    if (i === 1) {
      await label('发送端口').nth(i).selectOption({ index: 1 });
      await label('目标设备').nth(i).selectOption({ index: 2 });
    }
  }
  assert.equal(await label('TTL').count(), 0);
  await click('管理编排');
  await fill('编排名称', '三帧学习');
  await click('保存当前编排');
  await shot('lab-link');
  const baseline = await run();
  assert.equal(baseline.metrics.sent, 0);
  assert.deepEqual(baseline.events.filter(e => e.kind === 'SWITCH').map(e => e.data.outputs),
    [['p2', 'p3'], ['p1'], ['p2']]);
  assert.deepEqual(baseline.events.filter(e => e.kind === 'LAB_OUTPUT').map(e => e.nodeId), ['H2', 'H1', 'H2']);
  assert.ok(!baseline.events.some(e => e.kind === 'PROTOCOL' && e.data.protocol !== 'ethernet'));
  console.log('空白搭网 → 三帧学习', baseline.events.length, '条事件');
  await click('实验编排');
  await click('时序与故障');
  await click('新增动作');
  await label('定时链路').selectOption({ index: 1 });
  await label('触发方式').selectOption('learn');
  await label('触发设备').selectOption('S1');
  await fill('匹配源 MAC', '02:00:00:00:00:02');
  await fill('延时 (ms)', 50);
  const changed = await run();
  const cause = changed.events.find(e => e.kind === 'TRIGGER');
  const cut = changed.events.find(e => e.kind === 'LINK');
  assert.equal(cut.tMs, cause.tMs + 50);
  assert.equal(cut.parentSeq, cause.seq);
  assert.ok(changed.events.some(e => e.data.reason === 'fdb_link_down'));
  assert.equal(changed.events.filter(e => e.kind === 'LAB_OUTPUT').length, 2);
  await click('跳到终点');
  await click('故障与触发记录');
  const evidence = page.locator('#modal .fault-row');
  assert.equal(await evidence.count(), 1);
  assert.ok((await evidence.innerText()).includes('触发 #' + cause.seq));
  assert.ok((await evidence.innerText()).includes('定位 #' + cut.seq));
  await evidence.getByRole('button', { name: /触发 #/ }).click();
  assert.equal(await label('事件序号').inputValue(), String(cause.seq));
  assert.equal(await btn('故障与触发记录').count(), 0);
  console.log('条件断链与表项清除，回放可定位触发与执行', cause.tMs, cut.tMs);
  await click('实验编排');
  await click('实验输入');
  await click('管理编排');
  await click('载入 三帧学习');
  // In a v2 snapshot changes stay on the active plan. Keep a named copy
  // before changing the line settings and deploying a local implementation.
  await click('管理编排');
  await fill('编排名称', '原始交换转发');
  await click('保存当前编排');
  await click('设置实验目标');
  await label('数字线路').check();
  await click('应用目标');
  const coded = await run();
  assert.ok(coded.events.some(e => e.data.protocol === 'line' && e.data.outputs?.raw));
  assert.equal(coded.events.filter(e => e.kind === 'LAB_OUTPUT').length, 3);
  await fill('事件序号', coded.events.length);
  await click('仪表查看');
  assert.deepEqual(await page.locator('[data-layer]').evaluateAll(nodes => nodes.map(n => n.dataset.layer)), ['line', 'link']);
  assert.equal(await btn('跟踪任务').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(await page.locator('[data-overview]').evaluateAll(nodes => nodes.map(n => n.dataset.overview)), ['link', 'line']);
  assert.ok(await page.locator('[data-overview="line"] svg').count());
  const roots = coded.events.filter(e => e.kind === 'LAB_INPUT');
  await label('跟踪输入').selectOption(roots[0].traceId);
  assert.ok((await page.locator('.task-branches').innerText()).includes('已交付'));
  assert.ok((await page.locator('.task-branches').innerText()).includes('目的 MAC 不匹配'));
  const shown = () => page.locator('[data-latest]').evaluateAll(nodes => nodes.map(n => Number(n.dataset.latest)));
  for (const seq of await shown()) assert.equal(coded.events[seq - 1].traceId, roots[0].traceId);
  await page.locator('.task-details summary').click();
  assert.ok(await page.locator('.task-row').count());
  await page.locator('.task-row').last().click();
  await page.locator('.task-details summary').click();
  await click('继续跟随');
  await fill('事件序号', roots[0].seq);
  assert.deepEqual(await shown(), [roots[0].seq]);
  await fill('事件序号', 0);
  assert.deepEqual(await shown(), []);
  await fill('事件序号', coded.events.length);
  assert.equal(await label('跟踪输入').inputValue(), '');
  await shot('lab-coded');
  const choose = async kind => {
    await click('选择读数');
    await label('测量项').selectOption('event');
    await label('事件仪表').selectOption(kind);
    await click('应用');
    const box = page.locator('[data-instrument="' + kind + '"]');
    await box.waitFor();
    assert.ok(await box.locator('figure').count(), kind + ' 没有真实数据 ' + await box.innerText());
  };
  await click('展开物理层');
  await choose('wave');
  await click('跟踪任务');
  await click('展开数据链路层');
  for (const kind of ['bits', 'state', 'sequence']) await choose(kind);
  await shot('lab-sequence');
  assert.equal(messages.filter(m => m.type === 'run.completed').length, 3);
  await resize(1280, 720);
  await resize(1440, 900);
  const saved = JSON.parse(await save());
  assert.equal(saved.project.instruments.link.kind, 'sequence');
  assert.equal(saved.project.instruments.physical.kind, 'wave');
  assert.ok(saved.plans.some(plan => plan.actions.length === 1), '切换编排应保留包含故障的编排');
  const active = saved.plans.find(p => p.name === '三帧学习');
  assert.equal(active.inputs.length, 3);
  assert.equal(active.flows.length, 0);
  console.log('载入编排、选配线路、保存工程已核对');

  // Write a replacement in the library, then apply it only to S1.
  await click('网络工作台');
  await click('协议库');
  await click('单层测试');
  await page.getByRole('dialog').getByRole('button', {name:'交换转发', exact:true}).click();
  await click('复制编辑');
  const code = page.locator('#modal .cm-content');
  await code.press('Control+a');
  await page.keyboard.insertText([
    'class Program:',
    '    def on_frame(self, ingress, frame, ports, fdb, now_ms):',
    '        others = [p for p in ports if p != ingress]',
    '        return {"learn": False, "outputs": others, "reason": "本机禁用学习"}', '',
  ].join('\n'));
  await click('保存新版本');
  const revision = await label('角色版本').inputValue();
  assert.ok(revision && !revision.startsWith('@'));
  await click('结束试用');
  assert.notEqual(await label('角色版本').inputValue(), revision);
  await click('网络工作台');
  await click('交换机 S1');
  if (!await page.locator('aside.inspector').isVisible()) await click('查看属性');
  await click('本机协议');
  await page.locator('[data-group=bridge]').click();
  await page.locator('[data-role=forward] select').selectOption(revision);
  await click('应用到本机');
  const custom = await run();
  const decisions = custom.events.filter(e => e.kind === 'SWITCH');
  assert.deepEqual(decisions.map(e => e.data.outputs), [['p2', 'p3'], ['p1', 'p3'], ['p2', 'p3']]);
  assert.ok(decisions.every(e => e.nodeId === 'S1' && e.data.programId === revision && !e.data.learn));
  assert.equal(custom.events.filter(e => e.kind === 'LAB_OUTPUT').length, 3);
  await fill('事件序号', decisions[2].seq);
  await click('仪表查看');
  await shot('lab-own-bridge');
  await click('网络工作台');
  await click('实验编排');
  await click('实验输入');
  await click('管理编排');
  await click('载入 原始交换转发');
  const restored = await run();
  assert.deepEqual(restored.events, baseline.events);
  console.log('从单层测试编写交换转发版本，仅 S1 使用后由学习改为泛洪，恢复原场景逐事件一致');
}

async function verify() {
  const requested = ['topics', 'goals', 'workbench', 'teaching', 'courses', 'routing', 'vlan', 'duplex', 'v2', 'controls', 'parameters'].filter(name => process.argv.includes('--' + name));
  const suites = requested.length ? requested : process.argv.includes('--running') ? ['lab', 'topics', 'goals'] : ['lab'];
  for (const mode of suites) await withBrowser(url, ctx => suite(ctx, mode));
}

if (process.argv.includes('--running')) await verify();
else {
  if (await ready()) throw new Error('独立测试端口已占用');
  process.env.STUDIO_TEST_PORT = String(port);
  const proc = spawn(process.env.STUDIO_PYTHON || 'python', ['tests/studio/server.py', 'protocols', '--native-port'],
    { cwd: root, stdio: ['pipe', 'inherit', 'inherit'], windowsHide: true });
  const closed = once(proc, 'close');
  try {
    await until(async () => { if (proc.exitCode !== null) throw new Error('启动失败'); return ready(); });
    await verify();
  } finally {
    if (proc.exitCode === null) proc.stdin.end('q');
    await closed;
  }
}
