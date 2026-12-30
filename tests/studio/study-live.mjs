import assert from 'node:assert/strict';
import { presets } from '../../studio/src/project.js';

export async function studySuite(ctx, { run, starts, until }) {
  const { page, btn, click, label, fill, upload, save, messages, resize, shot, events } = ctx;
  const file = obj => label('选择方案文件').setInputFiles({ name: 'test.study.json',
    mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(obj)) });
  const evidence = page.locator('.study-reading button');
  const rows = page.locator('.study-results tbody tr');
  const status = page.locator('.study-status');
  const finished = async () => {
    await until(async () => await btn('编辑方案').isVisible() || await page.locator('.study-status[role=alert]').isVisible());
    assert.match(await status.innerText(), /已完成/);
  };
  await upload(presets.direct);
  await click('信任并导入');
  const original = JSON.parse(await save());
  await run();
  const first = starts();
  await click('实验方案');
  await fill('规则 1 期望', 2);
  await click('判定当前回放');
  await finished();
  assert.match(await rows.innerText(), /未通过/);
  assert.match(await rows.innerText(), /期望 ≥ 2/);
  await evidence.first().click();
  assert.ok(+await events() > 0);
  await click('返回草稿');
  assert.equal(await events(), '0');
  assert.equal(starts(), first);

  await click('实验方案');
  await click('编辑方案');
  await fill('方案名称', '不同 TTL 的逐包判定');
  await click('单变量对照');
  await label('对照变量').selectOption('flow.data.ttl');
  await fill('变量取值', '1，2 64');
  await label('规则 1 条件').selectOption('==');
  await fill('规则 1 期望', '0 1 1');
  await label('规则 1 流').selectOption('data');
  await label('规则 1 包序号').selectOption('1');
  await click('添加规则');
  await label('规则 2 指标').selectOption('meanDelayMs');
  await label('规则 2 条件').selectOption('observe');
  await resize(390, 844);
  await resize(1280, 800);
  await shot('study-edit');
  const plan = JSON.parse(await save('导出方案'));
  assert.deepEqual(plan.sweep, { variable: 'flow.data.ttl', values: [1, 2, 64] });
  assert.deepEqual(plan.rules, [
    { metric: 'delivered', op: '==', flowId: 'data', ordinal: 1, expected: [0, 1, 1] },
    { metric: 'meanDelayMs', op: 'observe' },
  ]);
  await file({ ...plan, code: 'invalid' });
  await page.locator('.study-status[role=alert]').waitFor();
  await file(plan);
  await page.locator('.study-status').filter({ hasText: '已套用' }).waitFor();
  assert.equal(starts(), first);
  await click('开始对照');
  await finished();
  assert.equal(starts(), first + 3);
  assert.equal(await rows.count(), 3);
  assert.deepEqual(await rows.locator('td:nth-child(2)').allInnerTexts(), ['通过', '通过', '通过']);
  const completed = messages.filter(m => m.type === 'run.completed').slice(-3);
  assert.deepEqual(completed.map(m => m.payload.metrics.delivered), [0, 1, 1]);
  assert.equal(new Set(completed.map(m => m.runId)).size, 3);
  await label('绘图指标').selectOption('1');
  const points = page.locator('.study-line circle');
  assert.equal(await points.count(), 2);
  await points.first().focus();
  assert.match(await page.locator('.study-plot output').innerText(), /第 2 组/);
  await resize(390, 844);
  await resize(1280, 800);
  await shot('study-results');
  const report = await save('导出 Markdown');
  for (const { runId, payload } of completed) {
    assert.ok(report.includes(runId));
    assert.ok(payload.inputDigest && report.includes(payload.inputDigest));
    assert.ok(!report.includes(original.programs[0].source));
  }
  const svg = await save('导出黑白图');
  assert.match(svg, /无样本/);
  assert.match(svg, /折线图/);
  assert.match(svg, /已完成 3 \/ 3 组/);
  assert.doesNotMatch(svg, /NaN|undefined|<script/);
  await click('条形图');
  assert.match(await page.locator('.study-bar').first().innerText(), /无样本/);
  assert.match(await save('导出黑白图'), /按运行顺序/);
  const event = rows.nth(1).locator('.study-reading button').first();
  const seq = +(await event.innerText()).match(/#(\d+)/)[1];
  assert.equal(completed[1].payload.events[seq - 1].kind, 'DELIVER');
  await event.click();
  assert.equal(+await events(), seq);
  await page.locator('.event-row.active[data-seq="' + seq + '"]').waitFor();
  await click('返回草稿');
  assert.equal(await events(), '0');
  assert.deepEqual(JSON.parse(await save()), original);
  await click('实验方案');
  await click('编辑方案');
  await label('内置方案').selectOption('direct');
  await page.locator('.study-status').filter({ hasText: '已套用' }).waitFor();
  assert.equal(await label('规则 3 设备').inputValue(), 'PC-A');
  assert.equal(starts(), first + 3);
  let pending;
  await page.route('**/api/v1/study/evaluate', route => { pending = route; });
  await click('开始对照');
  await until(async () => pending || await page.locator('.study-status[role=alert]').isVisible());
  assert.ok(pending, await status.innerText());
  await click('停止实验');
  await pending.abort().catch(() => {});
  await btn('编辑方案').waitFor();
  assert.match(await status.innerText(), /已停止/);
  assert.equal(starts(), first + 4);
  assert.match(await save('导出 Markdown'), /未完成[\s\S]*未运行/);
  console.log('实验方案 · 单轮只读判定、方案导入零执行、TTL 三组实测与无样本、定位同轮事件、恢复草稿通过');
}

export async function challengeSuite(ctx, { starts, until }) {
  const { page, btn, click, label, fill, save, resize, shot } = ctx;
  const open = async id => {
    const count = starts();
    await click('全部场景');
    await page.locator('[data-challenge="' + id + '"]').click();
    await btn('替换草稿').or(btn('信任并导入')).waitFor();
    if (await btn('替换草稿').isVisible()) await click('替换草稿');
    await click('信任并导入');
    await btn('检查修复').waitFor();
    assert.equal(starts(), count);
  };
  const close = () => page.locator('#modal header button').click();
  const check = async (count, verdict) => {
    const before = starts();
    await click('检查修复');
    await btn('运行并核对').waitFor();
    assert.equal(starts(), before);
    assert.equal(await btn('编辑方案').count(), 0);
    assert.equal(await btn('添加规则').count(), 0);
    await click('运行并核对');
    await until(async () => await page.locator('.study-verdict').isVisible() ||
      await page.locator('.study-status[role=alert]').isVisible(), 120000);
    assert.equal(starts(), before + count, await page.locator('.study-status').innerText());
    assert.ok((await page.locator('.study-verdict').innerText()).startsWith(verdict));
    assert.ok((await save('导出 Markdown')).includes('**' + verdict + '**'));
    await close();
  };
  await open('dns-reply');
  await check(1, '尚未修复');
  assert.doesNotMatch(await page.locator('.challenge').innerText(), /参考答案/);
  for (const name of ['提示 1', '提示 2', '查看参考修复']) await click(name);
  assert.match(await page.locator('.challenge').innerText(), /参考答案/);
  await click('收起提示');
  await resize(390, 844);
  await resize(1280, 800);
  await click('发包');
  const first = page.locator('.config[data-flow="0"]');
  const set = async (name, value) => {
    const el = first.getByLabel(name, { exact: true });
    await el.fill(String(value));
    await el.press('Tab');
  };
  await set('应答 IPv4', '192.0.2.7');
  assert.equal(await page.locator('.challenge').getByText(/查看核对记录/).count(), 0);
  await set('TTL', 73);
  await click('检查修复');
  await page.getByText(/超出修复范围，请撤销/).waitFor();
  assert.equal(await btn('运行并核对').count(), 0);
  await close();
  await click('撤销 (Ctrl+Z)');
  await check(1, '已修复');
  await click('设备');
  await open('subnet-mask');
  await click('主机 PC-A');
  await fill('前缀长度', 24);
  await check(3, '已修复');
  await open('second-mtu');
  await click('路由器 R3');
  await click('ppp2');
  assert.equal(await label('出口 MTU').inputValue(), '900');
  await fill('出口 MTU', 1500);
  await check(5, '已修复');
  await shot('study-challenge');
  await click('退出挑战');
  assert.equal(await btn('检查修复').count(), 0);
  console.log('故障排查 · DNS 未修复与越界、三级提示、修复 DNS / 子网掩码 / 下游 MTU、退出挑战通过');
}
