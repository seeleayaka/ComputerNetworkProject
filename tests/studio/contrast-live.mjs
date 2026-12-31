import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { preparedProject, root } from './helpers.mjs';
import { extendedCampus, routedPair } from './contrast-fixture.mjs';
import { programmable, samples } from '../../studio/src/library.js';
import { templates } from '../../studio/src/project.js';
import { differences } from '../../studio/src/report.js';

// Exercise the drop control first, while the matching baseline is still the current run.
const groups = [
  ['roles', 'two-host', [['arp-quiet', 'quiet', 'data · 1']]],
  ['results', 'lan3', [['bridge-flood', 'lan3-flood', 'flow-A-B · 1']]],
  ['results', 'direct', [['ttl-one', 'ttl1', 'data · 1'], ['prefix-16', 'mask16', 'data · 1']]],
  ['results', 'campus', [
    ['drop-second', 'missing', 'data · 13'], ['rip-reject', 'campus-reject', 'data · 13'],
    ['mtu-1500', 'mtu1500', 'data · 13'], ['df', 'df', 'data · 13'],
  ]],
  ['results', 'programmable', [
    ['drop-second', 'program-missing', 'split · 1'], ['arp-off', 'program-quiet', 'normal · 1'],
  ]],
];

const records = resolve(process.env.STUDIO_RECORDINGS || join(root, '..'));
const read = async file => JSON.parse((await readFile(join(records, file + '.json'), 'utf8')).replace(/^\uFEFF/, ''));
const write = (name, obj) => writeFile(join(root, 'studio/build/screenshots', name + '.json'), JSON.stringify(obj, null, 2) + '\n');
const known = new Set([...templates, ...samples.arp.project.protocols.programs,
  ...programmable.protocols.programs].map(item => item.source));

export async function contrastSuite(ctx, { starts, trust, run, atEnd, cleanShot, evidence }) {
  const manifest = await read('manifest');
  assert.ok(manifest.recordingsStatus === 'verified' || manifest.status === 'verified', '请先完成三方回放核对');
  const { page, click, label, btn, messages, upload, save } = ctx;
  const draft = async () => {
    const { runtime, ...project } = await preparedProject(page, JSON.parse(await save()));
    assert.deepEqual(runtime, { addressing: 'legacy' });
    return project;
  };
  const control = key => page.locator(`button[data-contrast="${key}"]:visible:enabled`);
  const rounds = [], pairs = [];
  const open = async (project, name) => {
    const count = starts();
    for (const code of [...project.programs ?? [], ...project.protocols?.programs ?? []]) {
      assert.ok(known.has(code.source), '禁止在自动信任测试中运行未知程序');
    }
    await upload(project, name + '.project.json');
    await click('信任并导入');
    assert.equal(starts(), count);
    assert.deepEqual(await draft(), project);
  };
  const execute = async (id, expected) => {
    const count = starts();
    const result = await run();
    assert.equal(starts(), count + 1);
    if (expected) {
      const reference = (await read(expected)).payload;
      const fields = new Set([...Object.keys(reference), ...Object.keys(result)]);
      assert.deepEqual([...fields].filter(k => !isDeepStrictEqual(reference[k], result[k])), [], id + ' 与 CLI 不一致');
    }
    await atEnd();
    const runId = messages.findLast(m => m.type === 'run.completed').runId;
    const { packets, ...totals } = result.metrics;
    rounds.push({ id, runId, events: result.events.length, ...totals });
    return { runId, packets, events: result.events };
  };
  const suggestions = async () => {
    await click('实验编排');
    await click('时序与故障');
    if (!await page.locator('.suggestions[open]').count()) await page.locator('.suggestions summary').click();
  };
  const restore = async () => {
    await suggestions();
    await click('还原本项');
    await click('网络工作台');
  };
  const change = async (key, project, next, index = 0) => {
    await suggestions();
    const count = starts();
    await control(key).click();
    if (index) {
      await label('对照目标').selectOption(String(index));
      await cleanShot(key === 'ttl-one' ? 'contrast-custom-preview' : 'contrast-h2-preview');
    }
    await click('应用对照');
    await click('网络工作台');
    assert.ok(await btn('回放上次结果').isVisible());
    assert.deepEqual(await draft(), next);
    const code = ['arp-quiet', 'arp-off', 'bridge-flood', 'rip-reject'].includes(key);
    assert.equal(await btn('待审阅').isVisible(), code);
    if (code) await trust();
    assert.equal(starts(), count, '编辑或信任不应触发仿真');
    const delta = differences(project, next);
    assert.equal(delta.length, 1);
    return delta[0][0];
  };
  const compare = async (baseline, current, id, field, packet) => {
    await save('保存实验记录');
    await click('仪表查看');
    await click('实验记录');
    while (await page.locator('.record-picks button').count()) await page.locator('.record-picks button').first().click();
    for (const check of (await page.locator('.record-row input:checked').all()).reverse()) await check.uncheck();
    for (const record of [baseline, current]) {
      if (await label('搜索实验记录').count()) await label('搜索实验记录').fill(record.runId);
      const row = page.locator('.record-row').filter({ has: page.locator('[title="' + record.runId + '"]') });
      await row.getByRole('checkbox').check();
    }
    await click('对比');
    const comparison = page.locator('.comparison');
    const text = await comparison.innerText();
    assert.ok(text.includes(baseline.runId) && text.includes(current.runId), '轮次错配');
    assert.match(text, /输入差异\s*·\s*1 项/);
    assert.ok(text.includes(field), field);
    if (id === 'lan3-flood') assert.match(text, /p1、p3/);
    await label('比较原报').selectOption(packet);
    const details = await comparison.innerText();
    if (id === 'lan3-flood') {
      assert.match(details, /v1 · flood-v1/);
      assert.match(details, /p2、p3/);
    }
    if (id === 'mask16') {
      assert.ok(details.includes('ARP 查询 192.168.10.1'));
      assert.ok(details.includes('ARP 查询 192.168.20.10'));
    }
    if (id === 'campus-reject') {
      assert.match(details, /RIP 接收决策/);
      assert.match(details, /install · /);
      assert.match(details, /ignore · 实验拒绝备用通告/);
    }
    if (id.endsWith('missing')) assert.match(details, /reassembly_timeout|重组超时/);
    if (['lan3-flood', 'mask16', 'campus-reject', 'missing', 'custom-after', 'h2-missing'].includes(id)) {
      await cleanShot('contrast-' + id);
    }
    const selected = [baseline, current].map(({ packets }) =>
      packets.find(p => p.flowId + ' · ' + p.ordinal === packet));
    assert.ok(selected.every(Boolean));
    pairs.push({ id, field, packet, baseline: baseline.runId, current: current.runId, selected });
    await click('网络工作台');
  };

  for (const [dir, base, variants] of groups) {
    const file = name => 'source-' + dir + '/' + name;
    const project = await read(file(base) + '.project');
    await open(project, base);
    const baseline = await execute(base, file(base));
    await save('保存实验记录');
    for (const [key, id, packet] of variants) {
      const next = await read(file(id) + '.project');
      const field = await change(key, project, next);
      const current = await execute(id, file(id));
      await compare(baseline, current, id, field, packet);
      await restore();
      assert.deepEqual(await draft(), project);
      if (await btn('待审阅').isVisible()) await trust();
      console.log('单变量对照通过', id, field, packet);
    }
  }

  const project = routedPair();
  await open(project, '双向通信');
  const before = await execute('custom-before');
  await write('custom-before.project', await draft());
  await save('保存实验记录');
  await cleanShot('contrast-custom-before');
  const next = structuredClone(project);
  next.flows[1].ttl = 1;
  const field = await change('ttl-one', project, next, 1);
  assert.equal(field, '/flows/reply/ttl');
  await write('custom-after.project', await draft());
  const after = await execute('custom-after');
  assert.deepEqual(before.packets.map(p => p.status), ['delivered', 'delivered']);
  assert.deepEqual(after.packets.map(p => p.status), ['delivered', 'lost']);
  assert.match(after.packets[1].reason, /ttl/i);
  await cleanShot('contrast-custom-result');
  await compare(before, after, 'custom-after', field, 'reply · 1');
  await click('撤销 (Ctrl+Z)');
  assert.deepEqual(await draft(), project);

  const extended = extendedCampus();
  const archive = async name => {
    await write(name + '.replay', JSON.parse(await save('保存实验记录')));
  };
  await open(extended, 'H2 到 PC-B');
  await write('h2-before.project', await draft());
  const initial = await execute('h2-before');
  await archive('h2-before');
  const [cut, restored] = initial.events.filter(e => e.kind === 'LINK' && e.data.linkId === 'R1-R4');
  assert.ok(!cut.data.up && restored.data.up);
  const phase = [0, 0, 0];
  for (const p of initial.packets) {
    assert.deepEqual(p.path, ['H2', 'S3', 'R5', 'R2', 'R3', 'R4', 'S2', 'PC-B']);
    assert.equal(p.status, 'delivered');
    phase[Number(p.sentMs >= cut.tMs) + Number(p.sentMs >= restored.tMs)]++;
  }
  assert.deepEqual(phase, [10, 12, 8]);
  const splits = initial.events.filter(e => e.kind === 'SPLIT');
  const index = splits.findIndex(e => e.tMs > cut.tMs && e.tMs < restored.tMs);
  const split = splits[index], original = initial.packets.find(p => p.traceId === split.traceId);
  await ctx.fill('事件序号', split.seq);
  await save('保存实验记录');
  await cleanShot('contrast-h2-route');
  const modified = structuredClone(extended);
  modified.settings.dropOnce = { flowId: original.flowId, ordinal: original.ordinal, nodeId: split.nodeId,
    portId: split.data.egress, fragmentIndex: 2 };
  const changed = await change('drop-second', extended, modified, index);
  await write('h2-after.project', await draft());
  const dropped = await execute('h2-missing');
  await archive('h2-after');
  assert.deepEqual(dropped.packets.filter(p => p.status === 'lost').map(p => [p.ordinal, p.reason]),
    [[original.ordinal, 'reassembly_timeout']]);
  await compare(initial, dropped, 'h2-missing', changed, original.flowId + ' · ' + original.ordinal);
  await restore();
  assert.deepEqual(await draft(), extended);
  console.log('扩展校园网 · H2 到 PC-B 断线前、断线中、恢复后', phase.join('/'), '份同路径交付。仅原报',
    original.ordinal, '第 2 片被丢弃后重组超时');
  assert.equal(starts(), rounds.length);
  await write('contrast-live', { rounds, pairs, evidence });
  console.log('M16、M17 ·', rounds.length, '轮真实运行，', pairs.length, '组逐包核对，自建双向业务流一步撤销通过');
}
