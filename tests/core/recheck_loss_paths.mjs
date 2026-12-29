// Regression X-07. Use a verified integration run. No server or program execution.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [directory, page] = process.argv.slice(2);
if (!directory || process.argv.length > 4) {
  console.error('用法：node tests/core/recheck_loss_paths.mjs <联调目录> [本地页面]');
  process.exit(2);
}
const root = resolve(directory);
const read = file => JSON.parse(readFileSync(join(root, file), 'utf8').replace(/^\uFEFF/, ''));
assert.equal(read('manifest.json').status, 'verified', '请先完成联调');
const { withBrowser } = await import(pathToFileURL(join(root, 'src/tests/studio/helpers.mjs')));
const url = pathToFileURL(resolve(page || join(root, 'src/studio/dist/index.html'))).href;
const failures = [];

async function exportCsv(ctx) {
  await ctx.click('导出整轮记录');
  return ctx.save('逐包 CSV 每个原报一行，时间单位为 ms');
}

await withBrowser(url, async ctx => {
  const error = ctx.page.locator('.notice-bar.error');
  const dialog = ctx.page.locator('#modal[open]');
  for (const [id, reason] of [['ttl1', 'ttl_expired'], ['programmable', 'df_mtu']]) {
    const project = read('source-results/' + id + '.project.json');
    const message = read('source-results/' + id + '.json');
    const packetIndex = message.payload.metrics.packets.findIndex(p => p.reason === reason && p.fragments === 0);
    const path = message.payload.metrics.packets[packetIndex]?.path;
    assert.ok(path?.length >= 3, id + ' 缺少未分片判失样本');
    const bundle = m => ({ format: 'python-lab-replay', version: 1, project, message: m });
    await ctx.upload(bundle(message));
    await ctx.click('仅导入草稿');
    await ctx.click('跳到终点');
    const csv = await exportCsv(ctx);
    assert.ok(csv.includes(path.join(' -> ')));
    for (const keep of [1, path.length - 1]) {
      const damaged = structuredClone(message);
      damaged.payload.metrics.packets[packetIndex].path = path.slice(0, keep);
      for (const full of [true, false]) {
        const label = [id, full ? '整轮' : '原始事件', '保留 ' + keep + ' 个节点'].join(' · ');
        await ctx.upload(full ? bundle(damaged) : damaged);
        await error.or(dialog).waitFor();
        if (await error.isVisible()) {
          const text = await error.innerText();
          assert.ok(text.includes(`/payload/metrics/packets/${packetIndex}/path`), label + ' 提示未定位路径');
          await ctx.click('关闭提示');
        } else {
          // A review / pairing prompt means that the invalid path passed validation.
          // Do not accept the replacement or trust any imported program.
          failures.push(label);
          await ctx.page.keyboard.press('Escape');
          await dialog.waitFor({ state: 'hidden' });
        }
        assert.equal(await ctx.events(), String(message.payload.events.length), label + ' 丢失旧游标');
        assert.equal(await exportCsv(ctx), csv, label + ' 覆盖旧轮 CSV');
      }
    }
  }
  assert.deepEqual(ctx.messages, [], '意外发出运行消息');
});
assert.deepEqual(failures, [], '以下截短路径未被及时拒绝');
console.log('X-07 · 2 份正常回放，8 次截短导入均被拒绝，旧轮与 CSV 保留');
