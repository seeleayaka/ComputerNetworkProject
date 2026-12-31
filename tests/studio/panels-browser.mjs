import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { root, withBrowser } from './helpers.mjs';

const url = pathToFileURL(join(root, 'studio/dist/index.html')).href;
await withBrowser(url, async ({ page, click, btn, events, resize, shot, wait, label, save, upload }) => {
  const box = selector => page.locator(selector).boundingBox();
  const width = async selector => (await box(selector)).width;
  const name = btn('重命名工程'), field = label('工程名称');
  await page.getByText('未命名工程', { exact: true }).click();
  assert.ok(await field.evaluate(n => n === document.activeElement &&
    n.selectionStart === 0 && n.selectionEnd === n.value.length));
  await field.fill('  交换学习  ');
  await field.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  assert.equal(await field.isVisible(), true);
  await field.press('Enter');
  assert.equal(await name.textContent(), '交换学习');
  await page.keyboard.press('Control+z');
  assert.equal(await name.textContent(), '未命名工程');
  await page.keyboard.press('Control+y');
  await click('重命名工程');
  await field.fill('不保存');
  await field.press('Escape');
  assert.equal(await name.textContent(), '交换学习');
  await click('重命名工程');
  await field.fill('  ');
  await field.press('Tab');
  assert.equal(await name.textContent(), '交换学习');
  await click('重命名工程');
  await field.fill('转发/学习');
  await field.press('Enter');
  assert.equal(await field.isVisible(), true);
  await field.fill('校园交换学习');
  await click('保存');
  const saved = page.waitForEvent('download');
  const data = JSON.parse(await save('保存工程'));
  const filename = (await saved).suggestedFilename();
  assert.equal(filename, '校园交换学习.project.json');
  assert.equal('name' in data, false);
  await click('新建工程');
  await upload(data, filename);
  await click('仅导入草稿');
  assert.equal(await name.textContent(), '校园交换学习');
  await resize(320, 760);
  await click('重命名工程');
  await field.fill('窄屏下的网络实验');
  const snapshot = page.waitForEvent('download');
  await field.press('Control+s');
  assert.equal((await snapshot).suggestedFilename(), '窄屏下的网络实验.snapshot.json');
  await resize(1440, 900);
  await click('新建工程');
  assert.equal(await name.textContent(), '未命名工程');
  console.log('单击工程名、中文选字、取消、撤销、点外确认、保存重开和窄屏快捷保存通过');

  const checkMode = async name => {
    await click('NetLab 切换模式');
    assert.equal(await page.locator('#modes [aria-current]').count(), 1);
    assert.equal(await btn(name).getAttribute('aria-current'), 'true');
    for (const child of ['svg:first-child', 'span']) {
      const columns = await page.locator('#modes button > ' + child)
        .evaluateAll(nodes => nodes.map(el => el.getBoundingClientRect().x));
      assert.equal(columns.length, 2);
      assert.equal(columns[0], columns[1], '切换模式时菜单图标与文字保持对齐');
    }
  };
  await checkMode('自由实验');
  await click('教学场景');
  await btn('动手练习').press('ArrowDown');
  assert.ok(await btn('交换机学习').evaluate(el => el === document.activeElement));
  await page.keyboard.press('End');
  assert.ok(await btn('RIP 路由收敛').evaluate(el => el === document.activeElement));
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#practice-menu').isVisible(), false);
  await click('动手练习');
  for (const w of [320, 760, 1080, 1440]) {
    await resize(w, 900);
    const popup = await box('#practice-menu');
    assert.ok(popup.x >= 0 && popup.x + popup.width <= w && popup.y >= 0 && popup.y + popup.height <= 900);
  }
  await shot('exercise-menu');
  await click('交换机学习');
  await checkMode('教学场景');
  await shot('teaching-menu');
  await click('自由实验');

  await click('示例和回放');
  await click('校园网故障切换');
  await wait('.pieces');
  await page.locator('[data-node="R1"]').press('Enter');
  await click('数据报');
  const seq = await events();
  await click('重命名工程');
  await field.fill('观察丢片');
  await field.press('Enter');
  assert.equal(await events(), seq);
  await page.keyboard.press('Control+z');
  assert.equal(await name.textContent(), '校园网故障切换');
  assert.equal(await events(), seq);
  const drag = async (side, dx) => {
    const { x, y, width, height } = await box(side);
    const start = x + width / 2, center = y + height / 2;
    await page.mouse.move(start, center);
    await page.mouse.down();
    await page.mouse.move(start + dx, center, { steps: 8 });
    await page.mouse.up();
  };
  const left = await width('.left'), right = await width('.inspector');
  await drag('.left-divider', 80);
  await drag('.right-divider', -64);
  assert.equal(await width('.left'), left + 80);
  assert.equal(await width('.inspector'), right + 64);
  await page.locator('.right-divider').press('ArrowLeft');
  assert.equal(await width('.inspector'), right + 80);
  assert.equal(await events(), seq, '分栏键盘调整不可触发回放步进');
  await click('收起左栏');
  assert.equal(await page.locator('.tools-rail').isVisible(), false);
  assert.equal(await page.locator('.left').isVisible(), false);
  assert.equal(await width('.inspector'), right + 80);
  await click('收起右栏');
  assert.equal(await page.locator('.inspector').isVisible(), false);
  assert.equal(await width('#surface'), 1440);
  await click('展开左栏');
  await click('查看属性');
  assert.equal(await width('.left'), left + 80);
  assert.equal(await width('.inspector'), right + 80);
  assert.equal(await page.locator('[data-node="R1"]').getAttribute('aria-pressed'), 'true');
  await resize(820, 780);
  assert.ok((await width('#surface')) >= 252);
  await resize(1440, 900);
  assert.equal(await width('.left'), left + 80);
  assert.equal(await width('.inspector'), right + 80);
  await page.locator('.left-divider').dblclick();
  await page.locator('.right-divider').dblclick();
  assert.equal(await width('.left'), left);
  assert.equal(await width('.inspector'), right);
  await click('收起右栏');

  // Folding the entire panel and hiding only the detail body are distinct.
  const surface = await box('#surface');
  const height = (await box('#replay-drawer')).height;
  const toggle = await box('.replay-fold');
  assert.ok(Math.abs(toggle.x + toggle.width / 2 - surface.x - surface.width / 2) < 1);
  await click('收起底栏');
  for (const selector of ['.player', '.dock-bar', '.dock-body']) assert.equal(await page.locator(selector).isVisible(), false);
  assert.ok((await box('#surface')).height >= surface.height + height - 1);
  await shot('playback-folded');
  await click('展开底栏');
  assert.equal(await btn('数据报').getAttribute('aria-pressed'), 'true');
  assert.equal(await events(), seq);
  await click('收起详情');
  await click('收起底栏');
  await click('展开底栏');
  assert.ok(await box('.player'));
  assert.equal(await page.locator('.dock-body').isVisible(), false);
  await click('展开详情');
  assert.equal(await events(), seq);
  await click('事件记录');
  for (const w of [1440, 1041, 821, 761, 760, 390, 320]) {
    await resize(w, 800);
    await click('收起底栏');
    assert.equal(await page.locator('.player').isVisible(), false);
    await click('展开底栏');
    assert.equal(await btn('事件记录').getAttribute('aria-pressed'), 'true');
    assert.equal(await events(), seq);
  }
  console.log('教学菜单、左右拖动与折叠、底栏整体收起、详情单独收起和游标保留通过');
});
