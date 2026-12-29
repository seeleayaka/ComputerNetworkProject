// A-side browser checks for M16/M17. Run against a reviewed integration directory.
// Use the existing studio harness with an offline file URL. Never start a server or execute a project.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';

const { values, positionals } = parseArgs({
  options: { 'pairs-only': { type: 'boolean' }, page: { type: 'string' } }, allowPositionals: true,
});
if (positionals.length !== 1) {
  console.error('用法：node tests/core/recheck_scenarios.mjs <联调目录> [--page 本地页面] [--pairs-only]');
  process.exit(2);
}
const root = resolve(positionals[0]);
const src = join(root, 'src');
const read = path => JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
const manifest = read(join(root, 'manifest.json'));
assert.ok(manifest.recordingsStatus === 'verified' || manifest.status === 'verified', '请先核对联调回放');
const url = pathToFileURL(values.page || join(src, 'studio/dist/index.html')).href;
const { withBrowser } = await import(pathToFileURL(join(src, 'tests/studio/helpers.mjs')));
const { differences } = await import(pathToFileURL(join(src, 'studio/src/report.js')));

// Reference fields and expected packet identities belong to these test inputs only.
const groups = [
  ['roles', 'two-host', [
    ['quiet', 'arp-quiet', '/protocols/roles/arp/responder', 'data · 1'],
  ]],
  ['results', 'lan3', [
    ['lan3-flood', 'bridge-flood', '/nodes/S1/bindings/bridge', 'flow-A-B · 1'],
  ]],
  ['results', 'direct', [
    ['ttl1', 'ttl-one', '/flows/data/ttl', 'data · 1'],
    ['mask16', 'prefix-16', '/nodes/PC-A/ports/eth0/bits', 'data · 1'],
  ]],
  ['results', 'campus', [
    ['campus-reject', 'rip-reject', '/nodes/R1/bindings/rip', 'data · 13'],
    ['mtu1500', 'mtu-1500', '/nodes/R2/ports/ppp23/mtu', 'data · 13'],
    ['df', 'df', '/flows/data/df', 'data · 13'],
    ['missing', 'drop-second', '/settings/dropOnce', 'data · 13'],
  ]],
  ['results', 'programmable', [
    ['program-quiet', 'arp-off', '/protocols/roles/arp/responder', 'normal · 1'],
    ['program-missing', 'drop-second', '/settings/dropOnce', 'split · 1'],
  ]],
];

function recording(dir, id) {
  const file = join(root, 'source-' + dir, id);
  return { format: 'python-lab-replay', version: 1, project: read(file + '.project.json'), message: read(file + '.json') };
}

async function open(ctx, input) {
  await ctx.upload(input);
  await ctx.click('仅导入草稿');
  await ctx.page.locator('#modal[open]').waitFor({ state: 'hidden' });
  if (input.message) await ctx.btn('固定当前轮为基线').waitFor();
  assert.equal(await ctx.nodes(), (input.project ?? input).nodes.length);
}

async function checkPairs(ctx) {
  const comparison = ctx.page.locator('.comparison');
  let checked = 0;
  for (const [dir, id, variants] of groups) {
    const base = recording(dir, id);
    await open(ctx, base);
    await ctx.click('固定当前轮为基线');
    for (const [other, , field, packet] of variants) {
      const alt = recording(dir, other);
      assert.deepEqual(differences(base.project, alt.project).map(row => row[0]), [field], other);
      assert.deepEqual(base.project.links, alt.project.links);
      await open(ctx, alt);
      await ctx.click('实验对比');
      const text = await comparison.innerText();
      assert.ok(text.includes(base.message.runId) && text.includes(alt.message.runId), other + ' 轮次错配');
      assert.match(text, /输入差异\s*·\s*1 项/);
      assert.ok(text.includes(field), other + ' 未显示 ' + field);
      await ctx.label('比较原报').selectOption(packet);
      if (other === 'lan3-flood') assert.match(await comparison.innerText(), /p2、p3/);
      if (other.endsWith('missing')) assert.match(await comparison.innerText(), /reassembly_timeout|重组超时/);
      await ctx.click('网络拓扑');
      checked++;
    }
    await ctx.click('清除基线');
  }
  console.log('已核对', groups.length, '类场景，', checked, '组单变量回放和逐包配对');
}

const option = (ctx, key) => ctx.page.locator('button[data-contrast="' + key + '"]:visible:enabled');
const saveDraft = async ctx => JSON.parse(await ctx.save());

async function checkScenes(ctx) {
  const menus = new Map();
  assert.equal(await ctx.nodes(), 0);
  assert.equal(await ctx.page.locator('button[data-contrast]:visible:enabled').count(), 0, '空画布不应直接应用对照');
  for (const name of ['校园网故障切换', '三主机交换', '双网段直连', '全协议校园网', '两主机直连']) {
    await ctx.click('全部场景');
    await ctx.page.locator('#modal .scenes button').filter({ hasText: name }).click();
    await ctx.page.locator('.topbar h1').filter({ hasText: name }).waitFor();
    const items = await ctx.page.locator('button[data-contrast]:visible:enabled').evaluateAll(
      buttons => buttons.map(b => b.dataset.contrast).sort());
    menus.set(name, items);
  }

  // Reproduce the original fault even before the new test markers are available.
  const old = ctx.page.locator('.experiments').filter({ hasText: '对照实验' })
    .getByRole('button', { name: '丢失第二片', exact: true });
  if (await old.isVisible() && await old.isEnabled()) {
    const before = await saveDraft(ctx);
    await old.click();
    await ctx.page.locator('.topbar h1').filter({ hasText: '丢失第二片' }).waitFor({ timeout: 2000 }).catch(() => {});
    const after = await saveDraft(ctx);
    const size = p => p.nodes.length + ' 台设备 / ' + p.links.length + ' 条链路';
    assert.ok(isDeepStrictEqual(after, before), '直连误载入校园网，' + size(before) + ' → ' + size(after));
    assert.fail('直连工程不应提供没有分片记录的丢片操作');
  }
  for (const key of ['rip-reject', 'drop-second', 'bridge-flood', 'mtu-1500']) {
    assert.ok(!menus.get('两主机直连').includes(key), '直连工程错误启用 ' + key);
  }
  assert.ok(menus.get('双网段直连').includes('ttl-one'), '双网段缺少 TTL 对照');
  assert.ok(menus.get('校园网故障切换').includes('rip-reject'), '缺少备用路由对照');
  assert.ok(menus.get('全协议校园网').includes('arp-off'), '未解析全局应答角色');
  console.log('M16 空白与五种预设通过');
}

async function applyAndUndo(ctx, key, before, expected) {
  const control = option(ctx, key);
  assert.equal(await control.count(), 1, '缺少或无法唯一选中 ' + key);
  await control.click();
  if (await ctx.btn('应用对照').isVisible()) await ctx.click('应用对照');
  await ctx.btn('撤销 (Ctrl+Z)').waitFor();
  const saved = await saveDraft(ctx);
  const delta = differences(expected, saved).map(row => row[0]).slice(0, 4);
  assert.ok(isDeepStrictEqual(saved, expected), key + ' 与预期不同，检查 ' + (delta.join('、') || '布局或顺序'));
  await ctx.click('撤销 (Ctrl+Z)');
  assert.ok(isDeepStrictEqual(await saveDraft(ctx), before), key + ' 未能一步撤销');
}

async function checkActions(ctx) {
  let count = 0;
  for (const [dir, id, variants] of groups) {
    const base = recording(dir, id);
    // Deliberately move a device. Reloading a stock project would lose this change.
    base.project.nodes[0].x += 13;
    await open(ctx, base);
    await ctx.click('跳到终点');
    await ctx.click('固定当前轮为基线');
    for (const [other, key] of variants) {
      const expected = recording(dir, other).project;
      expected.nodes[0].x += 13;
      await applyAndUndo(ctx, key, base.project, expected);
      assert.ok(await ctx.btn('已固定基线').isVisible(), '切换对照丢失基线');
      count++;
    }
    await ctx.click('清除基线');
  }
  // Without a recorded run, the edit must preserve a renamed flow, changed link delay and layout.
  const custom = recording('results', 'direct').project;
  custom.flows[0].id = 'my-flow';
  custom.links[0].delayMs += 1;
  custom.nodes[0].x += 23;
  await open(ctx, custom);
  const expected = structuredClone(custom);
  expected.flows[0].ttl = 1;
  await applyAndUndo(ctx, 'ttl-one', custom, expected);
  console.log('M17', count, '组对照和自定义工程通过，工程内容与一步撤销一致');
}

await withBrowser(url, async ctx => {
  await checkPairs(ctx);
  assert.equal(ctx.messages.length, 0, '导入或配对期间发出运行消息');
  if (values['pairs-only']) return;
  await ctx.click('新建工程');
  await checkScenes(ctx);
  await checkActions(ctx);
  assert.equal(ctx.messages.length, 0, '选择对照期间发出运行消息');
});
