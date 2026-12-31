import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Replay } from '../../studio/src/replay.js';
import { root } from './helpers.mjs';

const folder = process.env.STUDIO_V2_EXAMPLES || join(root, 'build', 'prob-examples');
const example = async (name, type) => JSON.parse(await readFile(join(folder, name + '.' + type + '.json'), 'utf8'));
const scenarios = 'first blocked port direction off recovery timed flush rip'.split(' ');

export async function v2Browser(ctx, run) {
  const { click, page, btn, upload, save, messages, shot } = ctx;
  const starts = () => messages.filter(m => m.type === 'run.start').length;
  for (const name of scenarios) {
    const file = await example(name, 'record');
    const before = starts();
    console.log('验证记录', name);
    await upload(file, name + '.record.json');
    await btn('返回草稿').waitFor();
    assert.equal(await page.locator('.project-heading h1').innerText(), file.name);
    assert.equal(await btn('重命名工程').count(), 0, '只读实验记录不能改写草稿标题');
    assert.match(await page.locator('.objective-line').innerText(), /实验配置|研究重点/);
    await click('跳到终点');
    await click('更多');
    await click('当前观测');
    await page.locator('[data-observations]').waitFor();
    const events = file.message.payload.events;
    assert.equal(await page.locator('[data-total=blocked]').innerText(), String(events.filter(e => e.kind === 'BLOCKED').length));
    assert.match(await page.locator('[data-observations]').innerText(), new RegExp('#' + events.length + ' '));
    if (name === 'blocked') await shot('v2-blocked');
    await page.keyboard.press('Escape');
    await click('返回草稿');
    assert.equal(starts(), before);
    const request = await example(name, 'prepare');
    await upload(request, name + '.prepare.json');
    await click('信任并导入');
    await btn('运行').waitFor();
    assert.equal(starts(), before);
    const title = name === 'first' ? '课堂实验 · 首次交付' : name;
    if (name === 'first') {
      await click('重命名工程');
      await ctx.label('工程名称').fill(title);
      await ctx.label('工程名称').press('Enter');
    }
    const download = page.waitForEvent('download');
    const snapshot = JSON.parse(await save());
    const savedName = (await download).suggestedFilename();
    if (name === 'first') assert.equal(savedName, title + '.snapshot.json');
    assert.equal(snapshot.format, 'netlab-snapshot');
    assert.ok(snapshot.plans.some(p => p.id === request.planId));
    if (request.temporary) {
      const original = snapshot.plans.find(p => p.id === request.planId);
      assert.deepEqual(original, request.snapshot.plans.find(p => p.id === request.planId));
    }
    await upload(snapshot, name === 'first' ? savedName : name + '.snapshot.json');
    if (snapshot.plans.length > 1) await click('打开编排');
    await click('信任并导入');
    await btn('重命名工程').waitFor();
    assert.equal(await btn('重命名工程').textContent(), title);
    assert.equal(starts(), before);
    const actual = await run();
    assert.deepEqual(actual.events, events);
    assert.equal(starts(), before + 1);
    const project = messages.findLast(m => m.type === 'run.start').payload.project;
    const tamper = {
      blocked: ['BLOCKED', e => { e.nodeId = 'B'; }],
      port: ['CONTROL', e => { e.data.command.up = true; }],
      timed: ['TRIGGER', e => { e.parentSeq--; }],
      off: ['PROTOCOL_OFF', e => { e.data.controlSeq++; }],
    }[name];
    if (tamper) {
      const copy = structuredClone(file.message);
      assert.doesNotThrow(() => new Replay(project, copy));
      tamper[1](copy.payload.events.find(e => e.kind === tamper[0]));
      assert.throws(() => new Replay(project, copy), /阻塞位置|动态操作与计划|条件触发依据|角色未在本机关闭/);
    }
    await click('跳到终点');
    const saved = JSON.parse(await save('保存实验记录'));
    assert.equal(saved.format, 'netlab-record');
    assert.deepEqual(saved.message.payload.events, events);
    if (await btn('返回草稿').isVisible()) await click('返回草稿');
    console.log(name, events.length, '个事件一致');
  }
  await roundTripPlans(ctx);
  const record = await example('timed', 'record');
  await upload(record, '带条件.record.json');
  await click('用快照新建');
  await click('仅导入草稿');
  const copy = JSON.parse(await save());
  assert.equal(copy.plans.length, 2);
  assert.deepEqual(copy.plans[0].controls, record.request.temporary.controls);
  assert.deepEqual(copy.plans[1], record.request.snapshot.plans[0]);
  assert.equal(starts(), scenarios.length);

}

async function roundTripPlans({ click, upload, fill, label, save, messages, page }) {
  const before = messages.filter(m => m.type === 'run.start').length;
  const source = (await example('first', 'prepare')).snapshot;
  await upload(source, '单帧.snapshot.json');
  await click('仅导入草稿');
  await click('实验编排');
  await click('管理编排');
  await fill('编排名称', '保留一帧');
  await click('保存当前编排');
  await page.locator('[aria-label=尚未保存]').waitFor();
  await page.getByRole('button', { name: '添加以太网帧', exact: true }).waitFor();
  await fill('次数', 2);
  const copy = JSON.parse(await save());
  assert.deepEqual(copy.plans.map(p => p.inputs[0].count), [2, 1]);
  await click('管理编排');
  await click('载入 保留一帧');
  await page.waitForFunction(() => document.querySelector('[aria-label=次数]')?.value === '1');
  await click('撤销 (Ctrl+Z)');
  assert.equal(await label('次数').inputValue(), '2');
  assert.deepEqual(JSON.parse(await save()), copy);
  await click('重做 (Ctrl+Y)');
  assert.equal(await label('次数').inputValue(), '1');
  await click('管理编排');
  await label('选择其他快照').setInputFiles({ name: '单帧.snapshot.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(source)) });
  await fill('另存为', '其他快照的帧');
  await click('核对并导入');
  await page.locator('#modal[open]').waitFor({state:'hidden'});
  await page.locator('[aria-label=尚未保存]').waitFor();
  const result = JSON.parse(await save());
  assert.deepEqual(result.plans.map(p => p.inputs[0].count), [2, 1, 1]);
  await upload(result, '三套编排.snapshot.json');
  await label('选择编排').selectOption('first');
  await click('打开编排');
  await click('仅导入草稿');
  assert.deepEqual(JSON.parse(await save()), result);
  assert.equal(messages.filter(m => m.type === 'run.start').length, before);
  console.log('多编排来回切换、撤销重做、跨快照导入与重开均无改写或运行');
}

export async function controlsBrowser(ctx, run) {
  const { page, click, upload, save, fill, label, shot } = ctx;
  for (const name of ['port', 'direction', 'off', 'recovery', 'timed', 'flush']) {
    console.log('从空时序编排', name);
    const { snapshot, temporary } = await example(name, 'prepare');
    await upload(snapshot);
    await click('信任并导入');
    await click('实验编排');
    await click('时序与故障');
    for (const command of temporary.controls) {
      await click('添加动态操作');
      await label('操作类型').selectOption(command.kind);
      const text = command.nodeId + ' · ' + (command.portId || command.protocol.toUpperCase());
      const option = (await label('操作对象').locator('option').allTextContents()).find(v => v.startsWith(text));
      assert.ok(option, '缺少 ' + text);
      await label('操作对象').selectOption({ label: option });
      if (command.enabled) await label('动作结果').selectOption('true');
      if (command.when) await page.locator('#modal [aria-label=触发方式]').selectOption(command.when.event);
      await fill(command.when ? '命中后延时 (ms)' : '执行时刻 (ms)', command.tMs);
      await click('加入时序');
    }
    assert.equal(await page.locator('[data-control]').count(), temporary.controls.length);
    const saved = JSON.parse(await save());
    assert.deepEqual(saved.plans[0].controls, temporary.controls);
    const actual = await run(), expected = (await example(name, 'record')).message.payload;
    assert.deepEqual(actual.events, expected.events);
    await click('跳到终点');
    if (name === 'timed' || name === 'recovery') {
      const cursor = async (seq, stops) => {
        await label('事件序号').fill(String(seq));
        await label('事件序号').press('Enter');
        await click('更多');
        await click('当前观测');
        await page.locator('[data-observations]').waitFor();
        assert.equal(await page.locator('[data-stop]').count(), stops);
        await page.keyboard.press('Escape');
      };
      await cursor(47, name === 'timed' ? 0 : 1);
      await cursor(48, name === 'timed' ? 1 : 0);
      await click('分步动画');
      assert.match(await page.locator('.lesson-item.picked').innerText(), /#48/);
      await click('定位到工作台');
      assert.equal(await label('事件序号').inputValue(), '48');
      await cursor(47, name === 'timed' ? 0 : 1);
      if (name === 'timed') await shot('v2-trigger');
    }
    console.log(name, '由界面配置并复现', actual.events.length, '条事件');
  }
}

export async function parametersBrowser(ctx, run) {
  const { page, click, label, fill, upload, save, shot } = ctx;
  const load = async name => {
    const { snapshot } = await example(name, 'prepare');
    await upload(snapshot);
    await click('信任并导入');
  };
  const local = async (device, protocol) => {
    await click(device);
    await click('本机协议');
    await page.locator('[data-group=' + protocol + ']').click();
    await page.locator('.protocol-settings summary').click();
  };
  await load('rip');
  await local('路由器 R1', 'rip');
  const old = await label('通告周期').inputValue();
  await fill('通告周期', 1500);
  await label('触发更新').selectOption('false');
  assert.match(await page.locator('#modal [role=status]').innerText(), /2 项本机参数/);
  await shot('v2-settings');
  await click('取消');
  const original = JSON.parse(await save());
  assert.equal(original.project.runtime.devices?.R1?.rip?.periodMs, undefined);
  await local('路由器 R1', 'rip');
  assert.equal(await label('通告周期').inputValue(), old);
  await fill('通告周期', 1500);
  await label('触发更新').selectOption('false');
  await click('应用到本机');
  const changed = JSON.parse(await save());
  assert.deepEqual(changed.project.runtime.devices.R1.rip, { periodMs: 1500, triggeredUpdates: false });
  const result = await run();
  const tx = result.events.filter(e => e.nodeId === 'R1' && e.kind === 'RIP_TX');
  assert.ok(tx.some((e, i) => tx.slice(0, i).some(a => e.tMs - a.tMs === 1500)));
  await local('路由器 R1', 'rip');
  await click('恢复默认 通告周期');
  await click('恢复默认 触发更新');
  await click('应用到本机');
  const restored = JSON.parse(await save());
  assert.equal(restored.project.runtime.devices?.R1, undefined);
  assert.deepEqual((await run()).events, (await example('rip', 'record')).message.payload.events);
  await load('flush');
  await local('主机 A', 'arp');
  await fill('ARP 重试次数', 2);
  await fill('ARP 应答等待', 75);
  await click('应用到本机');
  const current = JSON.parse(await save());
  assert.deepEqual(current.project.runtime.devices.A.arp, { retries: 2, timeoutMs: 75 });
  assert.equal(current.project.runtime.devices.B, undefined);
  assert.ok((await run()).events.some(e => e.kind === 'ARP'));
  console.log('单机 RIP 周期与触发更新、取消、恢复继承、全轮复现和 ARP 参数隔离通过');
}
