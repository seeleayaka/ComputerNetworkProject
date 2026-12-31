import assert from 'node:assert/strict';
import recordings from '../../studio/examples/recordings.json' with { type: 'json' };
import { unpack } from '../../studio/src/lessons.js';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { root, withBrowser } from './helpers.mjs';
import { samples } from '../../studio/src/library.js';

const url = pathToFileURL(join(root, 'studio/dist/index.html')).href;
const recorded = sample => ({ format: 'python-lab-replay', version: 1, ...sample });
await withBrowser(url, async ctx => {
  const { page, upload, click, save, wait, label, events, btn, messages } = ctx;
  const draft = async () => JSON.parse(await save());
  const nameAndDraft = async (name, button) => {
    const next = page.waitForEvent('download');
    const contents = JSON.parse(await save(button));
    assert.equal((await next).suggestedFilename(), name);
    return contents;
  };
  const switchTo = async name => {
    await click('协议库');
    await click('换用测试网络');
    await click(name);
  };

  await click('协议库');
  await click('正常应答');
  await click('跳到终点');
  const original = await nameAndDraft('ARP 正常应答.snapshot.json');
  await switchTo('双网段直连');
  const pair = await nameAndDraft('双网段直连.snapshot.json');
  await click('回放上次结果');
  const full = (await unpack(recordings.arp)).message;
  assert.equal(await events(), String(full.payload.events.length));
  assert.equal(await btn('返回草稿').count(), 1);
  await click('返回草稿');
  assert.deepEqual(await draft(), pair);
  const node = await page.locator('[data-node="R1"]').boundingBox();
  const x = node.x + node.width / 2, y = node.y + node.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 30, y - 20, { steps: 4 });
  await page.mouse.up();
  assert.notDeepEqual((await draft()).nodes, pair.nodes);
  await click('撤销 (Ctrl+Z)');
  assert.deepEqual(await nameAndDraft('双网段直连.snapshot.json'), pair);
  await click('撤销 (Ctrl+Z)');
  assert.deepEqual(await nameAndDraft('ARP 正常应答.snapshot.json'), original);
  assert.equal(await events(), String(full.payload.events.length));
  await click('重做 (Ctrl+Y)');
  assert.deepEqual(await nameAndDraft('双网段直连.snapshot.json'), pair);
  await click('撤销 (Ctrl+Z)');
  await draft();
  console.log('X-02 · 换用测试网络、移动、连续撤销、重做、冻结回放和建议文件名一致');

  await click('协议库');
  await click('应答端');
  await label('角色版本').selectOption('@off');
  await click('应用到全局');
  await click('待审阅');
  await click('确认信任源码');
  for (const recording of ['正常应答', '静默应答', '正常应答']) {
    await click(recording);
    await click('取消');
    assert.ok(await btn('已信任').isVisible());
    assert.equal(await label('角色版本').inputValue(), '@off');
    await click('网络工作台');
    await click('回放上次结果');
    assert.equal(await events(), String(full.payload.events.length));
    await click('返回草稿');
    await click('协议库');
    await click('应答端');
  }
  const edited = await draft();
  assert.equal(edited.protocols.roles.arp.responder, null);
  await click('网络工作台');
  await click('新建工程');
  assert.deepEqual((await nameAndDraft('未命名工程.snapshot.json')).nodes, []);
  console.log('X-06 · 取消同一录制和其他录制后页面、游标、信任、角色与草稿不变');

  const open = async sample => {
    await upload(recorded(sample));
    await page.getByRole('button', {name:'返回草稿', exact:true}).waitFor();
  };
  await open(samples.arp);
  const reverse = v => Array.isArray(v) ? v.map(reverse) : v && typeof v === 'object' ?
    Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, reverse(x)])) : v;
  const variant = structuredClone(samples.arp);
  variant.message.payload.events[6] = reverse(variant.message.payload.events[6]);
  for (const input of [variant, reverse(samples.arp)]) {
    // The same archive is de-duplicated, even with reordered object properties.
    await click('返回草稿');
    await open(input);
    await click('仪表查看');
    await click('实验记录');
    assert.equal(await page.locator('.record-row').count(), input === variant ? 1 : 2);
    const another = structuredClone(input);
    another.message.runId = 'a' + input.message.runId.slice(1);
    if (another.message.runId === input.message.runId) another.message.runId = 'b' + input.message.runId.slice(1);
    await click('返回草稿');
    await open(another);
    await click('仪表查看');
    await click('实验记录');
    if (await label('选择记录 1').isChecked()) await label('选择记录 1').uncheck();
    if (await label('选择记录 2').isChecked()) await label('选择记录 2').uncheck();
    await label('选择记录 2').check();
    await label('选择记录 1').check();
    await click('对比');
    const text = await page.locator('.comparison').innerText();
    assert.match(text, /事件与统计一致/);
    assert.match(text, /输入差异 · 0 项/);
    assert.doesNotMatch(text, /实验输入不同/);
    await click('网络工作台');
  }
  console.log('X-05 · 单条和递归对象重排均不产生伪差异');

  await click('跳到终点');
  const bad = structuredClone(samples.arp);
  const path = bad.message.payload.metrics.packets[0].path;
  path.splice(1, 0, path[1], path[0]);
  await upload(recorded(bad));
  await wait('.notice-bar.error');
  assert.match(await page.locator('.notice-bar.error').innerText(), /逐包路径/);
  assert.equal(await events(), '16');
  await click('关闭提示');
  const automatic = structuredClone(samples.arp);
  automatic.project.nodes[0].ports[0].bits = null;
  await click('返回草稿');
  await upload(automatic.project);
  await click('仅导入草稿');
  await open(automatic);
  assert.match(await page.locator('.notice-bar').innerText(), /自动地址尚未核验/);
  assert.equal(await btn('保存实验记录').count(), 0);
  await click('仪表查看');
  assert.equal(await btn('更多').count(), 0);
  assert.equal(await btn('导出报告').count(), 0);
  await click('实验记录');
  assert.ok(await label('选择记录 1').isDisabled());
  await click('网络工作台');
  assert.equal(await page.locator('button[data-contrast]').count(), 0);
  await click('返回草稿');
  const auto = await draft();
  await upload(automatic.message);
  await page.getByRole('dialog').getByRole('button', { name: '只读回看', exact: true }).click();
  assert.equal(await btn('保存实验记录').count(), 0);
  await click('返回草稿');
  assert.deepEqual(await draft(), auto);
  assert.deepEqual(messages, []);
  console.log('X-03、X-04 · 离线未知装配只读回看，不可对比或导出。虚构路径不覆盖旧结果');
});
