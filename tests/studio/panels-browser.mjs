import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { root, withBrowser } from './helpers.mjs';

const url = pathToFileURL(join(root, 'studio/dist/index.html')).href;
await withBrowser(url, async ({ page, click, btn, events, resize, shot, wait, label, save, upload }) => {
  const box = selector => page.locator(selector).boundingBox();
  const width = async selector => (await box(selector)).width;
  const name = btn('重命名工程'), field = label('工程名称');
  for (const width of [1920, 1464, 1366, 1280, 1024, 900, 768, 590, 390, 320]) {
    await resize(width, 840);
    const tabs = await box('.page-links'), graph = await box('#surface');
    assert.ok(width - tabs.x - tabs.width <= 17, '四个页面入口靠右');
    assert.equal(await page.locator('.navigation .edit-actions, .navigation .zoom').count(), 0);
    assert.equal(await page.locator('.canvas-controls .zoom button:visible').count(), 4);
    const select = await box('.tools'), actions = await box('.action-strip'), run = await box('.edit-actions .run');
    assert.ok(run.x + run.width <= graph.x + graph.width && graph.x + graph.width - run.x - run.width <= 28);
    for (const b of [select, actions, run]) {
      assert.ok(b.y >= tabs.y + tabs.height && b.y + b.height <= graph.y && b.x >= graph.x);
    }
    assert.ok(select.x + select.width <= actions.x || select.y + select.height <= actions.y);
    if (width >= 1024) assert.ok(Math.abs(select.y - actions.y) < 2);
  }
  await resize(1440, 900);
  await click('选择实验目标');
  await label('最高层').selectOption('physical');
  assert.match(await label('测试目标').locator('option:checked').innerText(), /数字线路/);
  assert.ok((await label('测试目标').boundingBox()).height <= (await label('最高层').boundingBox()).height + 1);
  await click('取消');
  const titleBox = await name.boundingBox();
  await page.getByText('未命名工程', { exact: true }).click();
  const inputBox = await field.boundingBox();
  assert.ok(Math.abs(titleBox.x - inputBox.x) < 1 && Math.abs(titleBox.y - inputBox.y) < 1);
  assert.ok(Math.abs(inputBox.width - titleBox.width) < 5, '改名框应贴合标题长度');
  assert.equal(await field.evaluate(el => getComputedStyle(el).outlineStyle), 'none');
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
  const data = JSON.parse(await save('保存网络拓扑'));
  const filename = (await saved).suggestedFilename();
  assert.equal(filename, '校园交换学习.project.json');
  assert.equal('name' in data, false);
  await click('新建工程');
  await upload(data, filename);
  await click('仅导入草稿');
  assert.equal(await name.textContent(), '校园交换学习');
  const center = rect => rect.x + rect.width / 2;
  await resize(320, 760);
  assert.ok(Math.abs(center(await box('.brand-home > svg:first-child')) - center(await btn('设备库').boundingBox())) < 1);
  await click('重命名工程');
  await field.fill('窄屏下的网络实验');
  const snapshot = page.waitForEvent('download');
  await field.press('Control+s');
  assert.equal((await snapshot).suggestedFilename(), '窄屏下的网络实验.snapshot.json');
  await resize(1440, 900);
  await click('协议库');
  await click('换用测试网络');
  await click('两主机直连');
  assert.equal(await name.textContent(), '窄屏下的网络实验', '切换拓扑应保留自定义工程名');
  await click('撤销 (Ctrl+Z)');
  assert.equal(await name.textContent(), '窄屏下的网络实验');
  await click('新建工程');
  assert.equal(await name.textContent(), '未命名工程');
  console.log('单击工程名、中文选字、取消、撤销、点外确认、保存重开和窄屏快捷保存通过');

  await click('收起左栏');
  await shot('left-rail-only');
  await click('对象列表');
  assert.equal(await btn('对象列表').getAttribute('aria-expanded'), 'true');
  await click('对象列表');
  assert.equal(await page.locator('.left').isVisible(), false);
  await click('展开左栏');
  assert.equal(await btn('对象列表').getAttribute('aria-expanded'), 'true');
  await click('设备库');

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
  await click('教学实验');
  await page.locator('.topic').filter({ hasText: '交换机学习' }).click();
  assert.equal(await btn('开始搭建').isDisabled(), true);
  await page.locator('.lesson-item button').last().click();
  assert.equal(await btn('开始搭建').isDisabled(), true, '拖到末尾不能替代中间步骤');
  await click('看第 2 步');
  await click('看第 3 步');
  for (const w of [320, 760, 1080, 1440]) {
    await resize(w, 900);
    await btn('开始搭建').scrollIntoViewIfNeeded();
    const entry = await btn('开始搭建').boundingBox();
    assert.ok(entry.x >= 0 && entry.x + entry.width <= w);
  }
  await shot('lesson-to-practice');
  await click('开始搭建');
  assert.equal(await page.locator('#surface [data-node]').count(), 0);
  assert.equal(await page.locator('[aria-current=step]').getAttribute('data-step'), 'place');
  await click('重看原理');
  assert.match(await page.locator('.lesson-caption').innerText(), /H2 向 H1 发帧/);
  await click('继续练习');
  await checkMode('教学实验');
  await shot('teaching-menu');
  await click('自由实验');

  if (await btn('实验目录').getAttribute('aria-expanded') !== 'true') await click('实验目录');
  await page.locator('#files-record').getByRole('button', { name: '校园网故障切换', exact: true }).click();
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
  const rail = await box('.tools-rail'), status = await box('.rail-status');
  const fold = await btn('收起左栏').boundingBox();
  const folder = await btn('实验目录').boundingBox();
  assert.ok(fold.y > folder.y + folder.height && Math.abs(center(fold) - center(folder)) < 1);
  assert.ok(Math.abs(center(fold) - center(await box('.brand-home > svg:first-child'))) < 1);
  await click('收起左栏');
  const unfold = await btn('展开左栏').boundingBox();
  assert.ok(Math.abs(fold.y - unfold.y) < 1 && Math.abs(fold.x - unfold.x) < 1);
  assert.deepEqual(await box('.tools-rail'), rail);
  assert.deepEqual(await box('.rail-status'), status);
  for (const id of ['设备库', '对象列表', '协议配置', '实验目录']) {
    assert.equal(await btn(id).isVisible(), true);
    assert.equal(await btn(id).getAttribute('aria-expanded'), 'false');
  }
  assert.equal(await page.locator('.left-divider').isVisible(), false);
  assert.equal(await page.locator('.left').isVisible(), false);
  assert.equal(await width('.inspector'), right + 80);
  await click('收起右栏');
  assert.equal(await page.locator('.inspector').isVisible(), false);
  assert.equal((await box('#surface')).x, rail.width);
  assert.equal(await width('#surface'), 1440 - rail.width);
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
  if (await page.evaluate(() => CSS.supports('appearance', 'base-select'))) {
    for (const [name, dividers] of [['筛选设备', [1]], ['筛选事件类型', [1]], ['播放速度', []]]) {
      const select = label(name);
      await select.click();
      assert.deepEqual(await select.evaluate(el => Array.from(el.options).flatMap((opt, i) =>
        getComputedStyle(opt, '::before').height === '1px' ? [i] : [])), dividers);
      await page.keyboard.press('Escape');
    }
  }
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

await withBrowser(url, async ({ page, resize, click, btn, label, shot, save }) => {
  const bar = () => page.locator('.plan-head').boundingBox();
  const clean = async () => {
    for (const item of ['添加定时动作', '新增动作', '批量实验']) assert.equal(await btn(item).count(), 0, item);
    assert.equal(await page.getByText('单次丢片', { exact: true }).count(), 0);
  };
  assert.equal(await btn('批量').count(), 0);
  for (const tab of ['协议库', '仪表查看']) {
    await click(tab);
    assert.equal(await btn('网络拓扑').count(), 0);
    assert.equal(await btn('网络工作台').count(), 1);
  }
  await click('实验编排');
  await click('时序与故障');
  await clean();
  await shot('plan-empty');
  await click('去搭建网络');
  await click('快速选择');
  await page.locator('dialog [data-file="lan3"]').click();
  await btn('交换机 S1').waitFor();
  assert.equal(await page.locator('.error-strip').count(), 0);
  await click('实验编排');
  await click('时序与故障');
  assert.equal(await btn('新增动作').count(), 1);
  assert.equal(await btn('添加定时动作').count(), 0);
  await click('新增动作');
  assert.equal(await label('搜索步骤').count(), 0);
  assert.equal(await page.locator('.step-line').count(), 1);
  for (const width of [1464, 1024, 810, 761, 760, 390, 320]) {
    await resize(width, 820);
    const main = await bar(), side = await page.locator('.plan-fields > nav').boundingBox();
    assert.ok(main.height <= 52 && main.height === side.height, '编排栏应与参数栏等高 ' + width);
    assert.ok(await btn('管理编排').isVisible() && await btn('批量实验').isVisible());
  }
  await resize(1464, 820);
  for (let i = 1; i < 6; i++) await click('新增动作');
  await label('搜索步骤').fill('不存在');
  assert.equal(await page.locator('.step-line').count(), 0);
  await label('搜索步骤').fill('S1');
  assert.equal(await page.locator('.step-line').count(), 6);
  await label('搜索步骤').fill('');
  for (let i = 6; i > 0; i--) await click('删除动作 ' + i);
  await click('实验输入');
  await click('选择实验目标');
  const use = label('使用标准交换转发程序');
  assert.ok(!await use.isChecked());
  await use.check();
  await click('取消');
  await click('选择实验目标');
  assert.ok(!await use.isChecked());
  await click('应用目标');
  assert.match(await page.locator('.error-strip').innerText(), /S1 未选交换转发程序/);
  await click('设置实验目标');
  await use.check();
  await click('应用目标');
  assert.equal(await page.locator('.error-strip').count(), 0);
  await click('撤销 (Ctrl+Z)');
  assert.ok(await page.locator('.error-strip').isVisible());
  await click('重做 (Ctrl+Y)');
  const p = JSON.parse(await save());
  assert.equal(p.programs.length, 1);
  assert.equal(p.lab.inputs.length + p.flows.length, 0);
  assert.ok(p.nodes.every(n => n.ports.every(port => !port.ip && !port.gateway)));
  await click('设置实验目标');
  assert.equal(await use.count(), 0);
  await click('取消');
  console.log('编排栏紧凑对齐、按条件显示、目录纯拓扑手动绑定、取消与撤销通过');
});
