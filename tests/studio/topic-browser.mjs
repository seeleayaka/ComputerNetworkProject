// User actions only. Start without a sample, build one topology and reuse
// its devices while changing the observed service boundary.
import assert from 'node:assert/strict';

export async function topicBrowser(ctx, run) {
  const { page, click, fill, label, btn, save, shot, resize } = ctx;
  const modal = page.locator('#modal');
  const goal = async (layer, id, minimum = false) => {
    await click('实验编排');
    await click('实验输入');
    await click('设置实验目标');
    await label('最高层').selectOption(layer);
    await label('测试目标').selectOption(id);
    if (minimum) await click('仅保留必要协议');
    await click('应用目标');
  };
  const jump = async seq => {
    await fill('事件序号', seq);
    await page.waitForFunction(n => document.querySelector('.seq input')?.value === String(n), seq);
  };
  await click('新建工程');
  await shot('p4-start');
  await click('选择实验目标');
  await label('最高层').selectOption('physical');
  await click('应用目标');
  await click('批量添加');
  await fill('主机数量', 2);
  await click('放入画布');
  await click('连接设备 (C)');
  await click('主机 H1');
  await click('主机 H2');
  await click('实验编排');
  await click('实验输入');
  await click('添加比特');
  await fill('比特序列', '10100101');
  await fill('直接输入样值（十六进制）', 'a5');
  const physical = await run();
  assert.equal(physical.events.at(-1).kind, 'LAB_OUTPUT');
  assert.equal(physical.metrics.sent, 0);
  await jump(physical.events.length);
  await click('仪表查看');
  await click('展开物理层');
  await page.locator('.physical-facts summary').first().click();
  assert.match(await page.locator('.physical-facts').first().innerText(), /电气.*数字电平/);
  await shot('p4-bits');
  await click('网络拓扑');
  await click('查看任务统计');
  assert.match(await modal.innerText(), /端口输入与结果/);
  await page.keyboard.press('Escape');
  console.log('先选目标、搭网、直接样值与接收端物理仪表通过');

  await goal('link', 'ethernet');
  await click('添加以太网帧');
  await label('帧格式').selectOption('length');
  await fill('载荷（十六进制）', 'aa aa 03 00 00 00 88 b5 ff');
  await click('网络工作台');
  await click('主机 H1');
  if (!await page.locator('aside.inspector').isVisible()) await click('查看属性');
  const host = page.locator('aside.inspector');
  assert.doesNotMatch(await host.innerText(), /IPv4|默认网关|ARP|UDP|DNS|出口 MTU/);
  await click('本机协议');
  assert.deepEqual(await modal.locator('[data-group]').evaluateAll(nodes => nodes.map(n => n.dataset.group)), ['ethernet']);
  await page.keyboard.press('Escape');
  await shot('p4-frame');
  const link = await run();
  assert.equal(link.events.at(-1).data.etherType, 9);
  await jump(link.events.find(e => e.kind === 'TX').seq);
  await click('协议详情');
  assert.match(await page.locator('#protocol').innerText(), /SNAP · PID/);
  await click('网络拓扑');
  console.log('同一拓扑切换 802.3，查看 LLC、SNAP 和设备适用角色通过');

  await goal('transport', 'tcp');
  await click('设置实验目标');
  await click('推荐组合');
  await click('应用目标');
  await click('添加 TCP 任务');
  await label('TCP 故障').selectOption('first_data');
  await fill('十六进制正文', '616263');
  // Moving from link-only testing into real IP service must not silently
  // allocate a subnet. Navigate to each missing host and configure it.
  const beforeRun = ctx.messages.filter(m => m.type === 'run.start').length;
  for (const index of [1, 2]) {
    await click('运行');
    const warning = page.locator('.notice-bar.error');
    await warning.waitFor();
    assert.ok((await warning.innerText()).includes('H' + index + ' · eth0'));
    assert.equal(ctx.messages.filter(m => m.type === 'run.start').length, beforeRun);
    await warning.getByRole('button', { name: '定位', exact: true }).click();
    assert.equal(await label('IPv4 地址').inputValue(), '');
    await fill('IPv4 地址', '192.168.0.' + index);
    await fill('前缀长度', '24');
  }
  const tcp = await run();
  const segment = tcp.events.find(e => e.kind === 'EXTENSION' && e.data.outputs?.values?.retry === 1);
  assert.ok(segment);
  await jump(segment.seq);
  await click('协议详情');
  const steps = page.locator('#protocol .sum-steps');
  await steps.locator('summary').first().click();
  assert.match(await steps.first().innerText(), /伪首部/);
  assert.match(await steps.first().innerText(), /0xFFFF/);
  await shot('p4-checksum');
  await jump(tcp.events.length);
  await click('逐包记录');
  await modal.getByRole('button', { name: /IPv4 出口流量/ }).click();
  assert.match(await modal.innerText(), /其中分片/);
  await page.keyboard.press('Escape');
  await click('网络拓扑');
  await click('实验编排');
  await click('实验输入');
  await click('解析 IPv4 报文与判断子网');
  assert.match(await modal.innerText(), /校验和计算 · 通过/);
  await fill('本机 IPv4', '192.0.2.129');
  await fill('对端 IPv4', '192.0.2.10');
  await fill('前缀长度', 25);
  await click('检查地址与子网');
  assert.match(await modal.innerText(), /不同子网/);
  await shot('p4-ip');
  await resize(430, 850);
  await shot('p4-ip-small');
  await resize(1440, 900);
  await fill('对端 IPv4', '256.0.0.1');
  assert.doesNotMatch(await modal.innerText(), /不同子网/);
  await click('检查地址与子网');
  assert.match(await modal.innerText(), /0 到 255/);
  await click('完成');
  console.log('配置 TCP 丢段，重传与校验和、逐出口流量、IPv4 解析和地址判断通过');

  await goal('application', 'http', true);
  await click('添加 HTTP 任务');
  assert.equal(await label('TCP 故障').count(), 0);
  assert.equal(await label('TTL').count(), 0);
  const app = await run();
  assert.ok(app.events.some(e => e.data.note === '收到响应'));
  assert.ok(!app.events.some(e => e.kind === 'TX' || e.data.protocol === 'tcp'));
  const saved = JSON.parse(await save());
  assert.equal(saved.nodes.length, 2);
  assert.equal(saved.links.length, 1);
  assert.ok(saved.scenes.length >= 3);
  assert.equal(await btn('运行').count(), 1);
  console.log('HTTP 顶层透明承载、切换目标、保留三份场景并重用拓扑通过');

  // Build the three application tasks via the page, including both reply dependencies.
  await click('实验编排');
  await click('实验输入');
  await click('设置实验目标');
  await click('推荐组合');
  await click('展开同层及其他可选协议');
  await label('DNS').check();
  await label('UDP').check();
  await label('数字线路').check();
  await click('应用目标');
  await label('业务类型').selectOption('dns');
  await fill('应答 IPv4', '192.168.0.2');
  const edit = async (i, path, upstream) => {
    await click('添加 HTTP 任务');
    const item = page.locator('[data-flow="' + i + '"]');
    const field = name => item.getByLabel(name, { exact: true });
    for (const [name, value] of [['主机名', 'lab.test'], ['资源路径', path], ['源端口', String(41000 + i)]]) {
      await field(name).fill(value);
      await field(name).press('Tab');
    }
    await field('触发方式').selectOption('reply');
    await field('来源业务').selectOption(upstream);
  };
  await edit(1, '/index.html', 'F1');
  await edit(2, '/topology.svg', 'F2');
  await shot('p4-web-plan');
  const web = await run();
  const triggers = web.events.filter(e => e.kind === 'TRIGGER');
  assert.equal(triggers.length, 2);
  assert.equal(web.events[triggers[0].parentSeq - 1].data.phase, 'returned');
  assert.equal(web.events[triggers[1].parentSeq - 1].data.note, '收到响应');
  assert.equal(web.metrics.delivered, 3);
  const received = web.events.filter(e => e.data.note === '收到响应');
  assert.equal(received.length, 2);
  assert.match(received[0].data.outputs.values.content, /topology.svg/);
  assert.match(received[1].data.outputs.values.content, /<svg/);
  await jump(received[1].seq);
  await click('仪表查看');
  const active = await page.locator('[data-latest]').evaluateAll(nodes => nodes.map(n => Number(n.dataset.latest)));
  assert.equal(active.length, 5);
  const path = active.map(n => web.events[n - 1].data);
  assert.deepEqual(path.map(d => d.protocol), ['http', 'tcp', 'ipv4', 'ethernet', 'line']);
  assert.ok(path.every(d => d.role === 'receive'), '收到应用响应时不应混入另一个方向的 ACK');
  await shot('p4-web');
  await click('网络拓扑');
  console.log('用户自行编排 DNS、HTTP 页面、图片三项依次收到响应，分层读数联动通过');

  await goal('link', 'bridge');
  await click('添加以太网帧');
  await click('时序与故障');
  assert.equal(await label('RIP 周期').count(), 0);
  await click('实验编排');
  await click('实验输入');
  await click('管理编排');
  const webPlan = modal.locator('button[aria-label^="载入 HTTP"]').last();
  await webPlan.click();
  const restored = JSON.parse(await save());
  assert.equal(restored.flows.length, 3);
  assert.equal(restored.flows[2].when.flowId, restored.flows[1].id);
  const replay = await run();
  assert.deepEqual(replay.events, web.events);
  console.log('载入场景后逐事件复测一致');
}
