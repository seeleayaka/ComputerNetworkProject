import assert from 'node:assert/strict';

// Recompute a real five-layer run before entering the independent teaching examples.
export async function stepsSuite(ctx, { run, seek, starts, trust }) {
  const { page, btn, click, label, wait, save, events, resize, shot } = ctx;
  const readings = () => page.locator('[data-overview]').evaluateAll(rows => rows.map(row => ({
    layer: row.dataset.overview, seq: Number(row.dataset.latest),
    values: Array.from(row.querySelectorAll('[data-reading]'), el => el.textContent),
    chart: row.querySelector('svg[aria-label]')?.getAttribute('aria-label'),
  })));
  await click('仪表查看');
  await click('回放五层联动记录');
  await wait('[data-overview=line]');
  await click('网络工作台');
  const project = JSON.parse(await save());
  const { settings } = project.project;
  assert.ok(settings.captureInputs && settings.captureBuiltins);
  await trust();
  const result = await run();
  assert.ok(result.captureBuiltins && result.events.length >= 192);
  await click('仪表查看');
  await click('五层同看');
  await seek(156);
  const before = await readings();
  assert.deepEqual(Object.fromEntries(before.map(r => [r.layer, r.seq])),
    { line: 153, link: 154, network: 156, transport: 146, app: 144 });
  assert.ok(before.every(r => r.values.length === 2));
  assert.equal(await page.locator('.overview-row figure svg').count(), 5);
  const wave = page.locator('svg[aria-label^="电平样值"]');
  const sample = await wave.getAttribute('aria-label');
  const time = await label('回放时间').inputValue();
  await shot('unified-live');
  await click('NetLab 切换模式');
  await click('教学实验');
  await page.locator('.school .topic').filter({ hasText: '七路由器双故障' }).click();
  await wait('svg[aria-label="七路由器双故障"]');
  await label('RIP 选路').uncheck();
  await page.keyboard.press('ArrowRight');
  await page.locator('.start-steps').click();
  await page.waitForFunction(() => Number(document.querySelector('.lesson-seek').value) > 0);
  await shot('unified-steps');
  await page.keyboard.press('Escape');
  assert.equal(await events(), '156');
  assert.equal(await label('回放时间').inputValue(), time);
  assert.deepEqual(await readings(), before);
  assert.equal(await wave.getAttribute('aria-label'), sample);
  assert.deepEqual(JSON.parse(await save()), project);
  assert.equal(starts(), 1);

  // Interrupt playback with the lesson overlay. Only the lesson should advance.
  await seek(82);
  await click('播放');
  await btn('暂停').waitFor();
  await click('NetLab 切换模式');
  await click('教学实验');
  const cursor = page.locator('.seq input');
  const frozen = await cursor.inputValue();
  const paused = await readings();
  await resize(390, 844);
  await label('选择实验').selectOption({ label: '分片与重组' });
  await page.locator('.start-steps').click();
  await page.waitForFunction(() => Number(document.querySelector('.lesson-seek').value) > 0);
  await click('返回工作台');
  await resize(1440, 900);
  assert.equal(await events(), frozen);
  assert.deepEqual(await readings(), paused);
  assert.ok(await btn('播放').isVisible());
  const app = page.locator('[data-overview=app] [data-reading=output]');
  await seek(192);
  assert.equal(await app.innerText(), '客户端收到应答 · 192.0.2.7');
  await click('上一步 (←)');
  // The DNS callback has decoded the address at 191. Only 192 confirms delivery.
  assert.equal(await events(), '191');
  assert.equal(await app.innerText(), '192.0.2.7');
  assert.equal(starts(), 1);
  console.log('五层工程实跑、双故障与分片动画、移动端返回、波形与游标保留、单步回退通过');
}
