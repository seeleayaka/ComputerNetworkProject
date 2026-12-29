import assert from 'node:assert/strict';

export async function checkAppearance(ctx) {
  const { page, click, label, fill, events, resize, shot, nodes, links, wait } = ctx;
  const t = () => label('回放时间').inputValue();
  const shotAt = async name => {
    await page.mouse.move(0, 0);
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    await shot(name);
  };
  const cut = page.locator('[data-link="R1-R4"].off');
  const flight = page.locator('.frame[data-piece]');
  const address = page.locator('[data-table=routes]');
  await click('校园网故障切换');
  await wait('.pieces');
  assert.equal(await nodes(), 8);
  assert.equal(await links(), 8);
  assert.equal(await t(), '6524');
  assert.equal(await events(), '408');
  assert.equal(await cut.count(), 1);
  assert.deepEqual(await flight.allTextContents().then(rows => rows.map(s => s.trim().at(-1))), ['1', '2', '3']);
  assert.deepEqual(await page.locator('.pieces button').allTextContents().then(rows => rows.map(s => s.trim())),
    ['600 B', '600 B', '280 B']);
  assert.equal(await page.locator('.wire.carrying[data-link="R3-R4"]').count(), 0);
  assert.match(await page.locator('.readout').innerText(), /64 → 62/);
  await shotAt('campus-fragments');
  await click('查看设备 R1');
  await fill('跳转到秒', '3.000');
  assert.equal(await events(), '185');
  assert.equal(await t(), '3000');
  assert.equal(await cut.count(), 0);
  assert.equal(await flight.count(), 0);
  assert.equal(await page.locator('.wire.carrying[data-link="R1-R4"]').count(), 1);
  assert.match(await address.innerText(), /10\.0\.14\.2/);
  await shotAt('campus-device');
  await click('主路断开');
  assert.equal(await cut.count(), 1);
  await click('上一步 (←)');
  assert.equal(await cut.count(), 0);
  await click('IPv4 分片');
  assert.equal(await t(), '6524');
  assert.equal(await flight.count(), 3);
  await click('设备与配置');
  assert.equal(await page.locator('.left').isVisible(), false);
  await click('设备与配置');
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
  await click('设备与配置');
  await click('查看设备 R1');
  assert.match(await address.innerText(), /10\.0\.12\.2/);
  await resize(1440, 900);
  await click('数据报');
  await page.locator('.pieces button').nth(1).click();
  assert.equal(await events(), '405');
  assert.match(await page.locator('.fragment-picker .active').textContent(), /第 2 片/);
  await click('网络拓扑');
  await click('事件记录');
  await wait('.event-row.active[data-seq="405"]');
  await click('固定当前轮为基线');
  await click('丢失第二片');
  await wait('button.lesson[aria-pressed="true"]:has-text("丢失第二片")');
  await click('实验对比');
  assert.equal(await label('比较原报').inputValue(), 'data · 13');
  assert.match(await page.locator('.comparison').innerText(), /reassembly_timeout/);
  await click('网络拓扑');
  await click('清除基线');
  await click('新建工程');
  assert.equal(await nodes(), 0);
  assert.equal(await links(), 0);
  assert.equal(ctx.messages.length, 0);
  console.log('离线五场景、三片在途、逐跳回退、条件对比及桌面和窄屏布局通过');
}
