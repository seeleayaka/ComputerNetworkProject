import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { root, withBrowser } from './helpers.mjs';

await withBrowser(pathToFileURL(join(root, 'studio/dist/index.html')).href, async ({page, click, label, resize, shot}) => {
  await click('示例和回放');
  await click('校园网故障切换');
  const time = label('回放时间');
  await time.evaluate(el => {
    el.value = 6524;
    el.dispatchEvent(new Event('input', {bubbles: true}));
  });
  const original = await time.inputValue();
  assert.equal(original, '6524');
  // Esc should close only the animation, leaving the device and its inspector intact.
  const router = page.locator('[data-node="R1"]');
  await router.press('Enter');
  assert.equal(await router.getAttribute('aria-pressed'), 'true');
  await click('NetLab 切换模式');
  await click('教学场景');
  await page.keyboard.press('Escape');
  assert.equal(await router.getAttribute('aria-pressed'), 'true', '退出动画不应清空工作台的选择');
  assert.equal(await time.inputValue(), original);
  await click('NetLab 切换模式');
  await click('教学场景');
  const topics = page.locator('.school .topic');
  assert.equal(await topics.count(), 10);
  for (let i = 0; i < 10; i++) {
    await topics.nth(i).click();
    const content = page.locator('.lesson-content');
    const seek = label('动画进度');
    const rows = page.locator('.lesson-item');
    assert.ok(await rows.count() > 1);
    if (i === 2) {
      assert.match(await page.innerText('.lesson-note'), /青色底纹/);
      const bits = page.locator('.cl-binary').first();
      assert.equal(await bits.locator('.network').count(), 24);
      assert.equal(await bits.locator('.network').first().evaluate(el => getComputedStyle(el).backgroundColor),
        'rgb(204, 238, 241)');
      await shot('steps-mask');
    }
    for (const detail of [false, true]) {
      await page.locator('.lesson-check input').setChecked(detail);
      assert.equal(await rows.locator('input:checked').count(), detail ? await rows.count() : 0);
      await seek.evaluate(el => {
        for (let j = 0; j <= Number(el.max); j += 500) {
          el.value = j;
          el.dispatchEvent(new Event('input', {bubbles: true}));
        }
      });
      assert.ok((await content.innerText()).trim().length);
    }
  }
  await page.locator('.lesson-item button').filter({hasText:'第一次改道'}).click();
  assert.match(await page.innerText('.lesson-content'), /已断开/);
  assert.ok(await page.locator('.lesson-content [stroke-dasharray="10 7"][stroke="#ba3021"]').count() > 0);
  await shot('steps-failover');
  await label('RIP 选路').uncheck();
  assert.equal(await page.locator('.lesson-item input:not(:checked)').count(), 2);
  await topics.nth(7).click();
  await page.locator('.lesson-title label select').selectOption('1');
  await page.locator('.lesson-item button').last().click();
  assert.match(await page.innerText('.lesson-note'), /600 至 1199/);
  await page.locator('.start-steps').click();
  await page.waitForFunction(() => Number(document.querySelector('.lesson-seek').value) > 0);
  await click('返回工作台');
  assert.equal(await time.inputValue(), original);
  await resize(1280, 720);
  await click('NetLab 切换模式');
  await click('教学场景');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.school').count(), 0);
  assert.equal(await time.inputValue(), original);
});
