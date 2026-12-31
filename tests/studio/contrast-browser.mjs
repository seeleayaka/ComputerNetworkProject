import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { root, withBrowser } from './helpers.mjs';
import { routedPair } from './contrast-fixture.mjs';
import { samples } from '../../studio/src/library.js';
import { unpack } from '../../studio/src/lessons.js';
import recordings from '../../studio/examples/recordings.json' with { type: 'json' };

const pageURL = pathToFileURL(join(root, 'studio/dist/index.html')).href;
await withBrowser(pageURL, async ctx => {
  const { page, upload, save, click, btn, wait, label, links, nodes, messages, shot, resize, fill } = ctx;
  const option = key => page.locator(`button[data-contrast="${key}"]`);
  const draft = async () => JSON.parse(await save());
  const only = async p => { await upload(p); await click('仅导入草稿'); };
  const preset = async name => {
    await click('网络工作台');
    if (await btn('实验目录').getAttribute('aria-expanded') !== 'true') await click('实验目录');
    if (await btn('网络快照').getAttribute('aria-expanded') !== 'true') await click('网络快照');
    await page.locator('#files-snapshot').getByRole('button', { name, exact: true }).click();
  };
  const suggestions = async () => {
    await click('实验编排');
    await click('时序与故障');
    if (await page.locator('details.suggestions:not([open])').count()) await page.locator('.suggestions summary').click();
  };
  const cleanShot = async name => {
    await page.locator('#toast.show').waitFor({ state: 'hidden', timeout: 7000 });
    await page.mouse.move(0, 0);
    await shot(name);
  };

  await preset('两主机直连');
  assert.equal(await nodes(), 2);
  assert.equal(await links(), 1);
  await suggestions();
  assert.equal(await page.locator('button[data-contrast]').count(), 0);
  assert.equal(await btn('丢失第二片').isVisible(), false);
  assert.match(await page.locator('.rail-note').innerText(), /ARP/);
  await cleanShot('contrast-direct');
  await preset('三主机交换');
  await suggestions();
  assert.match(await page.locator('.rail-note').innerText(), /泛洪/);
  await preset('双网段直连');
  await click('协议库');
  await click('ARP 示例库');
  await click('换用测试网络');
  await click('两主机直连');
  await suggestions();
  assert.ok(await option('arp-quiet').isEnabled());
  await click('撤销 (Ctrl+Z)');
  assert.match(await page.locator('h1').innerText(), /双网段直连/);
  assert.ok(await option('ttl-one').isEnabled());
  await click('重做 (Ctrl+Y)');
  assert.match(await page.locator('h1').innerText(), /两主机直连/);
  assert.equal(await option('ttl-one').count(), 0);
  assert.ok(await option('arp-quiet').isEnabled());
  await draft();

  const custom = routedPair();
  await only(custom);
  await suggestions();
  const before = await draft();
  assert.deepEqual(before, custom);
  await option('ttl-one').click();
  await label('对照目标').selectOption('1');
  const preview = page.locator('.contrast-values');
  assert.match(await preview.innerText(), /reply · Lab → Desk/);
  assert.match(await preview.innerText(), /48/);
  await click('取消');
  assert.deepEqual(await draft(), before);
  assert.ok(await btn('撤销 (Ctrl+Z)').isDisabled());
  await option('ttl-one').click();
  await label('对照目标').selectOption('1');
  await click('应用对照');
  await click('网络工作台');
  if (await btn('实验目录').getAttribute('aria-expanded') !== 'true') await click('实验目录');
  await page.locator('#files-record').getByRole('button', { name: '丢失第二片', exact: true }).click();
  await btn('替换草稿').waitFor();
  await click('取消');
  assert.equal(await nodes(), 3);
  const expected = structuredClone(before);
  expected.flows[1].ttl = 1;
  assert.deepEqual(await draft(), expected);
  await suggestions();
  await click('还原本项');
  assert.deepEqual(await draft(), before);
  await click('撤销 (Ctrl+Z)');
  assert.deepEqual(await draft(), expected);
  await click('重做 (Ctrl+Y)');
  assert.deepEqual(await draft(), before);
  console.log('M16 · 直连与交换缺失程序提示、换用测试网络、撤销重做、取消和未保存保护通过');

  const campus = await unpack(recordings.campus);
  await only(campus.project);
  await upload(campus.message);
  await click('确认配对');
  const split = campus.message.payload.events.filter(e => e.kind === 'SPLIT');
  for (const [seq, count] of [[split[0].seq - 1, 0], [split[0].seq, 1]]) {
    await fill('事件序号', seq);
    await suggestions();
    assert.equal(await option('drop-second').count(), count);
    await click('网络工作台');
  }
  await click('上一步 (←)');
  await suggestions();
  assert.equal(await option('drop-second').count(), 0);
  await click('网络工作台');
  await click('跳到终点');
  await save('保存实验记录');
  await suggestions();
  await option('drop-second').click();
  assert.equal(await label('对照目标').locator('option').count(), split.length);
  await label('对照目标').selectOption('1');
  assert.match(await preview.innerText(), /原报 #14.*R2 · ppp23 → R3 · ppp23/);
  await click('取消');
  assert.equal(await btn('已固定基线').count(), 0);

  await resize(390, 844);
  await option('drop-second').click();
  await label('对照目标').selectOption('1');
  await resize(320, 640);
  await cleanShot('contrast-mobile');
  await click('应用对照');
  await resize(320, 640);
  assert.ok(await btn('回放上次结果').isVisible());
  await page.keyboard.press('Control+z');
  await resize(320, 640);
  await page.keyboard.press('Control+y');
  await resize(320, 640);
  assert.equal(await option('drop-second').count(), 0);
  assert.ok(await option('df').isEnabled());
  const drop = { flowId: 'data', ordinal: 14, nodeId: 'R2', portId: 'ppp23', fragmentIndex: 2 };
  assert.deepEqual(await draft(), { ...campus.project, settings: { ...campus.project.settings, dropOnce: drop } });
  await click('还原本项');
  await resize(1440, 900);
  assert.deepEqual(await draft(), campus.project);
  await option('mtu-1500').click();
  await click('应用对照');
  assert.equal(await option('drop-second').count(), 0);
  await click('回放上次结果');
  assert.equal(await option('drop-second').count(), 0);
  await click('返回草稿');
  await click('撤销 (Ctrl+Z)');
  assert.deepEqual(await draft(), campus.project);
  await suggestions();
  assert.equal(await option('drop-second').count(), 1);
  console.log('M17 · 游标回退、丢片选择、过期记录、还原参数和窄屏通过');

  for (const sample of [samples.arp, samples.quiet]) {
    await upload({ format: 'python-lab-replay', version: 1, ...sample });
    await btn('返回草稿').waitFor();
    await click('仪表查看');
    await click('实验记录');
    if (sample === samples.arp) {
      await label('选择记录 2').check();
      assert.equal(await btn('对比').count(), 0);
      await label('选择记录 1').check();
    } else {
      assert.ok(!await label('选择记录 1').isChecked());
      await label('选择记录 2').uncheck();
      await label('选择记录 1').check();
    }
    await click('对比');
    await wait('.comparison');
    const comparison = await page.locator('.comparison').innerText();
    assert.match(comparison, /拓扑或通信端点不同/);
    assert.doesNotMatch(comparison, /单变量对照/);
    await cleanShot('contrast-cross');
    await click('网络工作台');
    await click('返回草稿');
  }
  assert.equal(messages.length, 0);
  console.log('M17 · 跨工程比较需选择两份记录，新打开的记录未自动入选，未发送运行消息');
});
