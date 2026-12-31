import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { courses } from '../../studio/src/course-catalog.js';
import { root, withBrowser } from './helpers.mjs';

await withBrowser(pathToFileURL(join(root, 'studio/dist/index.html')).href, async ({page, click, btn, label, resize, shot, fill}) => {
  if (await btn('实验目录').getAttribute('aria-expanded') !== 'true') await click('实验目录');
  await page.locator('#files-record').getByRole('button', { name: '校园网故障切换', exact: true }).click();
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
  await click('分步动画');
  async function onlyRun() {
    assert.equal(await page.locator('.school .lesson-nav, .school .lesson-mobile, .school .lesson-progress, .school .topic').count(), 0);
    assert.doesNotMatch(await page.locator('.school').textContent(), /教学案例|开始搭建/);
    assert.ok(await btn('返回工作台').isVisible());
    assert.equal(await page.locator('.lesson-stage').evaluate(el => el.getBoundingClientRect().left), 0);
    assert.ok(await page.locator('.lesson-title').evaluate(el => el.scrollWidth <= el.clientWidth));
  }
  await onlyRun();
  assert.equal(await page.locator('.scene-map use').count(), 8);
  assert.equal(await label('跟踪对象').inputValue(), 'packet:packet-13');
  assert.match(await page.locator('.lesson-item.picked').innerText(), /#1040/);
  const count = await page.locator('.lesson-item').count();
  await label('显示协议调用').check();
  assert.ok(await page.locator('.lesson-item').count() > count);
  await label('显示协议调用').uncheck();
  await page.locator('.lesson-item button').filter({hasText:'分片'}).first().click();
  assert.equal(await page.locator('.scene-parts span').count(), 3);
  assert.match(await page.locator('.scene-picture').innerText(), /MTU 620/);
  await page.locator('.lesson-item.picked input').uncheck();
  assert.equal(await page.locator('.scene-parts').count(), 0);
  await page.locator('.lesson-item.picked input').check();
  await page.keyboard.press('Escape');
  assert.equal(await router.getAttribute('aria-pressed'), 'true', '退出动画不应清空工作台的选择');
  assert.equal(await time.inputValue(), original);
  await click('NetLab 切换模式');
  await click('教学实验');
  const topics = page.locator('.school .topic');
  assert.equal(await page.locator('.school .scene-entry, .school .scene-choice').count(), 0);
  assert.equal(await page.locator('select.lesson-mobile option').count(), courses.length);
  assert.doesNotMatch(await page.locator('.school').textContent(), /当前实验|定位到工作台/);
  assert.equal(await topics.count(), courses.length);
  for (const course of courses) {
    await topics.filter({ hasText: course.name }).click();
    const content = page.locator('.lesson-content');
    const seek = label('动画进度');
    const rows = page.locator('.lesson-item');
    assert.ok(await rows.count() > 1);
    if (course.id === 'mask') {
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
  await topics.filter({ hasText: '七路由器双故障' }).click();
  await page.locator('.lesson-item button').filter({hasText:'第一次改道'}).click();
  assert.match(await page.innerText('.lesson-content'), /已断开/);
  assert.ok(await page.locator('.lesson-content [stroke-dasharray="10 7"][stroke="#ba3021"]').count() > 0);
  await shot('steps-failover');
  await label('RIP 选路').uncheck();
  assert.equal(await page.locator('.lesson-item input:not(:checked)').count(), 2);
  await topics.filter({ hasText: '分片与重组' }).click();
  await page.locator('.lesson-title label select').selectOption('1');
  await page.locator('.lesson-item button').last().click();
  assert.match(await page.innerText('.lesson-note'), /600 至 1199/);
  await page.locator('.start-steps').click();
  await page.waitForFunction(() => Number(document.querySelector('.lesson-seek').value) > 0);
  await click('返回工作台');
  assert.equal(await time.inputValue(), original);
  await click('分步动画');
  await label('跟踪对象').selectOption('links');
  await click('定位到工作台');
  assert.equal(await time.inputValue(), '5000');
  await click('新建工程');
  await click('NetLab 切换模式');
  await click('教学实验');
  assert.match(await page.locator('.topic.picked').innerText(), /分片与重组/);
  await resize(390, 844);
  assert.equal(await page.locator('select.lesson-mobile option').count(), courses.length);
  await label('选择课程').selectOption('0');
  assert.match(await page.locator('.lesson-title h2').textContent(), /IPv4/);
  assert.ok(await page.locator('.lesson-item').count() > 0);
  await resize(1280, 720);
  await click('返回工作台');
  if (await btn('实验目录').getAttribute('aria-expanded') !== 'true') await click('实验目录');
  await page.locator('#files-record').getByRole('button', { name: '三主机 · 合成记录', exact: true }).click();
  await resize(1280, 720);
  await click('分步动画');
  assert.equal(await page.locator('.scene-map use').count(), await page.locator('#surface [data-node]').count());
  for (const width of [320, 390, 768]) {
    await resize(width, 844);
    await onlyRun();
    assert.ok((await label('跟踪对象').boundingBox()).height < 45, '小屏跟踪对象保持单行');
  }
  await click('返回工作台');
  await resize(1280, 720);
  assert.equal(await page.locator('.school').count(), 0);
  assert.equal(await time.inputValue(), '0');
  const bottom = await page.locator('[data-node="B"] .ip').boundingBox();
  const handle = await btn('收起底栏').boundingBox();
  assert.ok(bottom.y + bottom.height <= handle.y, '底栏箭头不应挡住主机地址');
  await click('主机 A');
  await click('编辑设备属性');
  await fill('出口 MTU', '900');
  await click('NetLab 切换模式');
  await click('教学实验');
  assert.equal(await topics.count(), courses.length);
  assert.ok(await page.locator('.lesson-item').count() > 0);
  assert.equal(await page.locator('.scene-choice').count(), 0);
  await click('返回工作台');
  await click('回放上次结果');
  await click('分步动画');
  assert.ok(await page.locator('.lesson-item').count() > 0);
  await onlyRun();
  assert.match(await page.locator('.lesson-title h2').innerText(), /上一轮/);
  await page.keyboard.press('Escape');
});
