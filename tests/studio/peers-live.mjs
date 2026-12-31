import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { preparedProject, root } from './helpers.mjs';
import { layers, signalBits } from '../../studio/src/layers.js';
import { Replay } from '../../studio/src/replay.js';
import materials from '../../studio/build/materials.json' with { type: 'json' };

export async function peerSuite(ctx, { until, starts }) {
  const { page, click, btn, nodes, messages, fill, save, shot, resize } = ctx;
  page.setDefaultTimeout(25000);
  const execute = async () => {
    const first = messages.length;
    await click('运行测试');
    const completed = () => messages.slice(first).find(m => ['protocol.chain.completed','run.error'].includes(m.type));
    await until(completed, 45000);
    const {type, payload} = completed();
    assert.equal(type,'protocol.chain.completed',payload.message);
    return payload.steps;
  };
  const step = i => page.locator('[data-step="' + i + '"]').click();
  const sent = () => messages.filter(m => m.type === 'protocol.chain').length;
  const before = JSON.parse(await save());
  assert.equal(await nodes(), 0);
  for (const [layer, title,, ...templates] of layers) {
    for (const key of templates) {
      const expected = materials.experiments[key];
      await click('仪表查看');
      await page.locator('[data-layer=' + layer + ']').click();
      const count = sent();
      await page.locator('[data-peer="' + key + '"]').click();
      await btn('审阅实验源码').waitFor();
      assert.ok(await btn('运行测试').isDisabled());
      assert.deepEqual(JSON.parse(await save('导出实验')), expected);
      await click('审阅实验源码');
      await click('确认信任源码');
      assert.equal(sent(),count);
      const rows = await execute();
      assert.equal(rows.length, expected.steps.length);
      assert.ok(rows.every(r => r.status === 'completed' && !r.differences?.length && r.protocol === rows[0].protocol));
      await click('编辑步骤');
      await step(rows.length - 1);
      assert.ok((await page.locator('.step-result').innerText()).includes(title));
      const last = rows.at(-1);
      if (last.protocol === 'ipv4') {
        const header = await page.locator('.step-result [data-input=header]').innerText();
        assert.match(header,/源 IP\s+192\.0\.2\.1/);
        assert.match(header,/目的 IP\s+198\.51\.100\.2/);
        assert.doesNotMatch(header,/MAC/);
      }
      if (last.protocol === 'ethernet') {
        assert.match(await page.locator('.step-result .output-rows').innerText(), /源 MAC.*目的 MAC/s);
      }
      for (const field of ['input','result']) assert.deepEqual(
        JSON.parse(await page.locator('[data-actual-' + field + ']').textContent()),
        field === 'input' ? last.inputs : last.result);
      if (key === 'line-peer') {
        assert.equal(last.result.payload, rows[0].inputs.payload);
        assert.equal(await page.locator('.signal svg').getAttribute('aria-label'), '电平样值 ' + signalBits(last.inputs.raw));
        await resize(390,790);
        await resize(1440,900);
      }
      if (['line-peer','dns-peer','ipv4-peer'].includes(key)) await shot(key);
      await step(0);
      if (key === 'ipv4-peer') {
        const header = { ...rows[0].inputs.header, ttl:1 };
        await fill('header', JSON.stringify(header));
      } else if (key === 'dns-peer') await fill('name','changed.test');
      else if (key === 'udp-peer') await fill('dst_port', 8888);
      else await fill('payload', (rows[0].inputs.payload.startsWith('ff') ? '00' : 'ff') + rows[0].inputs.payload.slice(2));
      const again = await execute();
      assert.notDeepEqual(again[0].result, rows[0].result);
      if (key === 'ipv4-peer') assert.equal(again.at(-1).status, 'blocked');
      if (key === 'udp-peer') assert.equal(again.at(-1).result.dst_port,8888);
      if (key === 'dns-peer') assert.equal(again.at(-1).result.action, 'ignore');
      await save('导出实验');
      assert.equal(starts(), 0);
      await click('网络工作台');
      assert.deepEqual(JSON.parse(await save()), before);
      console.log(title, key, rows.length, '步、改动后', again.at(-1).status, again.at(-1).result?.action);
    }
  }
  assert.equal(sent(),14);
}

export async function serviceSuite(ctx, { run, seek, atEnd, starts }) {
  const { page, click, btn, label, upload, save, shot, fill } = ctx;
  page.setDefaultTimeout(25000);
  const basic = JSON.parse(await readFile(join(root, 'scenarios/roles-builtin.project.json'), 'utf8'));
  const load = async data => {
    const before = starts();
    await upload(data);
    await click('信任并导入');
    assert.equal(starts(), before);
  };
  const review = async () => {
    await click('待审阅');
    await click('确认信任源码');
  };
  const packet = (result, kind, phase) => result.events.find(e => e.kind === kind && e.data.phase === phase);
  const meter = async (layer,event) => {
    await click('仪表查看');
    await page.locator('[data-layer=' + layer + ']').click();
    await seek(event.seq);
    if (await btn('查看事件').count()) await click('查看事件');
    await page.locator('[data-observation="' + event.seq + '"]').waitFor();
  };
  const saved = async key => {
    const file = JSON.parse(await save('保存实验记录'));
    await writeFile(join(root,'studio/build/' + key + '.replay.json'), JSON.stringify(file));
    return file;
  };
  await load(basic);
  await click('实验编排');
  await click('选择实验目标');
  await label('最高层').selectOption('application');
  await label('测试目标').selectOption('dns');
  await click('推荐组合');
  await click('应用目标');
  await click('添加 DNS 任务');
  await fill('查询域名','peer.lab.test');
  await fill('应答 IPv4','192.0.2.11');
  await click('网络工作台');
  for (const [node,role] of [['A','发起端'],['B','应答端']]) {
    await click('主机 ' + node);
    await click('本机协议');
    await page.locator('[data-group=dns]').click();
    await label('DNS · ' + role).selectOption(node === 'A' ? '@copy' : 'dns-a-v1');
    await click('应用到本机');
  }
  await review();
  const config = await preparedProject(page, JSON.parse(await save()));
  assert.deepEqual(config.protocols.roles,{});
  assert.equal(config.protocols.programs.length,1);
  assert.equal(config.flows[0].ipBytes,59);
  const first = await run();
  const received = packet(first,'DNS','returned');
  assert.equal(received.data.address,'192.0.2.11');
  assert.deepEqual(first.events.filter(e => e.data.protocol === 'dns').map(e => e.data.programId),
    ['dns-a-v1','dns-a-v1','dns-a-v1']);
  const file = await saved('dns');
  await meter('app',received);
  const detail = page.locator('.meter-detail');
  assert.match(await detail.innerText(), /192\.0\.2\.11 · RTT \d+ ms/);
  await shot('layers-dns');
  await seek(packet(first,'DNS','reply').seq);
  assert.doesNotMatch(await detail.innerText(), /RTT \d+ ms/);
  await click('网络工作台');
  const tampered = structuredClone(file);
  packet(tampered.message.payload,'DNS','returned').data.address = '192.0.2.12';
  await upload(tampered);
  await page.locator('.notice-bar.error').waitFor();
  assert.deepEqual(await preparedProject(page, JSON.parse(await save())),config);
  await upload(file);
  await btn('返回草稿').waitFor();
  await atEnd();
  await click('返回草稿');
  const missing = structuredClone(config);
  missing.flows[0].traffic.answerIp = null;
  await load(missing);
  const second = await run();
  assert.equal(packet(second,'DNS','returned').data.address,null);
  assert.equal(second.metrics.delivered,1);
  await meter('app', packet(second,'DNS','returned'));
  assert.match(await detail.innerText(), /名称不存在 · RTT \d+ ms/);
  await click('网络工作台');
  const disabled = structuredClone(config);
  disabled.nodes.find(n => n.id === 'B').protocolRoles.dns.responder = null;
  await load(disabled);
  const third = await run();
  assert.equal(third.metrics.delivered,0);
  assert.ok(third.events.some(e => e.kind === 'PROTOCOL_OFF' && e.data.protocol === 'dns'));
  const blocked = structuredClone(config);
  blocked.nodes.find(n => n.id === 'A').protocolRoles.udp = { receive:null };
  await load(blocked);
  const failed = await run();
  assert.ok(packet(failed,'DNS','reply'));
  assert.equal(packet(failed,'DNS','returned'),undefined);
  assert.equal(failed.metrics.delivered,1);
  await atEnd();
  await meter('app', packet(failed,'DNS','reply'));
  await click('跳到终点');
  assert.match(await detail.innerText(), /未收到应答/);
  await click('网络工作台');
  console.log('DNS 设备模板、域名与长度、返回、名称不存在、关闭接收、回程失败、篡改拒绝通过');
  if (process.argv.includes('--dns-only')) return;
  await load(basic);
  await click('协议库');
  await click('数字线路');
  await click('启用模板');
  await click('应用到全局');
  await click('接收');
  await click('启用模板');
  await click('应用到全局');
  await click('网络工作台');
  const match = await preparedProject(page, JSON.parse(await save()));
  await review();
  const wave = await run();
  assert.equal(wave.metrics.delivered,1);
  const coded = wave.events.find(e => e.data.protocol === 'line' && e.data.role === 'send');
  const decoded = wave.events.find(e => e.data.protocol === 'line' && e.data.role === 'receive');
  assert.equal(coded.data.outputs.raw,decoded.data.inputs.raw);
  assert.equal(coded.data.inputs.payload,decoded.data.outputs.payload);
  const physical = await saved('line');
  for (const key of ['send', 'receive']) {
    const changed = structuredClone(physical.message);
    const { data } = changed.payload.events.find(e => e.data.protocol === 'line' && e.data.role === key);
    const values = key === 'send' ? data.outputs : data.inputs;
    values.raw = (values.raw[0] === '0' ? '1' : '0') + values.raw.slice(1);
    assert.throws(() => new Replay(match,changed), /电平/);
  }
  await meter('line',decoded);
  await page.locator('.signal svg').waitFor();
  assert.equal(await page.locator('.signal svg').getAttribute('aria-label'), '电平样值 ' + signalBits(decoded.data.inputs.raw,0,32));
  await shot('layers-line');
  await click('网络工作台');
  const mismatch = structuredClone(match);
  delete mismatch.protocols.roles.line.receive;
  await load(mismatch);
  const unpaired = await run();
  assert.equal(unpaired.metrics.delivered,0);
  assert.ok(unpaired.events.some(e => e.data.reason === 'line_decode_mismatch'));
  match.nodes[1].protocolRoles = {line:{receive:null}};
  await load(match);
  const stop = await run();
  assert.equal(stop.metrics.delivered,0);
  assert.ok(stop.events.some(e => e.kind === 'PROTOCOL_OFF' && e.data.protocol === 'line'));
  assert.equal(starts(),7);
  console.log('物理层真实样值、匹配解码、单端不匹配与关闭通过');
}
