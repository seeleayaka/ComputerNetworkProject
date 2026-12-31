import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { preparedProject, root } from './helpers.mjs';
import { captureAt, verifySources } from '../../studio/src/capture.js';
import { Replay } from '../../studio/src/replay.js';

export async function captureSuite(ctx, { run, seek, until }) {
  const { page, click, label, upload, save, messages, shot, fill, events } = ctx;
  const load = async name => JSON.parse(await readFile(join(root, 'scenarios', name + '.json'), 'utf8'));
  const project = await load('traffic.project');
  project.protocols = await load('standard.library');
  delete project.settings.captureInputs;
  await upload(project);
  await click('信任并导入');
  await click('实验编排');
  await click('时序与故障');
  await page.locator('.time-setup summary').click();
  await label('记录协议输入').check();
  project.settings.captureInputs = true;
  project.runtime ??= { addressing: 'legacy' };
  assert.deepEqual(await preparedProject(page, JSON.parse(await save())), project);
  const result = await run();
  const message = messages.findLast(m => m.type === 'run.completed');
  const replay = new Replay(project, message);
  await verifySources(project, result);
  const seen = new Set();
  let count = 0;
  for (const e of replay.decisions) {
    const rip = e.kind === 'RIP_RX';
    for (const [index, row] of (rip ? e.data.entries : [e.data]).entries()) {
      const entry = rip ? index : undefined;
      replay.seek(e.seq - 1);
      assert.throws(() => captureAt(replay, e, entry));
      replay.seek(e.seq);
      const item = captureAt(replay, e, entry);
      assert.equal(item.programId, row.programId);
      assert.deepEqual(item.case.inputs, row.inputs);
      assert.notEqual(item.case.inputs, row.inputs);
      seen.add([item.case.protocol, item.case.role, item.case.callback].join('/'));
      count++;
    }
  }
  assert.equal(seen.size, 17);
  const trials = () => messages.filter(m => m.type === 'protocol.test');
  const trial = async () => {
    const pos = messages.length;
    await click('试运行');
    const last = () => messages.slice(pos).find(m => ['protocol.completed', 'run.error'].includes(m.type));
    await until(last);
    assert.equal(last().type, 'protocol.completed', last().payload.message);
    return last().payload;
  };
  const rip = replay.decisions.find(e => e.kind === 'RIP_RX' && e.data.entries.length > 1);
  const pick = e => e.kind === 'PROTOCOL' && e.data.callback === 'on_resolve' && e.data.action === 'request';
  for (const [e, entry] of [[replay.decisions.find(pick)], [replay.decisions.find(e => e.kind === 'SWITCH')],
    [rip, 0], [rip, 1], [replay.decisions.find(e => e.data.inputs?.pieces?.length)]]) {
    replay.seek(e.seq);
    const record = captureAt(replay, e, entry);
    await seek(e.seq);
    const before = trials().length;
    await page.locator('.returned .capture-tools button').nth(entry ?? 0).click();
    await page.locator('.trial-origin').waitFor();
    await click('试运行');
    await click('确认信任源码');
    assert.equal(trials().length, before);
    const actual = await trial();
    assert.deepEqual(trials().at(-1).payload.case, record.case);
    assert.equal(actual.programId, record.programId);
    assert.deepEqual(actual.result, record.result);
    assert.doesNotMatch(await page.locator('.field-diff').innerText(), /不同/);
    if (pick(e)) {
      await fill('target_ip', await label('local_ip').inputValue());
      assert.equal((await trial()).result.action, 'skip');
      assert.match(await page.locator('.field-diff').innerText(), /不同/);
      await shot('captured-arp');
      await click('恢复采集输入');
      assert.equal(await label('target_ip').inputValue(), record.case.inputs.target_ip);
    }
    await click('返回原回放');
    assert.equal(await events(), String(e.seq));
    assert.deepEqual(await preparedProject(page, JSON.parse(await save())), project);
  }
  console.log(count, '次采集、17 个回调、5 条浏览器复测与 ARP 单变量对照通过');
}
