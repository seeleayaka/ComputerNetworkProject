import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import recordings from '../../studio/examples/recordings.json' with { type: 'json' };
import { unpack } from '../../studio/src/lessons.js';
import { root, withBrowser } from './helpers.mjs';
import { samples, standard, cases, titles, roleNames, specFor, selectedId } from '../../studio/src/library.js';

const url = pathToFileURL(join(root, 'studio/dist/index.html')).href;
const arp = samples.arp.project.protocols;
await withBrowser(url, async ctx => {
  const { page, btn, click, label, fill, shot, resize, save, upload, nodes, events, wait, messages } = ctx;
  const exportLib = async () => JSON.parse(await save('导出协议库'));
  const widths = [[1366, 768], [1120, 700], [1024, 768], [933, 889], [800, 640], [760, 730],
    [568, 320], [390, 844], [320, 640], [1440, 900]];
  await click('协议库');
  assert.ok(await btn('试运行').isDisabled());
  await shot('offline-library');
  for (const size of widths) await resize(...size);
  await upload(arp);
  await wait('.lab-code');
  await page.locator('.source-meta').getByText('arp-v1').waitFor();
  assert.deepEqual(await exportLib(), arp);
  const empty = JSON.parse(await save());
  assert.deepEqual(empty.nodes, []);
  assert.deepEqual(empty.protocols, arp);
  await click('网络拓扑');
  assert.equal(await nodes(), 0);
  await upload(empty);
  await click('仅导入草稿');
  await click('协议库');
  await click('应答端');
  for (const [visible, expected] of [['@off', null], ['@default', undefined], ['quiet-v1', 'quiet-v1']]) {
    await label('角色版本').selectOption(visible);
    const lib = await exportLib();
    assert.equal(lib.roles.arp.responder, expected);
    assert.equal(Object.hasOwn(lib.roles.arp, 'responder'), expected !== undefined);
    await save();
    await upload(lib);
    await click('替换协议库');
    await click('应答端');
    assert.equal(await label('角色版本').inputValue(), visible);
    assert.deepEqual(await exportLib(), lib);
  }
  await click('待审阅');
  await click('确认信任源码');
  await click('复制编辑');
  await wait('.cm-content');
  const editor = page.locator('.cm-content');
  await editor.press('Control+Home');
  await page.keyboard.insertText('# Copy <img src=x> 不是标签\n');
  await page.keyboard.press('Escape');
  await click('继续编辑');
  await click('保存新版本');
  await btn('待审阅').waitFor();
  const changed = await exportLib();
  assert.deepEqual(changed.programs.slice(0, 2), arp.programs);
  assert.equal(changed.programs.at(-1).id, changed.roles.arp.responder);
  assert.equal(changed.programs.at(-1).revision, 2);
  assert.equal(changed.roles.arp.initiator, arp.roles.arp.initiator);
  assert.equal(await page.locator('.lab-source img').count(), 0);
  await click('复制编辑');
  await wait('.cm-content');
  await page.keyboard.insertText('discard');
  await click('取消');
  await click('放弃修改');
  assert.deepEqual(await exportLib(), changed);
  await click('载入标准库');
  await click('替换协议库');
  assert.deepEqual(await exportLib(), standard);
  for (const { case: test } of cases.filter(c => standard.roles[c.case.protocol]?.[c.case.role])) {
    await click(titles[test.protocol]);
    await click(roleNames[test.role]);
    await label('测试回调').selectOption(test.callback);
    const spec = specFor(test);
    assert.deepEqual(await page.locator('.trial-input :is(input,textarea)').evaluateAll(els =>
      els.map(el => el.getAttribute('aria-label'))), spec.inputs);
    assert.equal(await label('角色版本').inputValue(), selectedId(standard, test.protocol, test.role));
    for (const key of [...spec.outputs, ...(spec.actions || [])]) {
      assert.ok((await page.locator('.signature').textContent()).includes(key));
    }
    assert.ok(await btn('试运行').isDisabled());
  }
  await click('IPv4');
  await click('转发');
  await shot('ipv4-library');
  for (const size of widths) await resize(...size);
  const invalid = structuredClone(standard);
  invalid.roles.arp.initiator = 'std-ppp';
  await upload(invalid);
  await wait('.notice-bar.error');
  assert.match(await page.locator('.notice-bar').textContent(), /roles\/arp\/initiator/);
  assert.deepEqual(await exportLib(), standard);
  await save();
  await click('静默应答');
  await wait('.decision');
  const quiet = (await unpack(recordings.quiet)).message.payload;
  const ignore = quiet.events.find(e => e.data.callback === 'on_request').seq;
  assert.equal(await events(), String(ignore));
  assert.match(await page.locator('.decision').textContent(), /quiet-v1/);
  assert.equal(await page.locator('[data-output=action]').textContent(), 'ignore');
  await shot('offline-quiet');
  for (const size of widths) await resize(...size);
  for (const seq of [ignore - 1, ignore, ignore + 1, ignore - 1]) {
    await fill('事件序号', seq);
    assert.equal((await page.locator('.readout').textContent()).includes('quiet-v1'), seq >= ignore);
  }
  await click('下一条决策');
  assert.equal(await events(), String(ignore));
  await click('协议详情');
  assert.match(await page.locator('#protocol').textContent(), /on_request/);
  await click('协议库');
  await click('正常应答');
  await click('跳到终点');
  assert.deepEqual(await page.locator('[data-counter]').allTextContents(), ['3', '3', '1']);
  await click('协议库');
  await click('换用拓扑');
  await click('双网段直连');
  assert.equal(await nodes(), 5);
  const switched = JSON.parse(await save());
  assert.deepEqual(switched.protocols, arp);
  await page.keyboard.press('Control+z');
  assert.equal(await nodes(), 2);
  assert.deepEqual(messages, []);
  console.log('离线 M01–06、M11 · 17 个回调、源码版本、应答三态、回放与拓扑复用通过');
});
