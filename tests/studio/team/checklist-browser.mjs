import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from '../helpers.mjs';

const { chromium } = createRequire(join(root, 'studio/package.json'))('playwright-core');
const file = pathToFileURL(resolve(process.argv[2] || join(root, 'build/team-guide/测试目录.html'))).href;
const browser = await chromium.launch({ channel: process.env.STUDIO_BROWSER || 'msedge', headless: true });
const errors = [], requests = [];
try {
  const context = await browser.newContext({ acceptDownloads: true });
  const page = await context.newPage();
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', r => { if (/^(https?|wss?):/.test(r.url())) requests.push(r.url()); });
  page.setDefaultTimeout(5000);
  const get = sel => page.locator(sel);
  const click = sel => get(sel).click();
  const checkSize = async () => {
    const excess = await page.evaluate(() => {
      const elements = [...document.querySelectorAll('html, .main, .task, .filters, .entry, .bar, #toc button, #doc, #reading')];
      return elements.filter(el => el.clientWidth && el.scrollWidth > el.clientWidth + 1)
        .map(el => el.id || el.className || el.tagName);
    });
    assert.deepEqual(excess, [], page.viewportSize().width + 'px');
  };
  const picture = name => page.screenshot({ path: join(root, 'studio/build/screenshots/' + name + '.png') });
  await page.goto(file);
  assert.equal(await get('#count').innerText(), '0 / 57');
  for (const [role, total] of Object.entries({ D1: 57, D2: 61, E1: 56, E2: 55 })) {
    await click('[data-role=' + role + ']');
    assert.equal(await get('.task').count(), total);
    assert.equal(await get('.task').last().getAttribute('id'), 'C-10');
    assert.match(await get('#intro').innerText(), /小时/);
    for (const width of [320, 390, 720, 768, 960, 1280]) {
      await page.setViewportSize({ width, height: 820 });
      await checkSize();
      if (role === 'D1' && width === 1280) await picture('team-guide');
      if (role === 'D2' && width === 390) await picture('team-390');
    }
  }
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 820 });
    for (const item of await get('header a').all()) {
      await item.click();
      await get('dialog[open] h1').waitFor();
      await checkSize();
      await page.keyboard.press('Escape');
    }
  }
  for (const [id, owner] of [['D1-45', 'D1'], ['RCB-09', 'D2'], ['C-10', 'D2'], ['E1-46', 'E1'], ['E2-45', 'E2']]) {
    await click('header a[href="#功能覆盖"]');
    assert.equal(await get('#reading a.ref').evaluateAll(a => new Set(a.map(e => e.textContent)).size), 199);
    await get('#reading a[href="#' + id + '"]').first().click();
    assert.equal(await page.evaluate(() => document.activeElement.id), id);
    assert.ok((await get('#title').innerText()).startsWith(owner));
    assert.ok(await get('#' + id).evaluate(e => e.getBoundingClientRect().bottom > 0 && e.getBoundingClientRect().top < innerHeight));
  }
  await click('header a[href="#README"]');
  await click('#reading a[href="#D2"]');
  await click('#D2-14 a');
  assert.equal(await get('.task:visible').count(), 17);
  await get('#query').fill('第 115 条');
  assert.equal(await get('.task:visible').first().getAttribute('id'), 'RCB-09');
  await click('#clear');
  await get('#status').selectOption('未测');
  await get('#C-01 [data-field=status]').selectOption('通过');
  await get('#C-01 [data-field=attempt]').selectOption('需要提示');
  const note = '检查 1 < 2 和 & “引号”\n</script><em>只作文字</em>';
  await get('#C-01 textarea').fill(note);
  await click('#next');
  assert.equal(await page.evaluate(() => document.activeElement.closest('.task')?.id), 'C-02');
  await get('#C-02 [data-field=status]').selectOption('阻塞');
  assert.match(await get('#summary').innerText(), /需补记录 1/);
  await get('#status').selectOption('需补记录');
  assert.equal(await get('.task:visible').count(), 1);
  await get('#C-02 textarea').fill('待复核');
  await page.reload();
  assert.equal(await get('#C-01 textarea').inputValue(), note);
  assert.equal(await get('#count').innerText(), '2 / 61');
  await click('[data-role=D1]');
  assert.equal(await get('#C-01 textarea').inputValue(), '');
  await click('[data-role=D2]');
  await get('#status').selectOption('阻塞');
  const event = page.waitForEvent('download');
  await click('#export');
  const download = await event;
  assert.match(download.suggestedFilename(), /^NetLab-D2-\d+\.html$/);
  const report = await context.newPage();
  const exported = join(root, 'studio/build/checklist-export-test.html');
  await download.saveAs(exported);
  await report.goto(pathToFileURL(exported).href);
  assert.equal(await report.locator('section').count(), 61);
  assert.match(await report.locator('body').innerText(), /需补记录\s+C-02/);
  assert.match(await report.locator('body').innerText(), /需要提示 1/);
  assert.equal(await report.locator('script, em, textarea, select').count(), 0);
  assert.equal(await report.locator('.actual').first().textContent(), note);
  assert.match(await report.locator('section').first().innerText(), /通过.*需要提示/);
  await page.addInitScript(() => Object.defineProperty(window, 'localStorage', {
    get() { throw new Error('此测试环境不保存进度'); },
  }));
  await page.reload();
  await get('#stored.warn').waitFor();
  await get('#C-01 [data-field=status]').selectOption('失败');
  await click('[data-role=E1]');
  await click('[data-role=D1]');
  assert.equal(await get('#C-01 [data-field=status]').inputValue(), '失败');
  assert.deepEqual(errors, []);
  assert.deepEqual(requests, []);
  console.log('4 份清单，6 种宽度，4 页说明，筛选、跳转、重开、离线导出、存储受限与角色隔离通过');
} finally {
  await browser.close();
}
