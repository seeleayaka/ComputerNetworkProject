import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { example, preparedProject, root } from './helpers.mjs';
import { builtins } from '../../studio/src/file-directory.js';
import { workspaceProject } from '../../studio/src/project.js';

export async function directorySuite(ctx, { starts, run }) {
  const { page, click, btn, label, nodes, wait, shot, resize } = ctx;
  const picker = page.locator('dialog.file-picker');
  const tab = name => picker.getByRole('button', { name, exact: true });
  const rows = picker.locator('[data-file]');
  const itemNames = () => rows.evaluateAll(items => items.map(b => b.getAttribute('data-file')));
  const before = starts();

  // This fixture replaces only the catalog and sample documents in a test browser.
  const source = await example('lan3.project');
  const library = Array.from({ length: 500 }, (_, i) => {
    const file = 'switch-' + (i + 1) + '.project.json';
    return { file, url: '/api/v1/scenarios/' + file };
  });
  library[3].file = '同名课程练习的超长文件名'.repeat(8) + '.project.json';
  const reads = [];
  await page.route('**/api/v1/scenarios', route => route.fulfill({ json: { v: 1, scenarios: library } }));
  await page.route('**/api/v1/scenarios/*', route => {
    reads.push(route.request().url());
    return route.fulfill({ json: source });
  });

  await click('实验目录');
  await click('网络快照');
  await wait('#files-snapshot [title="switch-1.project.json"]');
  assert.equal(await page.locator('#files-snapshot .directory-entry').count(), 8);
  await click('网络快照下一页');
  await wait('#files-snapshot [title="switch-9.project.json"]');
  await label('网络快照页码').fill('63');
  await label('网络快照页码').press('Enter');
  await wait('#files-snapshot [title="switch-500.project.json"]');
  await label('搜索实验目录').fill('网页内置');
  assert.equal(await page.locator('#files-snapshot .directory-entry').count(), 6);
  await label('搜索实验目录').fill('SWITCH-500');
  await wait('#files-snapshot [title="switch-500.project.json"]');
  assert.equal(await page.locator('#files-snapshot .directory-entry').count(), 1);
  assert.equal(reads.length, 0);
  await label('搜索实验目录').fill('');
  await click('快速选择');
  await tab('列表').click();
  await tab('网络快照').click();
  await rows.first().waitFor();
  assert.equal(await rows.count(), 9);
  assert.equal(reads.length, 0);
  const list = await itemNames();
  const jump = picker.getByLabel('页码', { exact: true });
  await jump.fill('56');
  await jump.press('Enter');
  assert.equal((await itemNames())[0], library[495].file);
  await tab('网络拓扑').click();
  await tab('网络快照').click();
  assert.equal(await jump.inputValue(), '56');
  await jump.fill('1');
  await jump.press('Enter');
  await resize(320, 680);
  assert.ok(await picker.locator('.file-count').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await resize(1440, 900);
  assert.equal(reads.length, 0);
  assert.ok(await picker.locator('.file-catalog').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await tab('缩略图').click();
  await picker.locator('.file-preview svg').nth(8).waitFor();
  assert.ok(await picker.locator('.file-catalog').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  assert.deepEqual(await itemNames(), list);
  assert.equal(reads.length, 9);
  await tab('列表').click();
  await tab('缩略图').click();
  await picker.locator('.file-preview svg').nth(8).waitFor();
  assert.equal(reads.length, 9, '切换样式不重复请求同页文件');
  await tab('下一页').click();
  await picker.locator('.file-preview svg').nth(8).waitFor();
  assert.equal((await itemNames())[0], library[9].file);
  assert.equal(reads.length, 18);
  const searchTop = (await label('搜索可选文件').boundingBox()).y;
  await label('搜索可选文件').fill('不存在');
  assert.equal((await label('搜索可选文件').boundingBox()).y, searchTop);
  assert.equal(await rows.count(), 0);
  await label('搜索可选文件').fill('');
  await label('搜索可选文件').pressSequentially('switch-500', { delay: 10 });
  await picker.locator('.file-preview svg').waitFor();
  assert.deepEqual(await itemNames(), [library.at(-1).file]);
  assert.equal(reads.length, 19);
  for (const w of [1440, 768, 390, 320]) {
    await resize(w, 770);
    assert.ok(await picker.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  }
  await resize(1440, 900);
  await tab('列表').click();
  await tab('取消').click();
  assert.equal(await nodes(), 0);
  await click('快速选择');
  assert.equal(await tab('列表').getAttribute('aria-pressed'), 'true');
  await tab('网络快照').click();
  await label('搜索可选文件').fill('switch-500');
  await rows.click();
  await click('取消');
  assert.equal(await nodes(), 0);
  assert.equal(starts(), before);
  assert.equal(await page.locator('#files-snapshot [aria-current=true]').count(), 0);
  await page.unroute('**/api/v1/scenarios');
  await page.unroute('**/api/v1/scenarios/*');

  // A late directory response must not start off-screen thumbnail requests.
  await page.reload();
  await page.getByRole('status', { name: '本机已连接' }).waitFor();
  let release;
  const blocked = new Promise(resolve => { release = resolve; });
  await page.route('**/api/v1/scenarios', async route => {
    await blocked;
    await route.fulfill({ json: { v: 1, scenarios: library } });
  }, { times: 1 });
  const lateReads = [];
  await page.route('**/api/v1/scenarios/*', route => {
    lateReads.push(route.request().url());
    return route.fulfill({ json: source });
  });
  await click('快速选择');
  await tab('缩略图').click();
  const requested = page.waitForRequest('**/api/v1/scenarios');
  await tab('网络快照').click();
  await requested;
  await tab('网络拓扑').click();
  const finished = page.waitForResponse('**/api/v1/scenarios');
  release();
  await (await finished).finished();
  assert.equal(await tab('网络拓扑').getAttribute('aria-pressed'), 'true');
  await tab('取消').click();
  await click('实验目录');
  await click('网络快照');
  await wait('#files-snapshot [title="switch-1.project.json"]');
  assert.deepEqual(lateReads, []);
  await page.unroute('**/api/v1/scenarios/*');
  await page.reload();
  await wait('#surface');
  await click('实验目录');
  await click('网络快照');
  await wait('#files-snapshot [title="campus.project.json"]');
  await shot('files-online');
  await click('快速选择');
  await tab('网络快照').click();
  await tab('缩略图').click();
  await picker.locator('.file-preview svg').nth(8).waitFor();
  await shot('quick-online');
  assert.equal(starts(), before);
  await tab('取消').click();
  await localDirectory(ctx, starts, run, source);
  console.log('目录 500 份测试文件，左栏与列表不取正文，缩略图只读当前页，过滤、取消、窄屏和真实目录通过');
}

async function localDirectory(ctx, starts, run, source) {
  const { page, click, btn, label, nodes, wait, upload, save, shot } = ctx;
  const saveAs = async (button, ext) => {
    const event = page.waitForEvent('download');
    const file = JSON.parse(await save(button));
    assert.ok((await event).suggestedFilename().endsWith(ext));
    return file;
  };

  // Only run the reviewed, bundled fixture from this repository.
  const before = starts();
  await upload(source, '三主机.project.json');
  await click('信任并导入');
  await wait('#files-snapshot [aria-current=true]');
  await label('搜索实验目录').fill('三主机.project.json');
  await wait('#files-snapshot [aria-current=true]');
  const snapshot = await saveAs('保存网络快照', '.snapshot.json');
  assert.equal(snapshot.format, 'netlab-snapshot');
  assert.deepEqual(await preparedProject(page, snapshot), { ...source, runtime: { addressing: 'legacy' } });
  assert.equal(await page.locator('#files-snapshot [aria-label="三主机"]').count(), 1);
  const topology = await saveAs('保存网络拓扑', '.topology.json');
  assert.equal(topology.format, 'netlab-topology');
  assert.equal(topology.nodes.length, source.nodes.length);
  assert.equal(topology.nodes.some(n => n.bindings || n.ports.some(p => p.ip || p.gateway)), false);
  assert.equal(starts(), before);
  const baseline = await run();
  await click('跳到终点');
  const record = await saveAs('保存实验记录', '.record.json');
  assert.equal(record.format, 'netlab-record');
  assert.deepEqual(record.message.payload, baseline);
  await click('新建工程');
  await click('实验目录');
  const file = (name, doc) => ({ name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(doc)) });
  const multiple = async files => {
    const pick = page.waitForEvent('filechooser');
    await click('导入文件');
    const chooser = await pick;
    assert.ok(chooser.isMultiple());
    await chooser.setFiles(files);
  };
  const samples = Array.from({length: 500}, (_, i) => file('课题-' + (i + 1) + '.snapshot.json', snapshot));
  const local = file('接线.topology.json', topology);
  await multiple([...samples, local, local, file('实测.record.json', record), file('坏文件.json', { version: 0 })]);
  await page.locator('.batch-result').getByText(/已加入 502 份，重复 1 份/).waitFor({ timeout: 30000 });
  assert.match(await page.locator('.batch-errors summary').innerText(), /跳过 1 份/);
  assert.equal(await nodes(), 0);
  assert.equal(starts(), before + 1);
  assert.equal(await page.locator('#files-snapshot .directory-entry').count(), 8);
  await shot('files-batch');
  await multiple(Array.from({ length: 17 }, (_, i) => file('无法识别-' + (i + 1) + '.json', {})));
  const failed = page.locator('.batch-errors');
  await failed.getByText('跳过 17 份', { exact: true }).click();
  assert.equal(await failed.locator(':scope > small').count(), 8);
  await click('跳过文件下一页');
  await click('跳过文件下一页');
  assert.equal(await failed.locator(':scope > small').count(), 1);
  assert.match(await failed.innerText(), /无法识别-17\.json/);
  await click('关闭导入结果');
  assert.equal(await nodes(), 0);
  await click('快速选择');
  const dialog = page.locator('dialog.file-picker');
  await dialog.getByRole('button', { name: '网络快照', exact: true }).click();
  await label('搜索可选文件').fill('课题-500');
  await dialog.locator('[data-file] svg').first().waitFor();
  await dialog.locator('[data-file]').click();
  await click('取消');
  assert.equal(await nodes(), 0);
  await label('搜索实验目录').fill('接线');
  await page.locator('#files-topology .directory-entry').click();
  await click('仅导入草稿');
  assert.equal(await nodes(), source.nodes.length);
  const clean = JSON.parse(await save());
  assert.equal(clean.plans.length, 0);
  assert.equal(clean.project.nodes.some(n => n.ports.some(p => p.ip || p.gateway)), false);
  await label('搜索实验目录').fill('课题-500');
  await page.locator('#files-snapshot .directory-entry').click();
  await click('信任并导入');
  assert.deepEqual(JSON.parse(await save()), snapshot);
  assert.equal(starts(), before + 1);
  const actual = await run();
  assert.deepEqual(actual.events, baseline.events);
  await label('搜索实验目录').fill('实测');
  await page.locator('#files-record .directory-entry').click();
  await btn('返回草稿').waitFor();
  await click('返回草稿');
  await label('搜索实验目录').fill('实测.record.json');
  await wait('#files-record .directory-entry');
  assert.equal(await page.locator('#files-record .directory-entry').count(), 1);
  assert.equal(starts(), before + 2);
  assert.deepEqual(JSON.parse(await save()), snapshot);
  console.log('混合批量 504 份，拓扑不带配置，快照重算一致，记录只读，重复与错误项分开处理');
}

// Only trust sources from the isolated repository service. Never run the
// contents of a user's catalog on a pre-existing server.
export async function catalogSuite(ctx, { starts, run, open, trust }) {
  assert.ok(!process.argv.includes('--running'));
  const { page, btn, click, nodes, save, upload, label } = ctx;
  const api = new URL('/api/v1/scenarios', page.url());
  const { scenarios } = await (await page.request.get(api.href)).json();
  const picks = async (kind, item) => {
    await click('新建工程');
    await click('快速选择');
    const modal = page.locator('dialog.file-picker');
    if (kind === 'snapshot') await modal.getByRole('button', { name: '网络快照' }).click();
    await label('搜索可选文件').fill('网页内置 ' + item.name);
    await modal.locator('[data-file="' + item.id + '"]').click();
    await page.locator('[data-node]').first().waitFor();
    assert.equal(await nodes(), item.project.nodes.length);
  };
  for (const item of builtins('topology')) {
    await picks('topology', item);
    const file = JSON.parse(await save());
    assert.equal(file.project.runtime.addressing, 'explicit');
    assert.equal(file.project.plans, undefined);
    assert.equal(file.plans.length, 0);
    assert.ok(file.project.nodes.every(n => n.ports.every(p => !p.ip && !p.gateway)));
  }
  assert.equal(starts(), 0);
  let rounds = 0, events = 0;
  async function verify(project, title) {
    const file = JSON.parse(await save());
    assert.equal(file.format, 'netlab-snapshot');
    const active = await preparedProject(page, file);
    const original = structuredClone(workspaceProject(project));
    original.runtime ??= { addressing: 'legacy' };
    assert.deepEqual(active, original, title + ' 配置有变');
    if (await btn('待审阅').isVisible()) await trust();
    const first = await run();
    await upload(file, title + '.snapshot.json');
    if (file.plans.length > 1) await click('打开编排');
    await click('信任并导入');
    assert.deepEqual(JSON.parse(await save()), file);
    const reopened = await run();
    assert.deepEqual(reopened.events, first.events, title + ' 重开后的事件不一致');
    assert.deepEqual(reopened.metrics, first.metrics);
    events += reopened.events.length;
    rounds++;
  }
  for (const { file, url } of scenarios) {
    assert.match(file, /^[a-z0-9-]+\.project\.json$/);
    const source = JSON.parse(await readFile(join(root, 'scenarios', file), 'utf8'));
    const path = new URL(url, api);
    assert.equal(path.origin, api.origin);
    assert.deepEqual(await (await page.request.get(path.href)).json(), source);
    await open(file.replace(/\.project\.json$/, ''));
    await verify(source, file);
  }
  for (const item of builtins('snapshot')) {
    await picks('snapshot', item);
    await verify(item.project, item.name);
  }
  assert.equal(starts(), rounds * 2);
  console.log('纯拓扑', builtins('topology').length, '份。网络快照', rounds, '份共', events, '条事件。重开后逐条一致');
}
