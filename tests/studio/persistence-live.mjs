import assert from 'node:assert/strict';
import { example } from './helpers.mjs';

// Stub just the OS picker, never the archive or its data. Chromium supplies
// real filesystem handles, writable streams, and IndexedDB serialization.
export async function persistenceSuite(ctx, { starts, run }) {
  assert.ok(!process.argv.includes('--running'));
  const { page, label, btn, click, shot, nodes, upload, save, wait, resize } = ctx;
  const url = page.url();
  const before = starts();
  const source = await example('lan3.project');
  const search = value => label('搜索实验目录').fill(value);
  const read = async (kind, name) => page.evaluate(async ([kind, name]) => {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('NetLab实验目录');
    const sub = await folder.getDirectoryHandle(kind);
    if (name) return JSON.parse(await (await (await sub.getFileHandle(name)).getFile()).text());
    const list = [];
    for await (const key of sub.keys()) list.push(key);
    return list.sort();
  }, [kind, name]);
  const restart = async () => {
    await page.goto('about:blank');
    await page.goto(url);
    await page.getByRole('status', { name: '本机已连接' }).waitFor();
    await click('实验目录');
    assert.equal(await nodes(), 0);
  };
  const entries = kind => page.locator('#files-' + kind + ' .directory-entry');
  const onDisk = () => btn('本地文件夹').getByText('NetLab实验目录').waitFor();
  await upload(source, '保留三机.project.json');
  await click('信任并导入');
  await wait('#files-snapshot [aria-current=true]');
  const snapshot = JSON.parse(await save());
  const topology = JSON.parse(await save('保存网络拓扑'));
  const baseline = await run();
  await click('跳到终点');
  const recording = JSON.parse(await save('保存实验记录'));
  assert.deepEqual(recording.message.payload, baseline);
  await restart();
  await search('保留三机');
  for (const kind of ['topology', 'snapshot', 'record']) await entries(kind).click({ trial: true });
  assert.equal(starts(), before + 1);
  await entries('record').click();
  await click('返回草稿');
  assert.equal(await nodes(), 0);
  await search('保留三机');
  await entries('snapshot').click();
  await click('取消');
  assert.equal(await nodes(), 0, 'refresh must not restore trust');
  await click('本地文件夹');
  await page.evaluate(() => { window.showDirectoryPicker = () => navigator.storage.getDirectory(); });
  await click('选择本地文件夹');
  await onDisk();
  for (const kind of ['网络拓扑', '网络快照', '实验记录']) assert.deepEqual(await read(kind), []);
  const downloads = [];
  page.on('download', item => downloads.push(item.suggestedFilename()));
  await entries('snapshot').click();
  await click('信任并导入');
  await wait('#files-snapshot [aria-current=true]');
  const store = async title => {
    const previous = await page.locator('#toast').textContent();
    await click('保存');
    await click(title);
    await page.waitForFunction(last => {
      const msg = document.querySelector('#toast').textContent;
      return msg !== last && msg.startsWith('已存入本地文件夹');
    }, previous);
  };
  await store('保存网络快照');
  await store('保存网络拓扑');
  await store('保存网络快照');
  assert.deepEqual(await read('网络快照'), ['保留三机.snapshot.json']);
  assert.deepEqual(await read('网络拓扑', '保留三机.topology.json'), topology);
  assert.deepEqual(await read('网络快照', '保留三机.snapshot.json'), snapshot);
  await upload(recording, '课堂实验.record.json');
  await btn('返回草稿').waitFor();
  await page.waitForFunction(async () => {
    try {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('NetLab实验目录');
      const file = await (await dir.getDirectoryHandle('实验记录')).getFileHandle('课堂实验.record.json');
      return (await file.getFile()).size > 0;
    } catch { return false; }
  });
  assert.deepEqual(await read('实验记录', '课堂实验.record.json'), recording);
  assert.deepEqual(downloads, []);
  await restart();
  await onDisk();
  await search('本地文件夹');
  for (const kind of ['topology', 'snapshot', 'record']) await entries(kind).click({ trial: true });
  await shot('files-linked');
  await click('快速选择');
  await label('搜索可选文件').fill('本地文件夹');
  await wait('[data-file] .file-preview svg');
  await page.locator('dialog [data-file]').click();
  await click('取消');
  await page.evaluate(async topology => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('NetLab实验目录');
    const target = await dir.getDirectoryHandle('网络快照');
    const handle = await target.getFileHandle('错误分类.json', { create: true });
    const stream = await handle.createWritable();
    await stream.write(JSON.stringify(topology));
    await stream.close();
  }, topology);
  await click('本地文件夹');
  await click('刷新目录');
  await search('错误分类');
  await entries('snapshot').click();
  await page.getByText(/内容与所在分类不符/).first().waitFor();
  assert.equal(await nodes(), 0);
  assert.equal(starts(), before + 1, 'never run a discovered file');
  await click('断开文件夹');
  await btn('选择本地文件夹').waitFor();
  await search('本地文件夹');
  assert.equal(await page.locator('.directory-entry').count(), 0);
  await search('保留三机');
  await click('管理浏览器副本');
  await page.locator('#files-topology .icon-button').click();
  await click('移除副本');
  await entries('topology').waitFor({ state: 'hidden' });
  assert.deepEqual(await read('网络拓扑', '保留三机.topology.json'), topology);
  await resize(375, 812);
  await shot('files-phone');
  await resize(1440, 900);
  await restart();
  await search('保留三机');
  await entries('snapshot').waitFor();
  assert.equal(await entries('topology').count(), 0);
  assert.equal(await entries('record').count(), 1);
  console.log('三类文件跨重开、只读记录、重新审阅、独立文件夹、去重、快选、外部改动、分类校验与断开保留通过');
}
