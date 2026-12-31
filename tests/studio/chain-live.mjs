import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { root } from './helpers.mjs';

export async function chainSuite(ctx, { run, seek, until }) {
  const { page, click, messages, btn, save, label, fill, upload, nodes, shot, resize, events } = ctx;
  page.setDefaultTimeout(20000);
  const requests = [];
  page.on('request', r => {
    if (/api\/v1\/(experiments|extract)/.test(r.url())) requests.push(r.url());
  });
  const sent = () => messages.filter(m => m.type === 'protocol.chain').length;
  const review = async () => {
    const count = sent();
    assert.equal(await btn('运行测试').isDisabled(), true);
    await click('审阅实验源码');
    await click('确认信任源码');
    assert.equal(sent(), count);
  };
  const execute = async (cancel = false) => {
    const offset = messages.length;
    await click('运行测试');
    if (cancel) await click('取消测试');
    const last = () => messages.slice(offset).find(m => ['protocol.chain.completed', 'run.cancelled', 'run.error'].includes(m.type));
    await until(last, 35000);
    const msg = last();
    assert.equal(msg.type, cancel ? 'run.cancelled' : 'protocol.chain.completed', msg.payload.message);
    return msg.payload.steps;
  };
  const pick = index => page.locator('[data-step="' + index + '"]').click();
  const result = page.locator('.step-result');
  const open = async id => {
    const n = sent();
    await click('选择模板');
    await page.locator('[data-experiment="' + id + '"]').click();
    await btn('审阅实验源码').waitFor();
    assert.equal(sent(), n);
    assert.ok(requests.some(url => url.endsWith('/experiments/' + id)));
  };
  assert.equal(await nodes(), 0);
  await click('协议库');
  await click('单层测试');
  await click('编辑步骤');
  for (const key of ['arp', 'ethernet', 'ppp', 'fragments']) {
    await open(key);
    await review();
    const rows = await execute();
    assert.ok(rows.every(r => r.status === 'completed' && !r.differences?.length));
    if (key === 'arp') {
      assert.deepEqual(rows.map(r => r.result.action), ['request', 'skip']);
      await fill('target_ip', rows[0].inputs.local_ip);
      assert.ok((await execute())[0].differences.includes('action'));
      assert.match(await result.innerText(), /差异/);
      const input = JSON.parse(await save('导出实验'));
      assert.equal(input.steps[0].case.inputs.target_ip, rows[0].inputs.local_ip);
      assert.equal(input.trusted, undefined);
      const before = sent();
      await upload(input, 'my.experiment.json');
      await btn('审阅实验源码').waitFor();
      assert.equal(sent(), before);
      assert.deepEqual(JSON.parse(await save('导出实验')), input);
    } else {
      const end = rows.at(-1);
      assert.equal(end.result.payload, rows[0].inputs.payload);
      await pick(rows.length - 1);
      assert.deepEqual(JSON.parse(await result.locator('[data-actual-input]').textContent()), end.inputs);
      assert.deepEqual(JSON.parse(await result.locator('[data-actual-result]').textContent()), end.result);
      if (key === 'fragments') {
        assert.deepEqual(rows.filter(r => r.protocol === 'ipv4' && r.role === 'receive').map(r => r.result.action),
          ['wait', 'wait', 'deliver']);
        await shot('chain-complete');
        await click('引用 raw');
        await label('上游步骤').selectOption(String(rows.findIndex(r => r.id === 'receive1')));
        await label('输出字段').selectOption('payload');
        await click('写入引用');
        const stopped = (await execute()).at(-1);
        assert.deepEqual([stopped.status, stopped.blockedBy, stopped.blockedField], ['blocked', 'receive1', 'payload']);
        assert.match(await result.innerText(), /receive1.payload/);
        await shot('chain-blocked');
        await resize(700, 780);
        await resize(1440, 900);
        const blocked = JSON.parse(await save('导出实验'));
        assert.equal(blocked.steps.at(-1).case.inputs.raw.$from, 'receive1');
        await fill('raw', '{"$from":"future","field":"raw"}');
        const before = sent();
        await click('运行测试');
        assert.match(await page.locator('.chain-alert').innerText(), /case\/inputs\/raw/);
        assert.equal(sent(), before);
        await upload(blocked, 'other.experiment.json');
        await click('替换测试步骤');
        await review();
        await execute(true);
        assert.equal((await execute()).at(-1).status, 'blocked');
      }
    }
  }
  assert.equal(JSON.parse(await save()).project.nodes.length, 0);
  const read = async file => JSON.parse(await readFile(join(root, 'contracts/v1', file), 'utf8'));
  const input = await read('experiments/capture.project.json');
  input.protocols = await read('protocols/arp.library.json');
  await upload(input);
  await click('信任并导入');
  const resultLive = await run();
  const e = resultLive.events.find(e => e.data.callback === 'on_resolve');
  await seek(e.seq);
  await page.locator('.returned .capture-tools button').click();
  await click('提取为测试步骤');
  await btn('审阅实验源码').waitFor();
  assert.ok(requests.some(url => url.endsWith('/extract')));
  const fromLive = JSON.parse(await save('导出实验'));
  assert.deepEqual(fromLive.steps[0].case.inputs, e.data.inputs);
  assert.equal(fromLive.steps[0].expect.action, 'request');
  await review();
  assert.deepEqual((await execute())[0].differences, []);
  await click('返回原回放');
  assert.equal(await events(), String(e.seq));
  // An archive is independent of the project and replay underneath it.
  await click('跳到终点');
  const recording = JSON.parse(await save('保存实验记录'));
  await click('新建工程');
  const empty = JSON.parse(await save());
  assert.equal(empty.project.nodes.length, 0);
  await upload(recording, '已归档.record.json');
  await btn('返回草稿').waitFor();
  await seek(e.seq);
  await click('协议决策');
  await page.locator('.returned .capture-tools button').click();
  await click('提取为测试步骤');
  if (await btn('替换测试步骤').count()) await click('替换测试步骤');
  await btn('审阅实验源码').waitFor();
  assert.deepEqual(JSON.parse(await save('导出实验')), fromLive);
  await click('返回原回放');
  assert.equal(await events(), String(e.seq));
  await click('返回草稿');
  assert.deepEqual(JSON.parse(await save()), empty);
  console.log('组合模板四组、单变量、阻塞、取消重跑、导入导出、提取及原游标检查通过');
}
