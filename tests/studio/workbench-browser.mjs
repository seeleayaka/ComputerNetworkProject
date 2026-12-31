import assert from 'node:assert/strict';

async function wireLan({ click, fill, page }, hosts) {
  await click('批量添加');
  await fill('主机数量', hosts);
  await fill('交换机数量', 1);
  await click('放入画布');
  for (let i = 1; i <= hosts; i++) {
    await click('连接设备 (C)');
    await click('主机 H' + i);
    await click('交换机 S1');
    await page.locator('.port-options button').filter({ hasText: 'p' + i }).click();
  }
}

async function runAndRead({ page, messages, click, btn }, button) {
  const before = messages.length;
  await click(button);
  if (await btn('信任并运行').count()) await click('信任并运行');
  await page.waitForFunction(() => document.querySelector('.seq input') || document.querySelector('[role="alert"]'));
  await page.locator('.notice-bar [data-cursor],.notice-bar.error,.quick-form[aria-busy]').first().waitFor({ state: 'hidden' });
  await page.locator('.quick-form, .navigation .danger').first().waitFor({ state: 'hidden' });
  const sent = messages.slice(before).filter(m => m.type === 'run.start');
  const result = messages.slice(before).find(m => m.type === 'run.completed' || m.type === 'run.error');
  assert.equal(sent.length, 1);
  assert.equal(result?.type, 'run.completed', result?.payload?.message);
  return { input: sent[0].payload.project, events: result.payload.events };
}

async function send(ctx, from, to) {
  const { click, page, label, shot } = ctx;
  await click('主机 ' + from);
  await click('发送数据');
  await click('在图中选');
  await click('主机 ' + to);
  assert.equal(await label('目标设备').inputValue(), to + '/eth0');
  assert.equal(await label('TTL').count(), 0);
  if (from === 'H1') await shot('frame-send');
  const result = await runAndRead(ctx, '立即发送');
  await page.locator('.quick-result').getByText('已交付').waitFor();
  assert.ok(result.input.nodes.every(n => n.ports.every(port => !port.ip)));
  assert.deepEqual(result.input.flows, []);
  assert.deepEqual(result.input.lab.enabled, ['line', 'ethernet', 'bridge']);
  return result;
}

export async function workbenchBrowser(ctx) {
  const { page, click, btn, events, label, messages, shot, resize, wait } = ctx;
  await wait('.connection[aria-label="本机已连接"]');
  assert.equal(await label('最高层').count(), 0);
  assert.equal(await btn('发包').count(), 0);
  await wireLan(ctx, 3);
  await click('主机 H1');
  await click('发送数据');
  await click('在图中选');
  await page.keyboard.press('Escape');
  assert.equal(await label('目标设备').inputValue(), '');
  await click('在图中选');
  await click('主机 H2');
  await click('立即发送');
  await click('取消');
  assert.equal(messages.filter(m => m.type === 'run.start').length, 0);
  await page.locator('.quick-form button').first().click();

  const first = await send(ctx, 'H1', 'H2');
  assert.deepEqual(first.events.find(e => e.kind === 'SWITCH').data.outputs, ['p2', 'p3']);
  assert.ok(first.events.some(e => e.kind === 'DROP' && e.nodeId === 'H3'));
  const seq = await events();
  const runs = () => messages.filter(m => m.type === 'run.start').length;
  await click('追踪此帧');
  await wait('.meter');
  await shot('frame-trace');
  await click('网络工作台');
  assert.equal(await events(), seq);
  assert.equal(await page.locator('#inspector h2').innerText(), 'H1');
  await click('回到初态');
  assert.match(await page.locator('.quick-result').innerText(), /尚未执行/);
  assert.doesNotMatch(await page.locator('.quick-result').innerText(), /已交付|转发到|局部丢弃/);
  await label('事件序号').fill(seq);
  await label('事件序号').press('Enter');
  assert.equal(await events(), seq);
  await click('缩小');
  const zoom = await page.locator('.zoom .percent').innerText();
  await click('NetLab 切换模式');
  await click('教学场景');
  await wait('.school');
  await page.keyboard.press('Escape');
  await click('协议库');
  await click('网络工作台');
  assert.equal(await events(), seq);
  assert.equal(await page.locator('.zoom .percent').innerText(), zoom);
  assert.equal(runs(), 1);
  await send(ctx, 'H2', 'H1');
  const third = await send(ctx, 'H1', 'H2');
  assert.deepEqual(third.events.filter(e => e.kind === 'SWITCH').map(e => e.data.outputs),
    [['p2', 'p3'], ['p1'], ['p2']]);
  assert.deepEqual(third.events.filter(e => e.kind === 'LAB_OUTPUT').map(e => e.nodeId), ['H2', 'H1', 'H2']);
  await click('交换机 S1');
  assert.equal(await page.locator('[data-table=fdb] tbody tr').count(), 2);
  await shot('learned-switch');
  await click('实验编排');
  assert.equal(await page.locator('.step-line').count(), 0, '临时动作不能静默写入编排');
  await click('网络工作台');
  await click('主机 H1');
  await click('加入编排');
  assert.equal(await page.locator('.step-line').count(), 3);
  assert.equal(runs(), 3);
  await shot('three-frame-plan');
  const planned = await runAndRead(ctx, '运行');
  assert.deepEqual(planned.events, third.events);
  assert.equal(runs(), 4);
  await click('实验编排');
  await page.locator('.step-line').first().click();
  await label('调整步骤时刻').press('ArrowRight');
  assert.equal(await label('起点 (ms)').first().inputValue(), '101');
  await click('撤销 (Ctrl+Z)');
  assert.equal(await page.locator('.step-line').count(), 3);
  await resize(390, 844);
  await shot('mobile-plan');
  await click('网络工作台');
  await resize(390, 844);
  await resize(1440, 900);
  console.log('真实服务 · 无 IP 三帧学习、游标回退、教学隔离、临时动作与编排结果一致');
}
