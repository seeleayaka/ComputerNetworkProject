import assert from 'node:assert/strict';
import recordings from '../../studio/examples/recordings.json' with { type: 'json' };
import { unpack } from '../../studio/src/lessons.js';
import { Replay } from '../../studio/src/replay.js';
import { lessonMoment } from '../../studio/src/trace.js';

export async function checkAppearance(ctx) {
  const { page, btn, click, label, events, resize, shot, nodes, links, wait } = ctx;
  const t = () => label('回放时间').inputValue();
  const shotAt = async name => {
    await page.mouse.move(0, 0);
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    await shot(name);
  };
  const cut = page.locator('[data-link="R1-R4"].off');
  const flight = page.locator('.frame[data-piece]');
  const address = page.locator('#inspector [data-table=routes]');
  const { project, message } = await unpack(recordings.campus);
  const expected = new Replay(project, message);
  lessonMoment(expected, 'campus');
  const cursor = String(expected.current.seq);
  const traceId = expected.current.traceId;
  const chain = expected.events.filter(e => e.traceId === traceId);
  const split = chain.find(e => e.kind === 'SPLIT').seq;
  const delivered = chain.find(e => e.kind === 'DELIVER').seq;
  assert.ok(chain.length >= 50 && chain.length <= 150);
  if (await btn('实验目录').getAttribute('aria-expanded') !== 'true') await click('实验目录');
  await page.locator('#files-record').getByRole('button', { name: '校园网故障切换', exact: true }).click();
  await wait('.pieces');
  assert.equal(await nodes(), 8);
  assert.equal(await links(), 8);
  assert.equal(await t(), '6524');
  assert.equal(await events(), cursor);
  assert.equal(await cut.count(), 1);
  assert.deepEqual(await flight.allTextContents().then(rows => rows.map(s => s.trim().at(-1))), ['1', '2', '3']);
  assert.deepEqual(await page.locator('.pieces button').allTextContents().then(rows => rows.map(s => s.trim())),
    ['600 B', '600 B', '280 B']);
  assert.equal(await page.locator('.wire.carrying[data-link="R3-R4"]').count(), 0);
  assert.match(await page.locator('.readout').innerText(), /64 → 62/);
  await shotAt('campus-fragments');
  const firstDelivery = expected.events.find(e => e.kind === 'DELIVER');
  const marker = page.locator('.fault-pin.delivery');
  assert.equal(await marker.count(), 1);
  await marker.hover();
  assert.match(await page.locator('.fault-list:visible').innerText(), /首次收到/);
  assert.equal(await events(), cursor);
  await marker.click();
  assert.equal(await events(), String(firstDelivery.seq));
  await label('回放时间').evaluate(el => {
    el.value = 6524;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const time = label('跳转到秒');
  const seq = label('事件序号');
  await click('播放');
  await time.focus();
  assert.equal(await ctx.btn('播放').isVisible(), true, '输入时间时暂停播放');
  await time.fill('3.000');
  await time.press('Enter');
  await click('对象列表');
  await click('查看设备 R1');
  expected.seekTime(3000);
  assert.equal(await events(), String(expected.current.seq));
  assert.equal(await t(), '3000');
  assert.equal(await cut.count(), 0);
  assert.equal(await flight.count(), 0);
  assert.equal(await page.locator('.wire.carrying[data-link="R1-R4"]').count(), 1);
  assert.match(await address.innerText(), /10\.0\.14\.2/);
  await shotAt('campus-device');
  await click('播放');
  await seq.focus();
  assert.equal(await ctx.btn('播放').isVisible(), true, '输入序号时暂停播放');
  const before = await events();
  await seq.fill(cursor);
  await seq.press('Escape');
  assert.equal(await events(), before);
  await seq.fill(cursor);
  await seq.press('Enter');
  assert.equal(await t(), '6514');
  assert.match(await address.innerText(), /10\.0\.12\.2/);
  await click('跳转阶段');
  await click('主路断开');
  assert.equal(await cut.count(), 1);
  await click('上一步 (←)');
  assert.equal(await cut.count(), 0);
  await click('跳转阶段');
  await click('IPv4 分片');
  assert.equal(await t(), '6524');
  assert.equal(await flight.count(), 3);
  await click('对象列表');
  assert.equal(await page.locator('.left').isVisible(), false);
  await click('对象列表');
  await click('收起属性栏');
  await click('收起详情');
  assert.equal(await page.locator('.readout').count(), 0);
  await click('展开详情');
  await click('数据报');
  for (const [w, h] of [[1366, 768], [933, 889], [820, 740], [761, 680], [390, 844], [320, 640]]) {
    await resize(w, h);
    const clipped = await page.evaluate(() => {
      const svg = document.querySelector('#surface').getBoundingClientRect();
      return [...document.querySelectorAll('.device text, .wire text, .frame')].some(el => {
        const r = el.getBoundingClientRect();
        return r.left < svg.left || r.right > svg.right || r.top < svg.top || r.bottom > svg.bottom;
      });
    });
    assert.equal(clipped, false, '拓扑文字被裁切 ' + w);
    if (w === 933) await shotAt('campus-compact');
  }
  await click('对象列表');
  await click('查看设备 R1');
  assert.match(await address.innerText(), /10\.0\.12\.2/);
  await click('收起属性栏');
  await resize(1440, 900);
  await click('数据报');
  await page.locator('.pieces button').nth(1).click();
  assert.equal(await events(), String(split));
  assert.match(await page.locator('.fragment-picker .active').textContent(), /第 2 片/);
  await ctx.fill('事件序号', delivered);
  const trace = page.locator('#trace-events');
  for (const [width, height] of [[1440, 900], [390, 844], [933, 889], [1440, 900]]) {
    await resize(width, height);
    const row = await trace.evaluate(el => {
      const buttons = [...el.querySelectorAll('button')];
      const active = el.querySelector('[aria-current=step]');
      const box = el.getBoundingClientRect();
      const current = active.getBoundingClientRect();
      return {
        count: buttons.length, clipped: buttons.some(b => b.scrollWidth > b.clientWidth + 1),
        visible: current.left >= box.left - 1 && current.right <= box.right + 1,
      };
    });
    assert.deepEqual(row, { count: chain.length, clipped: false, visible: true }, '长通信记录 ' + width);
  }
  await trace.locator('button').nth(chain.length - 2).click();
  assert.equal(await events(), String(chain.at(-2).seq));
  assert.equal(await trace.locator('button').count(), chain.length - 1);
  await ctx.fill('事件序号', split);
  await click('网络工作台');
  await click('事件记录');
  await wait(`.event-row.active[data-seq="${split}"]`);
  await click('仪表查看');
  await ctx.save('保存实验记录');
  await click('网络工作台');
  if (await btn('实验目录').getAttribute('aria-expanded') !== 'true') await click('实验目录');
  await page.locator('#files-record').getByRole('button', { name: '丢失第二片', exact: true }).click();
  await page.locator('.topbar h1').filter({ hasText: '丢失第二片' }).waitFor();
  await click('实验目录');
  await wait('#files-record button[aria-current="true"]:has-text("丢失第二片")');
  await click('仪表查看');
  await ctx.save('保存实验记录');
  await click('实验记录');
  await label('选择记录 1').check();
  await label('选择记录 2').check();
  await click('对比');
  await click('交换左右');
  assert.equal(await label('比较原报').inputValue(), 'data · 13');
  assert.match(await page.locator('.comparison').innerText(), /reassembly_timeout/);
  await click('网络工作台');
  await click('新建工程');
  assert.equal(await nodes(), 0);
  assert.equal(await links(), 0);
  assert.equal(ctx.messages.length, 0);
  console.log('离线五场景、三片在途、逐跳回退、条件对比及桌面和窄屏布局通过');
}
