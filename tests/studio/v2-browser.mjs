import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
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
    const snapshot = JSON.parse(await save());
    assert.equal(snapshot.format, 'netlab-snapshot');
    assert.ok(snapshot.plans.some(p => p.id === request.planId));
    await upload(snapshot, name + '.snapshot.json');
    await click('信任并导入');
    assert.equal(starts(), before);
    const actual = await run();
    assert.deepEqual(actual.events, events);
    assert.equal(starts(), before + 1);
    await click('跳到终点');
    const saved = JSON.parse(await save('保存实验记录'));
    assert.equal(saved.format, 'netlab-record');
    assert.deepEqual(saved.message.payload.events, events);
    if (await btn('返回草稿').isVisible()) await click('返回草稿');
    console.log(name, events.length, '个事件一致');
  }
}
