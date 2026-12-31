import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { preparedProject, root } from './helpers.mjs';
import { Draft, addNodes, connect, byId, templates } from '../../studio/src/project.js';

const records = resolve(process.env.STUDIO_RECORDINGS || join(root, '..'));
const read = async file => JSON.parse((await readFile(join(records, file + '.json'), 'utf8')).replace(/^\uFEFF/, ''));
const bundle = (project, message) => ({ format: 'python-lab-replay', version: 1, project, message });
const host = nodeId => ({ nodeId, portId: 'eth0' });

export async function guardSuite(ctx, { starts, run, atEnd }) {
  const { page, click, save, upload, label, btn, wait, events } = ctx;
  const manifest = await read('manifest');
  assert.ok(manifest.recordingsStatus === 'verified' || manifest.status === 'verified');
  const draft = async () => JSON.parse(await save());
  const open = async (p, trusted = false) => {
    if (trusted) {
      assert.equal(p.protocols, undefined);
      assert.ok((p.programs ?? []).every(code => templates.some(t => t.source === code.source)));
    }
    const count = starts();
    if (await btn('返回草稿').count()) await click('返回草稿');
    await upload(p);
    if (['python-lab-replay', 'netlab-record'].includes(p.format)) await btn('返回草稿').waitFor();
    else await click(trusted ? '信任并导入' : '仅导入草稿');
    assert.equal(starts(), count);
  };
  const rejected = async (input, reason) => {
    const before = await draft();
    const count = starts();
    await upload(input);
    await wait('.notice-bar.error');
    assert.match(await page.locator('.notice-bar.error').innerText(), reason);
    await click('关闭提示');
    assert.deepEqual(await draft(), before);
    assert.equal(starts(), count);
  };

  const p = new Draft().data;
  addNodes(p, { host: 3 });
  connect(p, host('H1'), host('H2'));
  p.actions.push({ linkId: 'L1', tMs: 100, up: false });
  p.flows.push({ id: 'F1', source: 'H1', target: 'H3', startMs: 250, intervalMs: 500,
    count: 1, ipBytes: 128, ttl: 64, df: false });
  p.settings.coldArp = true;
  await open(p, true);
  const start = await draft();
  assert.equal(start.format, 'netlab-snapshot');
  assert.deepEqual(start.plans[0].actions, p.actions);
  await btn('链路 L1').press('Enter');
  await page.keyboard.press('Delete');
  await click('确认删除');
  await click('撤销 (Ctrl+Z)');
  assert.deepEqual(await draft(), start);
  await click('重做 (Ctrl+Y)');
  await click('连接设备 (C)');
  await click('主机 H1');
  await click('主机 H3');
  const replaced = await draft();
  assert.equal(replaced.project.links[0].id, 'L2');
  assert.deepEqual(replaced.plans[0].actions, p.actions);
  await open(replaced, true);
  assert.ok(await btn('运行').isDisabled());
  await click('实验编排');
  await click('时序与故障');
  assert.equal(await label('定时链路').inputValue(), 'L1');
  await ctx.shot('guard-link');
  await label('定时链路').selectOption('L2');
  const failed = await run();
  assert.equal(failed.metrics.packets[0].reason, 'link_down');
  await click('实验编排');
  await click('时序与故障');
  await click('删除动作 1');
  const delivered = await run();
  assert.equal(delivered.metrics.delivered, 1);
  await draft();
  console.log('X-01 · 旧动作失效。手动重选 L2 后 link_down，删除动作后交付', delivered.metrics.packets[0].doneMs, 'ms');

  const direct = await read('source-results/direct.project');
  const success = await read('source-results/direct');
  const mask = await read('source-results/mask16');
  const automatic = structuredClone(direct);
  const source = automatic.flows[0].source;
  byId(automatic.nodes, source).ports[0].bits = null;
  await open(automatic, true);
  const original = await draft();
  assert.equal(byId(original.project.nodes, source).ports[0].bits, null);
  await rejected(mask, /bits.*装配不符/);
  await rejected(bundle(automatic, mask), /bits.*装配不符/);
  await upload(success);
  await click('确认配对');
  await atEnd();
  assert.equal(await events(), '44');
  const saved = JSON.parse(await save('保存实验记录'));
  assert.equal(saved.format, 'python-lab-replay');
  await open(saved);
  assert.deepEqual(await draft(), original);
  await click('返回草稿');
  // Clear the in-memory directory. The manual pairing must stay exportable
  // without claiming the v2 input was verified when re-opened in a new tab.
  await page.reload();
  await page.getByRole('status', { name: '本机已连接' }).waitFor();
  await open(saved);
  await click('仪表查看');
  await click('实验记录');
  const download = page.waitForEvent('download');
  await page.locator('.record-row').getByRole('button', { name: /下载记录/ }).click();
  assert.deepEqual(JSON.parse(await readFile(await (await download).path(), 'utf8')), saved);
  await click('网络工作台');
  await open(automatic, true);
  const recomputed = await run();
  assert.equal(recomputed.metrics.delivered, 1);
  assert.equal(recomputed.metrics.packets[0].doneMs, 910);
  assert.equal(recomputed.events.length, 44);
  await atEnd();
  await rejected(mask, /bits.*装配不符/);
  assert.equal(await events(), '44');
  await open(direct);
  await rejected(mask, /配置不符/);
  await upload(success);
  await click('确认配对');
  for (const id of [source, direct.flows[0].target]) {
    const autoIp = structuredClone(direct);
    byId(autoIp.nodes, id).ports[0].ip = null;
    await open(autoIp);
    await rejected(success, /ip.*装配不符/);
    await rejected(bundle(autoIp, success), /ip.*装配不符/);
  }
  console.log('X-03 · 自动和显式 /24、/16 错配、两端自动 IP、保存重开与重算 910 ms 通过');

  // A real plan can finish after the operator has switched drafts.
  await open(automatic);
  let resume;
  const hold = new Promise(resolve => { resume = resolve; });
  const plan = '**/api/v1/plan';
  await page.route(plan, async route => { await hold; await route.continue(); }, { times: 1 });
  const request = page.waitForRequest(plan);
  await upload(success);
  await request;
  await click('新建工程');
  const completed = page.waitForResponse(plan);
  resume();
  await (await completed).finished();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await btn('确认配对').count(), 0);
  assert.equal(await page.locator('#modal[open], .notice-bar.error').count(), 0);
  assert.deepEqual((await draft()).project.nodes, []);
  console.log('X-03 · 预检期间切换草稿，迟到的响应被丢弃');

  let count = 0, packets = 0;
  for (const dir of ['source-results', 'source-roles']) {
    const files = await readdir(join(records, dir));
    for (const file of files.filter(name => name.endsWith('.project.json'))) {
      const key = dir + '/' + file.slice(0, -'.project.json'.length);
      const project = await read(key + '.project');
      const message = await read(key);
      await open(bundle(project, message));
      await atEnd();
      assert.equal(Number(await events()), message.payload.events.length, file);
      await click('仪表查看');
      await click('实验记录');
      const row = page.locator('.record-row').filter({ has: page.locator('.row-link[aria-current=true]') });
      assert.equal(await row.locator('.row-link').getAttribute('title'), message.runId);
      assert.ok(await row.getByRole('checkbox').isEnabled());
      await click('网络工作台');
      count++;
      packets += message.payload.metrics.packets.length;
    }
  }
  assert.equal(count, 25);
  await click('仪表查看');
  await click('实验记录');
  assert.equal(await page.locator('.record-row').count(), 10);
  await label('选择记录 1').check();
  await click('实验记录下一页');
  assert.equal(await page.locator('.record-row input:checked').count(), 0);
  await label('选择记录 11').check();
  assert.equal(await page.locator('.record-picks button').count(), 2);
  await click('对比');
  await wait('.comparison');
  await click('实验记录');
  await page.locator('.record-picks button').first().click();
  await page.locator('.record-picks button').first().click();
  await label('搜索实验记录').fill('无此记录');
  assert.equal(await page.locator('.record-row').count(), 0);
  await label('搜索实验记录').fill('');
  await click('网络工作台');
  const valid = bundle(await read('source-results/programmable.project'), await read('source-results/programmable'));
  await open(valid.project);
  await open(valid);
  await atEnd();
  const broken = structuredClone(valid);
  broken.message.payload.metrics.packets[2].path = ['PC-A', 'R4', 'PC-B'];
  await rejected(broken, /\/payload\/metrics\/packets\/2\/path\/1/);
  await rejected(broken.message, /\/payload\/metrics\/packets\/2\/path\/1/);
  assert.equal(Number(await events()), valid.message.payload.events.length);
  // Re-download the actual recording. The redesigned UI intentionally
  // has no CSV format picker. Check the full per-packet path and cursor.
  const exportPaths = async archive => {
    await click('仪表查看');
    await click('实验记录');
    const row = page.locator('.record-row').filter({ has: page.locator('.row-link[aria-current=true]') });
    const downloaded = page.waitForEvent('download');
    await row.getByRole('button', { name: /下载记录/ }).click();
    const file = JSON.parse(await readFile(await (await downloaded).path(), 'utf8'));
    assert.deepEqual(file.message, archive.message);
    if (file.format === 'netlab-record') {
      assert.deepEqual(await preparedProject(page, file), { ...archive.project, runtime: { addressing: 'legacy' } });
    } else assert.deepEqual(file, archive);
    await click('网络工作台');
    return file.message.payload.metrics.packets.map(p => p.path.join(' -> ')).join('\n');
  };
  const paths = await exportPaths(valid);
  assert.ok(paths.includes('PC-A -> S1 -> R1 -> R2 -> R3 -> R4 -> S2 -> PC-B'));
  assert.ok(!paths.includes('PC-A -> R4 -> PC-B'));
  console.log('X-03、X-04 · 实际预检', count, '份正常回放、', packets, '份原报。两种坏路径均拒绝，旧轮实验记录 完整');

  // Leave the cursor on the causal DROP, not the terminal event or the start.
  const ttl = bundle(await read('source-results/ttl1.project'), await read('source-results/ttl1'));
  for (const [record, reason] of [[ttl, 'ttl_expired'], [valid, 'df_mtu']]) {
    const { metrics, events: history } = record.message.payload;
    const index = metrics.packets.findIndex(p => p.reason === reason && !p.fragments);
    assert.ok(index >= 0);
    const { traceId, path } = metrics.packets[index];
    const drop = history.find(e => e.traceId === traceId && e.kind === 'DROP' && e.data.reason === reason);
    await open(record.project);
    await open(record);
    await ctx.fill('事件序号', drop.seq);
    const before = await exportPaths(record);
    assert.ok(before.includes(path.join(' -> ')));
    const pointer = new RegExp(`/payload/metrics/packets/${index}/path(?!/)`);
    for (const keep of [1, path.length - 1]) {
      const damaged = structuredClone(record);
      damaged.message.payload.metrics.packets[index].path = path.slice(0, keep);
      for (const input of [damaged, damaged.message]) {
        await rejected(input, pointer);
        assert.equal(await events(), String(drop.seq));
        assert.equal(await exportPaths(record), before);
      }
    }
  }
  assert.equal(starts(), 3);
  console.log('X-07 · TTL 耗尽、DF 超 MTU 的 8 次截短导入均被拒绝，草稿、丢弃事件游标和实验记录不变');
}
