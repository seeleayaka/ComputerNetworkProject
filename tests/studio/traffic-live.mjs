import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { preparedProject, root } from './helpers.mjs';
import { Replay } from '../../studio/src/replay.js';
import { receipts } from '../../studio/src/frames.js';
import { echoStatus } from '../../studio/src/traffic.js';

export async function trafficSuite(ctx, { starts, run, atEnd, seek, open, compareLast }) {
  const { click, label, page, upload, save, shot, resize } = ctx;
  const input = JSON.parse(await readFile(join(root, 'contracts/v1/experiments/services.project.json'), 'utf8'));
  await upload(input);
  await click('信任并导入');
  await click('实验编排');
  await click('选择实验目标');
  await click('应用目标');
  const file = JSON.parse(await save());
  const upgraded = await preparedProject(page, file);
  assert.deepEqual(upgraded.flows, input.flows);
  assert.deepEqual(upgraded.actions, input.actions);
  assert.deepEqual(file.plans[0].flows, input.flows);
  Object.assign(input, upgraded);
  const flow = page.locator('[data-flow="0"]');
  await page.locator('.task-editor').filter({ has: flow }).locator('summary').first().click();
  const kind = flow.getByLabel('业务类型');
  await kind.selectOption('default');
  assert.ok(!('traffic' in JSON.parse(await save()).plans[0].flows[0]));
  await kind.selectOption('udp');
  for (const [name, value] of [['源端口', 12001], ['目的端口', 5300], ['十六进制载荷', '4c616221']]) {
    const field = flow.getByLabel(name);
    await field.fill(String(value));
    await field.press('Tab');
  }
  assert.deepEqual(await preparedProject(page, JSON.parse(await save())), input);
  assert.equal(starts(), 0);
  const normal = await run();
  assert.equal(normal.metrics.delivered, 3);
  const returned = normal.events.find(e => e.data.phase === 'returned');
  await seek(returned.seq);
  await click('协议详情');
  const panel = page.locator('#protocol [data-echo]');
  assert.match(await panel.innerText(), /102 ms/);
  await seek(returned.seq - 1);
  assert.doesNotMatch(await panel.innerText(), /102 ms/);
  await atEnd();
  assert.match(await panel.innerText(), /对端静默/);
  await click('网络工作台');
  await save('保存实验记录');
  await click('实验编排');
  await click('时序与故障');
  await page.locator('.suggestions summary').click();
  await page.locator('[data-contrast="echo-reply"]').click();
  await label('对照目标').selectOption('1');
  await click('应用对照');
  input.flows[2].traffic.reply = true;
  assert.deepEqual(await preparedProject(page, JSON.parse(await save())), input);
  assert.equal(starts(), 1);
  const changed = await run();
  assert.equal(changed.events.filter(e => e.data.phase === 'returned').length, 2);
  await compareLast();
  assert.equal(await label('比较原报').inputValue(), 'quiet · 1');
  const cursor = page.locator('.cursors > div').first();
  const ack = changed.events.findLast(e => e.data.phase === 'returned');
  await cursor.getByText('#' + ack.seq + ' ECHO', { exact: true }).click();
  assert.match(await cursor.locator('[data-echo]').innerText(), /RTT \d+ ms/);
  await cursor.getByRole('button', { name: '对照上一步' }).click();
  assert.doesNotMatch(await cursor.innerText(), /RTT \d+ ms/);
  await click('网络工作台');
  await open('traffic');
  const project = await preparedProject(page, JSON.parse(await save()));
  project.nodes.find(n => n.id === 'R3').ports.find(p => p.id === 'ppp23').mtu = 620;
  for (const nodeId of [null, 'R2', 'R3']) {
    if (nodeId) project.settings.dropOnce = { flowId: 'split', ordinal: 1, nodeId, portId: 'ppp23', fragmentIndex: 2 };
    await upload(project);
    await click('信任并导入');
    const result = await run();
    const replay = new Replay(project, ctx.messages.findLast(m => m.type === 'run.completed'));
    replay.seekTime(result.endMs);
    const packet = result.metrics.packets.find(p => p.flowId === 'split');
    const trace = replay.history(packet.traceId);
    assert.equal(packet.status, nodeId === 'R2' ? 'lost' : 'delivered');
    assert.equal(echoStatus(trace).rttMs, nodeId ? null : 1000);
    assert.deepEqual(receipts(replay, packet.traceId).gaps, nodeId === 'R2' ? [[600, 1200]] : []);
    const reply = receipts(replay, packet.traceId, 'reply');
    assert.deepEqual(reply?.gaps, nodeId === 'R2' ? undefined : nodeId ? [[600, 1200]] : []);
    await seek(trace.at(-1).seq);
    await click('协议详情');
    assert.equal(await page.locator('.receipts').count(), reply ? 2 : 1);
    if (reply) {
      await shot('echo-' + (nodeId || 'both'));
      await seek(reply.pieces[0].seq - 1);
      assert.match(await page.locator('[data-direction=reply]').innerText(), /\[0, 1480\)/);
      assert.match(await page.locator('[data-direction=request]').innerText(), /已完成/);
    }
  }
  await resize(680, 780);
  console.log('同网三流、应答对照、RTT 回退、两向分片与双侧丢片通过');
}
