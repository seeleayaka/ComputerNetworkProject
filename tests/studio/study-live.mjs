import assert from 'node:assert/strict';
import { presets } from '../../studio/src/project.js';

export async function studySuite(ctx, { run, starts, until }) {
  const { page, btn, click, label, fill, upload, save, messages, resize, shot, events } = ctx;
  const file = obj => label('选择方案文件').setInputFiles({ name: 'test.study.json',
    mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(obj)) });
  const evidence = page.locator('.study-reading button');
  const rows = page.locator('.study-results tbody tr');
  const status = page.locator('.study-status');
  const close = () => page.locator('#modal header button').click();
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

  // Re-evaluate the same uncaptured run. A missing reading cannot satisfy != 1.
  await click('实验方案');
  await click('编辑方案');
  await label('规则 1 指标').selectOption('udpAccepted');
  await label('规则 1 设备').selectOption('PC-B');
  await label('规则 1 流').selectOption('data');
  await label('规则 1 条件').selectOption('!=');
  await fill('规则 1 期望', 1);
  await click('判定当前回放');
  await finished();
  assert.equal(await rows.locator('td').nth(1).innerText(), '无样本');
  assert.match(await rows.innerText(), /未采集的内置 UDP/);
  assert.equal(await evidence.count(), 0);
  assert.equal(starts(), first);
  await shot('study-uncaptured');
  await click('编辑方案');
  // The draft only sends one packet, but both derived groups have a second.
  const byCount = {
    format: 'python-lab-study', version: 1, name: '逐组观察第二包',
    sweep: { variable: 'flow.data.count', values: [2, 3] },
    rules: [{ metric: 'delivered', flowId: 'data', ordinal: 2, op: 'observe' }],
  };
  await file(byCount);
  await status.filter({ hasText: '已套用' }).waitFor();
  assert.equal(await label('规则 1 包序号').inputValue(), '2');
  assert.deepEqual(JSON.parse(await save('导出方案')), byCount);
  await fill('变量取值', '1, 3');
  assert.match(await label('规则 1 包序号').locator('option:checked').innerText(), /第 2 包.*超出/);
  await click('开始对照');
  await page.locator('.study-status[role=alert]').waitFor();
  assert.match(await status.innerText(), /第 1 组.*包序号/);
  assert.equal(starts(), first);
  await fill('变量取值', '2, 3');
  await click('开始对照');
  await finished();
  assert.deepEqual(await rows.locator('td:nth-child(2)').allInnerTexts(), ['已观察', '已观察']);
  assert.deepEqual(await rows.locator('.study-reading b').allInnerTexts(), ['1', '1']);
  await click('编辑方案');
  await click('单轮判定');
  await label('规则 1 流').selectOption('');
  await label('规则 1 指标').selectOption('delivered');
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
  const beforeTTL = first + 2;
  assert.equal(starts(), beforeTTL);
  await click('开始对照');
  await finished();
  assert.equal(starts(), beforeTTL + 3);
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
  assert.equal(starts(), beforeTTL + 3);
  let pending;
  const evaluate = '**/api/v1/study/evaluate';
  await page.route(evaluate, route => { pending = route; }, { times: 1 });
  await click('开始对照');
  await until(async () => pending || await page.locator('.study-status[role=alert]').isVisible());
  assert.ok(pending, await status.innerText());
  await click('停止实验');
  await pending.abort().catch(() => {});
  await btn('编辑方案').waitFor();
  assert.match(await status.innerText(), /已停止/);
  assert.equal(starts(), beforeTTL + 4);
  assert.match(await save('导出 Markdown'), /未完成[\s\S]*未运行/);
  await click('编辑方案');
  await click('开始对照');
  await finished();
  assert.equal(starts(), beforeTTL + 7);
  assert.equal(await rows.count(), 3);

  // Send a real TTL=1 replay for the second row. The server must reject it
  // before the client can submit row three or export a second verdict.
  await click('编辑方案');
  await page.route(evaluate, route => {
    const body = route.request().postDataJSON();
    if (body.index === 1) body.message = completed[0];
    return route.continue({ postData: JSON.stringify(body) });
  }, { times: 2 });
  await click('开始对照');
  await page.locator('.study-status[role=alert]').waitFor({ timeout: 30000 });
  assert.match(await status.innerText(), /第 2 .*inputDigest/);
  assert.equal(starts(), beforeTTL + 9);
  assert.equal(await rows.count(), 1);
  const partial = await save('导出 Markdown');
  assert.match(partial, /完成 1 \/ 3 组[\s\S]*未完成[\s\S]*未运行/);
  assert.ok(!partial.includes(completed[0].runId));
  await shot('study-wrong-group');
  await close();
  assert.equal(await events(), '0');
  assert.deepEqual(JSON.parse(await save()), original);

  await click('时序');
  await label('完整记录（含内置处理）').check();
  await click('实验方案');
  await label('规则 1 指标').selectOption('udpAccepted');
  await label('规则 1 设备').selectOption('PC-B');
  await label('规则 1 流').selectOption('data');
  await label('规则 1 条件').selectOption('==');
  await click('添加规则');
  await label('规则 2 指标').selectOption('udpDropped');
  await label('规则 2 设备').selectOption('PC-B');
  await label('规则 2 条件').selectOption('==');
  await fill('规则 2 期望', 0);
  await click('运行并判定');
  await finished();
  assert.deepEqual(await rows.locator('.study-reading b').allInnerTexts(), ['1', '0']);
  assert.equal(await rows.locator('td').nth(1).innerText(), '通过');
  assert.equal(starts(), beforeTTL + 10);
  await close();
  await click('设备');
  await click('全部场景');
  await page.locator('.scenario-list button').filter({ hasText: 'roles-rip.project.json' }).click();
  await click('替换草稿');
  await click('信任并导入');
  await click('实验方案');
  await label('内置方案').selectOption('roles-rip');
  await status.filter({ hasText: '已套用' }).waitFor();
  await click('开始对照');
  await finished();
  assert.deepEqual(await rows.locator('td:nth-child(4) b').allInnerTexts(), ['8', '6']);
  assert.deepEqual(await rows.locator('td:last-child b').allInnerTexts(), ['无样本', '无样本']);
  assert.equal(starts(), beforeTTL + 12);
  console.log('实验方案 · 单轮复判、UDP 采集前后、逐组包序号、TTL 对照与定位、取消后重跑、错组拒绝与草稿恢复、零业务 RIP 通过');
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
  const check = async (count, verdict, passed = count) => {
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
    const summary = (verdict === '已修复' ? '目标配置已恢复' : '目标配置尚未恢复') +
      '，固定判据通过 ' + passed + ' / ' + count + ' 组';
    assert.ok((await page.locator('.study-verdict').innerText()).includes(summary));
    const md = await save('导出 Markdown');
    assert.ok(md.includes('**' + verdict + '**') && md.includes(summary));
    if (verdict === '尚未修复' && passed === count) await shot('study-target-' + count);
    await close();
  };
  await open('dns-reply');
  await check(1, '尚未修复', 0);
  await click('实验方案');
  await label('内置方案').selectOption('roles-dns');
  await page.locator('.study-status').filter({ hasText: '已套用' }).waitFor();
  await fill('规则 3 期望', 0);
  await fill('规则 4 期望', 0);
  await click('运行并判定');
  await page.locator('.study-status').filter({ hasText: '已完成' }).waitFor({ timeout: 30000 });
  assert.equal(await page.locator('.study-results tbody td:nth-child(2)').innerText(), '通过');
  await close();
  await btn('查看核对记录 · 尚未修复').click();
  assert.match(await page.locator('.study-verdict').innerText(), /固定判据通过 0 \/ 1/);
  await close();
  await check(1, '尚未修复', 0);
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
  await set('应答 IPv4', '192.0.2.8');
  assert.equal(await page.locator('.challenge').getByText(/查看核对记录/).count(), 0);
  await check(1, '尚未修复');
  await set('应答 IPv4', '192.0.2.7');
  await set('TTL', 73);
  await click('检查修复');
  await page.getByText(/超出修复范围，请撤销/).waitFor();
  assert.equal(await btn('运行并核对').count(), 0);
  await close();
  await click('撤销 (Ctrl+Z)');
  await check(1, '已修复');
  await click('设备');
  await open('subnet-mask');
  await check(3, '尚未修复', 0);
  await click('主机 PC-A');
  await fill('前缀长度', 23);
  await check(3, '尚未修复');
  await fill('前缀长度', 24);
  await check(3, '已修复');
  await open('second-mtu');
  await check(5, '尚未修复', 3);
  await click('路由器 R3');
  await click('ppp2');
  assert.equal(await label('出口 MTU').inputValue(), '900');
  await fill('出口 MTU', 1500);
  await check(5, '已修复');
  await shot('study-challenge');
  await click('退出挑战');
  assert.equal(await btn('检查修复').count(), 0);
  console.log('故障排查 · 三题初始与修复、普通判据隔离、越界、相似地址与前缀、三级提示和报告复查通过');
}
