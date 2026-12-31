import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { root } from './helpers.mjs';
import { Replay } from '../../studio/src/replay.js';

export async function extensionSuite(ctx, { run, seek, until, atEnd, starts, trust }) {
  const { page, btn, label, fill, click, shot, resize, messages, save, upload, nodes } = ctx;
  page.setDefaultTimeout(10000);
  const review = async () => {
    if (await btn('审阅程序').count()) {
      await click('审阅程序');
      await click('确认信任源码');
    }
  };
  const trial = async () => {
    await review();
    const old = messages.length;
    await click('运行测试');
    const end = () => messages.slice(old).find(m => ['extension.completed', 'run.error'].includes(m.type));
    await until(end, 30000);
    const msg = end();
    assert.equal(msg.type, 'extension.completed', msg.payload.message);
    await page.locator('.ext-preview .ext-output').waitFor();
    return msg.payload.steps.map(r => r.data);
  };
  const select = async title => {
    await click('实验');
    await click('测试单层协议');
    await click('添加 ' + title);
    await click('添加到协议库');
    await page.locator('.ext-test').waitFor();
  };
  const network = async (vlan = false) => {
    await click(vlan ? '搭建 VLAN 实验' : '搭建双机实验');
    await click('应用目标');
    await btn('分层仪表').waitFor();
    if (await btn('待审阅').count()) await trust();
    return run();
  };
  const fresh = async () => {
    await save();
    await click('新建工程');
    await btn('实验').waitFor();
    assert.equal(await nodes(), 0);
  };
  await click('实验');
  assert.ok(await btn('对比参数').isDisabled());
  assert.match(await page.locator('#modal').innerText(), /先搭建网络或打开场景/);
  await shot('experiment-actions');
  await click('搭建网络');
  assert.equal(await nodes(), 0);
  await click('实验');
  await click('测试单层协议');
  await shot('choose-layer');
  await resize(390, 844);
  await shot('choose-layer-narrow');
  await resize(1440, 900);
  await page.locator('[data-peer="ipv4-peer"]').click();
  assert.equal(await btn('运行').count(), 0);
  assert.equal(await btn('待审阅').count(), 0);
  await click('审阅实验源码');
  await click('确认信任源码');
  await fill('ttl', 1);
  await click('运行测试');
  await page.locator('[data-peer-out] .bad').first().waitFor();
  assert.match(await page.locator('[data-peer-out]').innerText(), /受阻/);
  await fill('ttl', 3);
  await click('运行测试');
  await page.getByText('与预期一致', { exact: true }).waitFor();
  await click('选择读数');
  await label('测量项').selectOption('PROTOCOL/ipv4/inputs/header/ttl');
  await click('应用');
  await page.locator('[data-channel="PROTOCOL/ipv4/inputs/header/ttl"]').waitFor();
  await shot('peer-basic');
  await resize(390, 844);
  await shot('peer-basic-narrow');
  await resize(1440, 900);
  await save('导出实验');
  await click('网络拓扑');
  await select('温度上报');
  assert.equal(starts(), 0);
  let calls = await trial();
  assert.equal(calls[0].outputs.hex, '54010700ea');
  assert.equal(calls.at(-1).observations.celsius, 23.4);
  await click('选择读数');
  await label('测量项').selectOption('EXTENSION/temperature/signal/celsius');
  await click('应用');
  await click('上一个动作');
  assert.equal(await page.locator('.measured').count(), 0);
  await click('下一个动作');
  assert.match(await page.locator('.measured').innerText(), /23.4/);
  await shot('temperature-test');
  await label('发送程序').selectOption({ index: 1 });
  calls = await trial();
  assert.equal(calls.at(-1).action, 'drop');
  await label('接收程序').selectOption({ index: 1 });
  calls = await trial();
  assert.equal(calls.at(-1).action, 'up');
  await label('发送程序').selectOption({ index: 0 });
  await label('接收程序').selectOption({ index: 0 });
  await fill('温度 (0.1 °C)', 0);
  assert.equal((await trial()).at(-1).observations.celsius, 0);
  const library = JSON.parse(await save('导出协议库'));
  assert.equal(library.extensions[0].programs.length, 2);
  const r = await network();
  assert.equal(r.metrics.delivered, 1);
  const e = r.events.find(e => e.kind === 'EXTENSION' && e.data.observations);
  assert.equal(e.data.observations.celsius, 0);
  await click('分层仪表');
  await click('应用层');
  await seek(e.seq);
  const graph = page.locator('[data-channel="EXTENSION/temperature/signal/celsius"]');
  await graph.waitFor();
  assert.match(await graph.innerText(), /0 °C/);
  await shot('temperature-meter');
  await click('选择读数');
  await label('测量项').selectOption('EXTENSION/temperature/signal/celsius');
  await label('显示方式').selectOption('bars');
  await click('应用');
  assert.equal(await graph.getAttribute('data-through'), String(e.seq));
  await seek(e.seq - 1);
  assert.equal(await graph.count(), 0);
  await seek(e.seq);
  await graph.waitFor();
  await resize(390, 844);
  await shot('temperature-meter-narrow');
  await resize(1440, 900);
  await click('查看事件');
  assert.match(await page.locator('.meter-detail').innerText(), /接收温度/);
  await click('网络拓扑');
  const p = JSON.parse(await save());
  assert.equal(p.instruments.application.kind, 'bars');
  const message = messages.findLast(m => m.type === 'run.completed');
  new Replay(p, message);
  const wrong = structuredClone(message);
  wrong.payload.events[e.seq - 1].data.observations.bad = 1;
  assert.throws(() => new Replay(p, wrong), /读数/);
  const before = starts();
  await upload({ format: 'python-lab-replay', version: 1, project: p, message });
  await click('仅导入草稿');
  await click('跳到终点');
  await click('分层仪表');
  await click('应用层');
  await graph.waitFor();
  assert.equal(starts(), before);
  await click('网络拓扑');
  await fresh();
  await upload(library, 'devices.library.json');
  await btn('审阅程序').waitFor();
  assert.equal(starts(), before);
  assert.equal((await trial()).at(-1).observations.celsius, 23.4);
  await click('网络拓扑');
  console.log('统一入口、TTL 修改、两端版本、零读数、回退、保存与离线复看、协议库导入通过');
  await fresh();
  await click('协议库');
  await click('从目录添加协议');
  await label('已收录协议').selectOption('water');
  await click('添加到协议库');
  await click('编写 Python');
  await click('复制编辑');
  const code = `INTERFACE = {
  "fields": [{"key":"depth","name":"液位","type":"u16","initial":125}],
  "signals": [{"key":"height","name":"实际高度","unit":"cm"}]
}
class Program:
    def on_send(self, fields, payload, meta):
        return dict(action="down", raw=pack_fields(fields), fields=fields)
    def on_receive(self, raw, meta):
        fields, payload = unpack_fields(raw)
        observe(height=fields["depth"] / 10)
        return dict(action="up", payload=payload, fields=fields, note="读取液位")
`;
  await page.locator('#modal .cm-content').press('Control+a');
  await page.keyboard.insertText(code);
  await label('使用新版本').selectOption('both');
  await click('保存新版本');
  await fill('液位', 426);
  assert.equal(starts(), before);
  assert.equal((await trial()).at(-1).observations.height, 42.6);
  assert.match(await page.locator('.measured').innerText(), /实际高度\s+42.6 cm/);
  await shot('first-program');
  const water = await network();
  assert.equal(water.metrics.delivered, 1);
  await atEnd();
  const saved = await save();
  await click('导出整轮记录');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: /^工程与回放/ }).click();
  const example = join(root, 'studio/build/examples');
  await mkdir(example, { recursive: true });
  await writeFile(join(example, 'water.project.json'), saved);
  const filename = join(example, 'water.replay.json');
  await (await download).saveAs(filename);
  const imported = JSON.parse(await readFile(filename, 'utf8'));
  assert.equal(imported.format, 'python-lab-replay');
  assert.deepEqual(imported.project, JSON.parse(saved));
  new Replay(imported.project, imported.message);
  await click('分层仪表');
  const waterCalls = water.events.filter(e => e.kind === 'EXTENSION' && e.data.protocol === 'water');
  await seek(waterCalls[0].seq);
  assert.equal(await btn('跟踪任务').getAttribute('aria-pressed'), 'true');
  assert.match(await page.locator('[data-overview="app"] [data-reading=input]').innerText(), /液位 426/);
  assert.match(await page.locator('[data-overview="app"] [data-reading=output]').innerText(), /01 AA · 2 B/);
  await click('应用层');
  await seek(waterCalls.at(-1).seq);
  assert.match(await page.locator('.meter-detail [data-reading=input]').innerText(), /01 AA · 2 B/);
  assert.match(await page.locator('.meter-detail [data-reading=output]').innerText(), /液位 426/);
  assert.match(await page.locator('.measured').innerText(), /实际高度\s+42.6 cm/);
  await click('网络拓扑');
  assert.doesNotMatch(await page.locator('body').innerText(), /载入 ARP 示例库/);
  await click('实验');
  await click('对比参数');
  assert.equal(await label('变量取值').inputValue(), '426, 0');
  assert.match(await label('规则 1 指标').inputValue(), /^reading\..+\.height$/);
  await click('开始对照');
  await btn('编辑参数').waitFor({timeout: 60000});
  assert.deepEqual(await page.locator('.study-reading b').allInnerTexts(), ['42.6', '0']);
  assert.doesNotMatch(await page.locator('.study-reading').first().innerText(), /已观察|仅观察/);
  assert.equal(await label('绘图指标').count(), 0);
  await click('条形图');
  assert.match(await page.locator('.study-plot figcaption').innerText(), /实际高度/);
  await click('折线图');
  await shot('water-compare');
  await page.locator('#modal header button').click();
  assert.deepEqual(JSON.parse(await save()), JSON.parse(saved));
  await click('主机 H2');
  await click('编辑设备属性');
  await click('本机协议');
  await page.locator('[data-group=water]').click();
  await label('液位采样 · 接收').selectOption('@off');
  await click('应用到本机');
  if (await btn('待审阅').count()) await trust();
  const off = await run();
  assert.equal(off.metrics.lost, 1);
  assert.ok(off.events.some(e => e.kind === 'EXTENSION' && e.data.programId === null && e.data.action === 'drop'));
  console.log('从空白编写 Python，按声明生成输入及图表，本机关闭接收后未交付');
  for (const [title, n, role] of [['TCP', 1, 'tcp'], ['HTTP', 1, 'http'], ['邮件收发', 2, 'mail'], ['VLAN · 802.1Q', 1, 'vlan']]) {
    await fresh();
    await select(title);
    const steps = await trial();
    assert.ok(steps.some(s => s.action === 'up'), title);
    await shot('ext-' + role + '-trial');
    const result = await network(role === 'vlan');
    if (role === 'vlan') {
      assert.equal(result.metrics.sent, 0, '二层隔离不创建 UDP 业务');
      assert.equal(result.events.filter(e => e.kind === 'LAB_OUTPUT').length, n);
    } else assert.equal(result.metrics.delivered, n, title);
    assert.equal(await nodes(), role === 'vlan' ? 4 : 2);
    const actual = result.events.filter(e => e.kind === 'EXTENSION' && e.data.protocol === role);
    assert.ok(actual.length >= 2);
    const project = JSON.parse(await save());
    new Replay(project, messages.findLast(m => m.type === 'run.completed'));
    await atEnd();
    await click('分层仪表');
    await click(role === 'vlan' ? '数据链路层' : role === 'tcp' ? '传输层' : '应用层');
    await seek(actual.at(-1).seq);
    if (role === 'tcp') {
      const total = starts();
      await click('选择读数');
      await label('测量项').selectOption('EXTENSION/tcp/signal/seq');
      await label('叠加读数').selectOption('EXTENSION/tcp/signal/ack');
      await click('应用');
      assert.equal(await page.locator('.measured svg polyline').count(), 2);
      await seek(0);
      assert.equal(await page.locator('.measured').count(), 0);
      await seek(actual.at(-1).seq);
      assert.equal(starts(), total);
    }
    await shot('ext-' + role + '-meter');
    await click('网络拓扑');
    if (role === 'tcp') {
      await label('TCP 故障').selectOption('first_data');
      const raw = await save();
      const retry = await run();
      assert.ok(retry.events.some(e => e.kind === 'WIRE_DROP' && e.data.reason === 'tcp_first_data'));
      assert.equal(retry.metrics.delivered, 1);
      const bad = structuredClone(messages.findLast(m => m.type === 'run.completed'));
      bad.payload.events.find(e => e.kind === 'WIRE_DROP').data.reason = 'tcp_first_ack';
      assert.throws(() => new Replay(JSON.parse(raw), bad), /TCP/);
    }
    console.log(title, '独立收发与多层联动通过', actual.length, '次动作');
  }
}
