import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { readFile } from 'node:fs/promises';
import { preparedProject } from './helpers.mjs';
import { presets } from '../../studio/src/project.js';

async function wireLan({ click, fill, page }, hosts) {
  await click('批量添加');
  await fill('主机数量', hosts);
  await fill('交换机数量', 1);
  await click('放入画布');
  await click('连接设备 (C)');
  for (let i = 1; i <= hosts; i++) {
    await click('主机 H' + i);
    await click('交换机 S1');
    await page.locator('.port-options button').filter({ hasText: 'p' + i }).click();
  }
  await click('选择 (V)');
}

async function runAndRead({ page, messages, click, btn }, button) {
  const before = messages.length;
  await click(button);
  if (await btn('信任并运行').count()) await click('信任并运行');
  await page.waitForFunction(() => document.querySelector('.seq input') || document.querySelector('[role="alert"]'));
  await page.locator('.notice-bar [data-cursor],.notice-bar.error,.quick-form[aria-busy]').first().waitFor({ state: 'hidden' });
  await page.locator('.quick-form, .edit-actions .danger').first().waitFor({ state: 'hidden' });
  const sent = messages.slice(before).filter(m => m.type === 'run.start');
  const result = messages.slice(before).find(m => m.type === 'run.completed' || m.type === 'run.error');
  assert.equal(sent.length, 1);
  assert.equal(result?.type, 'run.completed', result?.payload?.message);
  return { input: sent[0].payload.project, events: result.payload.events };
}

async function send(ctx, from, to) {
  const { click, page, label, shot } = ctx;
  await click('主机 ' + from);
  await click('发送数据');
  await click('在图中选');
  await click('主机 ' + to);
  assert.equal(await label('目标设备').inputValue(), to + '/eth0');
  assert.equal(await label('TTL').count(), 0);
  if (from === 'H1') await shot('frame-send');
  const result = await runAndRead(ctx, '立即发送');
  await page.locator('.quick-result').getByText('已交付').waitFor();
  assert.ok(result.input.nodes.every(n => n.ports.every(port => !port.ip)));
  assert.deepEqual(result.input.flows, []);
  assert.deepEqual(result.input.lab.enabled, result.input.lab.goal === 'bridge' ?
    ['ethernet', 'bridge'] : ['line', 'ethernet', 'bridge']);
  return result;
}

export async function workbenchBrowser(ctx) {
  const { page, click, btn, events, label, messages, shot, resize, wait } = ctx;
  await wait('.connection[aria-label="本机已连接"]');
  assert.equal(await label('最高层').count(), 0);
  assert.equal(await btn('发包').count(), 0);
  await wireLan(ctx, 3);
  await click('主机 H1');
  await click('发送数据');
  await click('在图中选');
  await page.keyboard.press('Escape');
  assert.equal(await label('目标设备').inputValue(), '');
  await click('在图中选');
  await click('主机 H2');
  await click('立即发送');
  await click('取消');
  assert.equal(messages.filter(m => m.type === 'run.start').length, 0);
  await page.locator('.quick-form button').first().click();

  const first = await send(ctx, 'H1', 'H2');
  assert.deepEqual(first.events.find(e => e.kind === 'SWITCH').data.outputs, ['p2', 'p3']);
  assert.ok(first.events.some(e => e.kind === 'DROP' && e.nodeId === 'H3'));
  const seq = await events();
  const record = JSON.parse(await ctx.save('保存实验记录'));
  assert.equal(record.format, 'netlab-record');
  assert.equal((await preparedProject(page, record)).lab.inputs.length, 1);
  await checkPdf(ctx, 1);
  const runs = () => messages.filter(m => m.type === 'run.start').length;
  await click('追踪此帧');
  await wait('.meter');
  await shot('frame-trace');
  await click('多设备');
  const extra = label('添加设备仪表');
  for (const node of ['H1','S1','H2']) {
    if (await extra.locator('option[value="' + node + '"]').count()) await extra.selectOption(node);
  }
  const multi = page.locator('[data-instrument]');
  assert.equal(await multi.count(), 3);
  const evidence = page.locator('[data-instrument=S1] [data-table=fdb]');
  assert.match(await evidence.innerText(), /p1/);
  await shot('same-cursor');
  const sw = first.events.find(e => e.kind === 'SWITCH');
  await ctx.fill('事件序号', sw.seq - 1);
  assert.doesNotMatch(await evidence.innerText(), /p1/);
  assert.ok(await multi.locator('[data-current]').evaluateAll((els, seq) =>
    els.every(e => Number(e.dataset.current) < seq), sw.seq));
  await click('下一步 (→)');
  assert.match(await evidence.innerText(), /p1/);
  await click('回到初态');
  assert.equal(await multi.locator('[data-current]').count(), 0);
  await resize(320, 640);
  await resize(1440, 900);
  await click('本轮仪表');
  await click('跳到终点');
  await click('网络工作台');
  assert.equal(await events(), seq);
  assert.equal(await page.locator('#inspector h2').innerText(), 'H1');
  await click('回到初态');
  assert.match(await page.locator('.quick-result').innerText(), /尚未执行/);
  assert.doesNotMatch(await page.locator('.quick-result').innerText(), /已交付|转发到|局部丢弃/);
  await label('事件序号').fill(seq);
  await label('事件序号').press('Enter');
  assert.equal(await events(), seq);
  await click('缩小');
  const zoom = await page.locator('.zoom .percent').innerText();
  await click('NetLab 切换模式');
  await click('教学实验');
  await wait('.school');
  await page.keyboard.press('Escape');
  await click('协议库');
  await click('网络工作台');
  assert.equal(await events(), seq);
  assert.equal(await page.locator('.zoom .percent').innerText(), zoom);
  assert.equal(runs(), 1);
  await send(ctx, 'H2', 'H1');
  const third = await send(ctx, 'H1', 'H2');
  assert.deepEqual(third.events.filter(e => e.kind === 'SWITCH').map(e => e.data.outputs),
    [['p2', 'p3'], ['p1'], ['p2']]);
  assert.deepEqual(third.events.filter(e => e.kind === 'LAB_OUTPUT').map(e => e.nodeId), ['H2', 'H1', 'H2']);
  const originalSeq = await events();
  await ctx.save('保存实验记录');
  await click('仪表查看');
  await click('实验记录');
  assert.equal(await page.locator('.record-row').count(), 2);
  await label('选择记录 1').check();
  await label('选择记录 2').check();
  await click('对比');
  assert.equal(await page.locator('.cursors input[type=range]').count(), 2);
  await click('交换左右');
  const firstChange = third.events.findIndex((event, i) => !isDeepStrictEqual(event, first.events[i])) + 1;
  assert.ok(firstChange > 0);
  const locate = btn('定位首个不同事件');
  assert.equal(await locate.innerText().then(s => s.trim()), '定位 #' + firstChange);
  await locate.click();
  const cursors = page.locator('.compare-timeline p');
  const points = await cursors.allInnerTexts();
  assert.equal(points.length, 2);
  for (const [index, length] of [first.events.length, third.events.length].entries()) {
    assert.ok(points[index].startsWith('#' + Math.min(length, firstChange) + ' '));
  }
  await page.locator('.compare-timeline').last().getByRole('button', { name: '对照上一步' }).click();
  assert.equal(await cursors.first().innerText(), points[0]);
  assert.notEqual(await cursors.last().innerText(), points[1]);
  assert.equal(await page.locator('.compare-timeline [data-metric=sent]').count(), 0);
  await checkPdf(ctx, 3);
  await shot('records-compare');
  await page.locator('.cursors button').first().click();
  await wait('.notice-bar');
  assert.equal(await btn('发送数据').count(), 0);
  await click('返回草稿');
  await wait('.quick-result');
  assert.equal(await events(), originalSeq);
  assert.equal(await page.locator('#inspector h2').innerText(), 'H1');
  assert.equal(runs(), 3);
  await click('交换机 S1');
  assert.equal(await page.locator('[data-table=fdb] tbody tr').count(), 2);
  await shot('learned-switch');
  await click('实验编排');
  assert.equal(await page.locator('.step-line').count(), 0, '临时动作不能静默写入编排');
  await click('网络工作台');
  await click('主机 H1');
  await click('加入编排');
  assert.equal(await page.locator('.step-line').count(), 3);
  assert.equal(runs(), 3);
  await shot('three-frame-plan');
  const planned = await runAndRead(ctx, '运行');
  assert.deepEqual(planned.events, third.events);
  assert.equal(runs(), 4);
  await click('实验编排');
  await page.locator('.step-line').first().click();
  await label('调整步骤时刻').press('ArrowRight');
  assert.equal(await label('起点 (ms)').first().inputValue(), '101');
  await click('撤销 (Ctrl+Z)');
  assert.equal(await page.locator('.step-line').count(), 3);
  await resize(390, 844);
  await shot('mobile-plan');
  await click('网络工作台');
  await resize(390, 844);
  await resize(1440, 900);
  await roundTrip(ctx, record);
  await linkAndHost(ctx);
  await routingAndBatch(ctx);
  await teachingMode(ctx);
  console.log('真实服务 · 无 IP 三帧学习、游标回退、教学隔离、临时动作与编排结果一致');
}

async function checkPdf({ page, click }, count) {
  await click('更多');
  const result = page.waitForEvent('download');
  await click('导出报告');
  const file = await result;
  assert.match(file.suggestedFilename(), /\.pdf$/);
  const pdf = await readFile(await file.path(), 'latin1');
  assert.ok(pdf.startsWith('%PDF-1.4'));
  assert.equal(pdf.match(/\/Type \/Page\b/g).length, count);
  assert.ok(pdf.endsWith('%%EOF\n'));
}

async function roundTrip({ click, label, fill, page, save, upload, messages, wait }, record) {
  const runs = () => messages.filter(m => m.type === 'run.start').length;
  const before = runs();
  await click('实验编排');
  await click('管理编排');
  await fill('编排名称', '三帧学习');
  await click('保存当前编排');
  await click('保存');
  const topology = JSON.parse(await save('保存网络拓扑'));
  assert.equal(topology.format, 'netlab-topology');
  assert.equal(topology.programs, undefined);
  assert.equal(topology.lab, undefined);
  assert.equal(topology.scenes, undefined);
  assert.equal(await page.locator('[aria-label=尚未保存]').count(), 1);
  await click('保存');
  const snapshot = JSON.parse(await save('保存网络快照'));
  assert.equal(snapshot.format, 'netlab-snapshot');
  const stored = snapshot.plans.find(p => p.name === '三帧学习');
  assert.equal(stored.inputs.length, 3);
  assert.equal(snapshot.plans[0].inputs.length, 3);
  await click('新建工程');
  await upload(snapshot, '三帧.snapshot.json');
  await click('打开编排');
  await click('仅导入草稿');
  await click('保存');
  assert.deepEqual(JSON.parse(await save('保存网络快照')), snapshot);
  await click('实验编排');
  await click('管理编排');
  const choose = async () => {
    await label('选择其他快照').setInputFiles({ name: '其他.snapshot.json', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(snapshot)) });
    await label('选择编排').selectOption(stored.id);
  };
  await choose();
  await click('取消');
  assert.deepEqual(JSON.parse(await save()), snapshot);
  await click('管理编排');
  await choose();
  await click('核对并导入');
  assert.match(await page.locator('#modal [role=alert]').innerText(), /已使用/);
  await fill('另存为', '三帧副本');
  await click('核对并导入');
  await click('保存');
  const copy = JSON.parse(await save('保存网络快照'));
  assert.equal(copy.plans.length, 3);
  assert.notEqual(copy.plans[2].id, stored.id);
  assert.deepEqual(copy.plans[2], { ...stored, id: copy.plans[2].id, name: '三帧副本' });
  await upload(record, '已保存.replay.json');
  await wait('.notice-bar');
  await click('返回草稿');
  await click('保存');
  assert.deepEqual(JSON.parse(await save('保存网络快照')), copy);
  assert.equal(runs(), before);
  console.log('工程、快照、跨快照导入、只读回放、两轮记录和中文 PDF 文件验证通过');
}

async function linkAndHost(ctx) {
  const { click, page, label, fill, btn, save, messages, shot } = ctx;
  await click('新建工程');
  await wireLan(ctx, 2);
  const link = page.locator('[data-link]').first();
  const linkId = await link.getAttribute('data-link');
  await link.press('Enter');
  await click('模拟故障');
  await fill('通断时刻', 125);
  const down = await runAndRead(ctx, '立即执行');
  assert.deepEqual(down.input.flows, []);
  assert.deepEqual(down.input.lab.inputs, []);
  assert.equal(down.events.filter(e => e.kind === 'LINK' && e.data.linkId === linkId && !e.data.up).length, 1);
  assert.ok(await link.evaluate(el => el.classList.contains('off')));
  await click('模拟故障');
  assert.equal(await label('链路状态').inputValue(), 'true');
  const up = await runAndRead(ctx, '立即执行');
  assert.deepEqual(up.events.filter(e => e.kind === 'LINK').map(e => [e.tMs, e.data.up]), [[125, false], [225, true]]);
  await click('回到初态');
  assert.equal(await page.locator('.quick-result button').filter({ hasText:'定位事件' }).count(), 0);
  await click('跳到终点');
  assert.equal(await page.locator('.quick-result button').filter({ hasText:'定位事件' }).count(), 1);
  await click('故障与触发记录');
  const actions = page.locator('#modal .fault-row');
  assert.equal(await actions.count(), 2);
  assert.match(await actions.first().innerText(), /断开 · 125 ms/);
  assert.match(await actions.last().innerText(), /接通 · 225 ms/);
  await page.keyboard.press('Escape');
  assert.deepEqual(JSON.parse(await save()).plans[0].actions, []);
  await click('加入编排');
  assert.equal(await page.locator('.step-line').count(), 2);
  const scheduled = await runAndRead(ctx, '运行');
  assert.deepEqual(scheduled.events, up.events);
  await save();
  await click('新建工程');
  await wireLan(ctx, 2);
  const send = async kind => {
    await click('主机 H1');
    await click('发送数据');
    await label('发送类型').selectOption(kind);
    await label('目标设备').selectOption('H2/eth0');
  };
  await send('udp');
  const count = messages.filter(m => m.type === 'run.start').length;
  await click('立即发送');
  assert.match(await page.locator('.quick-form [role=alert]').innerText(), /H1 · eth0/);
  assert.equal(messages.filter(m => m.type === 'run.start').length, count);
  await click('配置 H1 端口');
  for (const i of [1, 2]) {
    if (i === 2) await click('主机 H2');
    await fill('IPv4 地址', '192.168.3.' + i);
    await fill('前缀长度', 24);
  }
  await send('udp');
  await page.locator('.packet-options summary').click();
  await fill('TTL', 19);
  const header = page.locator('.packet-options');
  assert.match(await header.innerText(), /192\.168\.3\.1/);
  await header.getByText('禁止分片 DF').click();
  assert.match(await header.innerText(), /已修改 2 项/);
  await click('恢复DF');
  assert.equal(await label('TTL').inputValue(), '19');
  assert.match(await header.innerText(), /已修改 1 项/);
  await header.getByRole('button', { name: '以太网', exact: true }).click();
  assert.match(await header.innerText(), /下一跳 MAC/);
  assert.equal(await label('TTL').count(), 0);
  await header.getByRole('button', { name: 'IPv4', exact: true }).click();
  assert.equal(await label('TTL').inputValue(), '19');
  await click('恢复TTL');
  assert.equal(await label('TTL').inputValue(), '64');
  assert.match(await header.innerText(), /报文封装 · 自动/);
  await fill('TTL', 19);
  await page.locator('#toast.show').waitFor({ state: 'hidden' });
  await ctx.shot('manual-header');
  assert.ok(await ctx.btn('立即发送').evaluate(el => el.getBoundingClientRect().bottom <= innerHeight));
  await fill('发送内容', 'test text');
  await label('发送类型').selectOption('ethernet');
  assert.equal(await label('TTL').count(), 0);
  await label('发送类型').selectOption('udp');
  assert.equal(await label('TTL').inputValue(), '19');
  assert.equal(await label('发送内容').inputValue(), 'test text');
  assert.equal(await label('目标设备').inputValue(), 'H2/eth0');
  const udp = await runAndRead(ctx, '立即发送');
  assert.equal(udp.input.flows[0].ttl, 19);
  assert.equal(udp.input.flows[0].df, false);
  assert.ok(udp.events.some(e => e.kind === 'DELIVER' && e.nodeId === 'H2'));
  assert.ok(await btn('追踪任务').isVisible());
  await shot('send-udp');
  await send('arp');
  assert.equal(await label('查询 IPv4 地址').inputValue(), '192.168.3.2');
  const arp = await runAndRead(ctx, '立即发送');
  assert.deepEqual(arp.input.flows, []);
  assert.equal(arp.input.lab.inputs[0].body.kind, 'arp');
  await page.locator('.quick-result').getByText('已解析').waitFor();
  assert.match(await page.locator('#inspector [data-table=arp]').innerText(), /192\.168\.3\.2/);
  await click('回到初态');
  assert.doesNotMatch(await page.locator('#inspector [data-table=arp]').innerText(), /192\.168\.3\.2/);
  console.log('链路通断零业务、与编排等价、UDP 字段保留、缺 IP 拦截、实际 ARP 查询与回退通过');
}

export async function routingAndBatch(ctx) {
  const { click, page, label, fill, btn, save, upload, messages, shot } = ctx;
  await click('仪表查看');
  await click('实验记录');
  const initialRows = await page.locator('.record-row').count();
  await save();
  await upload(presets.campus);
  await click('信任并导入');
  await click('路由器 R1');
  await click('本机协议');
  await page.locator('[data-group=rip]').click();
  await page.locator('.protocol-settings summary').click();
  await fill('通告周期', 1500);
  await click('恢复默认 通告周期');
  assert.equal(await label('通告周期').inputValue(), '2000');
  await fill('通告周期', 1500);
  await click('应用到本机');
  await click('实验编排');
  await click('选择实验目标');
  await label('最高层').selectOption('network');
  await label('测试目标').selectOption('rip');
  await click('应用目标');
  const before = await preparedProject(page, JSON.parse(await save()));
  assert.equal(before.runtime.devices.R1.rip.periodMs, 1500);
  assert.equal(before.settings.periodMs, 2000);
  assert.equal(before.flows.length, 0);
  assert.equal(before.lab.goal, 'rip');
  const rip = await runAndRead(ctx, '运行');
  assert.equal(rip.events.some(e => e.kind === 'SEND'), false);
  const times = [...new Set(rip.events.filter(e => e.kind === 'RIP_TX' && e.nodeId === 'R1').map(e => e.tMs))];
  assert.ok(times.some((v, i) => i && v - times[i-1] === 1500));
  await click('跳到终点');
  await click('路由器 R1');
  assert.match(await page.locator('#inspector [data-table=routes]').innerText(), /192\.168\.20\.0/);
  const runsBeforeLayout = messages.filter(m => m.type === 'run.start').length;
  await click('对比路由表');
  const board = page.locator('[data-instrument]');
  const shownIds = () => board.evaluateAll(els => els.map(el => el.dataset.instrument));
  const filter = label('路由前缀'), extra = label('添加设备仪表');
  assert.deepEqual(await shownIds(), ['R1', 'R2']);
  await extra.selectOption('R3');
  assert.equal(await board.locator('[data-table=routes]').count(), 3);
  assert.equal(await board.getByLabel(/显示表格/).count(), 0);
  const route = page.locator('[data-instrument=R1] [data-table=routes]');
  const prefix = await filter.locator('option').filter({ hasText: '192.168.20.0' }).first().getAttribute('value');
  await filter.selectOption(prefix);
  const atEnd = await label('事件序号').inputValue();
  assert.match(await route.innerText(), /192\.168\.20\.0/);
  assert.doesNotMatch(await route.innerText(), /192\.168\.10\.0/);
  await shot('route-prefix');
  await click('放大仪表 R2');
  assert.deepEqual(await shownIds(), ['R2']);
  await click('还原布局');
  assert.equal(await filter.inputValue(), prefix);
  assert.equal(await label('事件序号').inputValue(), atEnd);
  const finalRoute = await route.innerText();
  const initial = messages.findLast(m => m.type === 'run.completed').payload.initial.nodes.R1;
  const warmed = initial.routes.find(r => r.prefix === prefix);
  assert.ok(warmed.updatedMs < 0);
  await click('回到初态');
  assert.equal(await label('事件序号').inputValue(), '0');
  assert.ok((await route.innerText()).includes(String(warmed.updatedMs)));
  assert.notEqual(await route.innerText(), finalRoute);
  await click('跳到终点');
  assert.equal(await route.innerText(), finalRoute);
  await click('仪表布局');
  await click('保存布局');
  await extra.selectOption('R4');
  await extra.selectOption('PC-A');
  assert.deepEqual(await shownIds(), ['PC-A']);
  await click('上一页仪表');
  assert.equal(await board.count(), 4);
  await click('移除仪表 R2');
  await click('仪表布局');
  await click('恢复布局');
  assert.deepEqual(await shownIds(), ['R1', 'R2', 'R3']);
  assert.equal(await board.locator('[data-table=routes]').count(), 3);
  assert.equal(await filter.inputValue(), '');
  assert.equal(await label('事件序号').inputValue(), atEnd);
  await click('仪表布局');
  await click('删除布局');
  await click('仪表布局');
  assert.equal(await btn('恢复布局').count(), 0);
  await page.keyboard.press('Escape');
  assert.equal(messages.filter(m => m.type === 'run.start').length, runsBeforeLayout);
  await click('网络工作台');
  console.log('同前缀三路由器对照、回退、放大、分页、本机布局保存与恢复均未发起新仿真');

  await upload(presets.direct);
  await click('信任并导入');
  await click('实验编排');
  await click('批量实验');
  const variable = label('对照变量');
  await variable.waitFor();
  // PC-A to PC-B uses R1.lan2 for egress. lan1 is the inbound interface.
  await variable.selectOption('port.R1.lan2.mtu');
  await fill('变量取值', '620,1500');
  const index = messages.length;
  await click('开始对照');
  await btn('编辑参数').waitFor({ timeout: 30000 });
  const rows = messages.slice(index).filter(m => m.type === 'run.completed');
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map(r => r.payload.metrics.fragments), [3, 0]);
  await shot('batch-mtu');
  const result = page.locator('#modal tbody tr');
  assert.equal(await result.count(), 2);
  assert.doesNotMatch(await page.locator('#modal').innerText(), /评分|过关|达标/);
  const download = page.waitForEvent('download');
  await result.last().getByText('保存实验记录').click();
  const file = JSON.parse(await readFile(await (await download).path(), 'utf8'));
  assert.equal(file.message.runId, rows[1].runId);
  await page.locator('#modal footer').getByText('关闭', { exact: true }).click();
  assert.deepEqual(await preparedProject(page, JSON.parse(await save())), { ...presets.direct, runtime: { addressing: 'legacy' } });
  await click('仪表查看');
  await click('实验记录');
  assert.equal(await page.locator('.record-row').count(), initialRows + 1, '批量实验只保留指定轮次');
  console.log('只开 RIP 观察定时通告、恢复高级参数、两组 MTU 实测与单独保存通过');
}

export async function teachingMode(ctx) {
  const { page, click, label, fill, messages, events, save, shot } = ctx;
  await click('网络工作台');
  if (!await page.locator('[data-node="PC-A"]').count()) {
    await ctx.upload(presets.direct);
    await click('仅导入草稿');
  }
  await click('仪表查看');
  await click('实验记录');
  const saved = await page.locator('.record-row').count();
  await click('网络工作台');
  await click('主机 PC-A');
  await fill('出口 MTU', 1400);
  assert.equal(await page.locator('[aria-label=尚未保存]').count(), 1);
  const index = messages.length;
  const exercise = async id => {
    await click('NetLab 切换模式');
    await click('教学实验');
    await page.locator('.topic').filter({ hasText: id === 'lan' ? '交换机学习' : 'RIP 路由学习' }).click();
    if (await ctx.btn('继续练习').count()) return click('继续练习');
    for (const button of await page.locator('.lesson-item button').all()) await button.click();
    await click('开始搭建');
  };
  const step = () => page.locator('[aria-current=step]').getAttribute('data-step');
  await exercise('lan');
  assert.equal(await page.locator('[data-node]').count(), 0);
  assert.equal(await page.locator('[aria-label=尚未保存]').count(), 0);
  await shot('practice-switch');
  await wireLan(ctx, 3);
  assert.equal(await step(), 'goal');
  await click('选择本课目标');
  assert.equal(await label('测试目标').inputValue(), 'bridge');
  await click('应用目标');
  assert.equal(await step(), 'first');
  await send(ctx, 'H1', 'H2');
  assert.equal(await step(), 'test');
  await send(ctx, 'H2', 'H1');
  assert.equal(await step(), 'observe');
  assert.match(await page.locator('.guide-task').innerText(), /泛洪.*回复只从 p1/);
  const cursor = await events();
  await click('回到初态');
  assert.doesNotMatch(await page.locator('.guide-task').innerText(), /回复只从 p1/);
  await click('跳到终点');
  assert.equal(await events(), cursor);
  await save('保存实验记录');
  await click('仪表查看');
  await click('实验记录');
  assert.equal(await page.locator('.record-row').count(), 1);
  await click('网络工作台');
  await click('返回自由实验');
  assert.equal(await label('出口 MTU').inputValue(), '1400');
  assert.equal(await page.locator('[aria-label=尚未保存]').count(), 1);
  await click('仪表查看');
  await click('实验记录');
  assert.equal(await page.locator('.record-row').count(), saved);
  await exercise('lan');
  assert.equal(await events(), cursor);
  assert.equal(await page.locator('#inspector h2').innerText(), 'H2');
  const snapshot = JSON.parse(await save());
  await click('新建工程');
  if (await ctx.btn('替换草稿').count()) await click('替换草稿');
  assert.equal(await step(), 'place');
  await ctx.upload(snapshot);
  await click('仅导入草稿');
  assert.equal(await step(), 'first', '重开快照保留接线与配置，但旧帧不能充当本轮结果');
  await exercise('rip');
  const route = JSON.parse(await save()).project;
  assert.equal(route.flows.length, 0);
  assert.equal(route.nodes.length, 0);
  assert.equal(route.lab, undefined);
  assert.equal(await step(), 'place');
  await click('NetLab 切换模式');
  await click('自由实验');
  assert.equal(await page.locator('.record-row').count(), saved);
  assert.equal(messages.slice(index).filter(m => m.type === 'run.start').length, 2);
  console.log('交换机、RIP 两个独立练习与自由实验之间互不改变草稿、设备、游标和保存记录');
}

export async function vlanAdmission(ctx, run) {
  const { page, click, btn, label, fill, save } = ctx;
  await click('协议库');
  await click('单层测试');
  await page.getByRole('dialog').getByRole('button', { name: '添加 VLAN · 802.1Q' }).click();
  await click('添加到协议库');
  await click('搭建 VLAN 实验');
  await click('应用目标');
  await click('网络工作台');
  const net = async () => preparedProject(page, JSON.parse(await save()));
  const original = await net();
  const ports = p => p.nodes.find(n => n.id === 'S2').vlan.ports;
  assert.deepEqual(ports(original).p1, { mode: 'trunk', vlans: [10] });
  assert.deepEqual(ports(original).p2, { mode: 'access', vlans: [10] });
  await click('主机 H2');
  await click('发送数据');
  await label('目标设备').selectOption('H1/eth0');
  await click('加入编排');
  const plan = await net();
  assert.deepEqual(plan.lab.inputs.map(t => t.nodeId), ['H1', 'H2']);
  assert.equal(plan.flows.length, 0);
  const allowed = async vlans => {
    await click('网络工作台');
    await click('交换机 S2');
    await click('本机协议');
    await page.locator('[data-group=vlan]').click();
    assert.equal(await label('p1 模式').inputValue(), 'trunk');
    await fill('p1 VLAN', vlans);
    await click('应用到本机');
    return run();
  };
  const blocked = await allowed('20');
  assert.equal(blocked.metrics.sent, 0);
  assert.equal(blocked.events.filter(e => e.kind === 'LAB_OUTPUT').length, 0);
  const failures = blocked.events.filter(e => e.kind === 'EXTENSION' && e.data.protocol === 'vlan' && e.data.action === 'drop');
  // H1 → H2 fails on ingress. In reverse the switch filters the trunk out
  // before any send callback. Check the real DROP and its preceding decision.
  assert.deepEqual(failures.map(e => [e.nodeId, e.portId, e.data.role]), [['S2', 'p1', 'receive']]);
  const [inbound] = failures;
  assert.match(inbound.data.note, /端口未允许/);
  const outbound = blocked.events.find(e => e.kind === 'DROP' && e.data.reason === 'vlan_no_egress');
  assert.equal(outbound?.nodeId, 'S2');
  assert.notEqual(inbound.traceId, outbound.traceId);
  const decision = blocked.events.find(e => e.kind === 'SWITCH' && e.nodeId === 'S2' && e.traceId === outbound.traceId);
  assert.equal(decision.data.vlan, 10);
  assert.equal(decision.data.ingress, 'p2');
  assert.deepEqual(decision.data.outputs, []);
  await fill('事件序号', inbound.seq);
  await click('仪表查看');
  await page.locator('[data-layer=link]').click();
  if (await btn('查看事件').count()) await click('查看事件');
  await page.locator('[data-observation="' + inbound.seq + '"]').waitFor();
  assert.ok((await page.locator('.meter-detail').innerText()).includes(inbound.data.note));
  await click('网络工作台');
  await fill('事件序号', outbound.seq);
  await click('协议详情');
  const detail = page.locator('#protocol');
  assert.match(await detail.innerText(), /没有允许该 VLAN 的其他在线出口/);
  assert.match(await detail.innerText(), /p1\s+中继\s+20\s+未放行/);
  await detail.getByText('#' + decision.seq, { exact: true }).first().click();
  assert.equal(await ctx.events(), String(decision.seq));
  await click('网络工作台');
  const restored = await allowed('10');
  assert.deepEqual(restored.events.filter(e => e.kind === 'LAB_OUTPUT').map(e => e.nodeId), ['H2', 'H1']);
  assert.deepEqual(await net(), plan);
  console.log('VLAN 10 双向帧 · S2 中继入口拒收、反向无可用出口，仪表定位原因，恢复后两端各收到一帧');
}

export async function duplexBrowser(ctx, run) {
  const { page, fill, click, label, messages } = ctx;
  await click('新建工程');
  await wireLan(ctx, 2);
  await click('实验编排');
  await click('选择实验目标');
  await label('最高层').selectOption('link');
  await label('测试目标').selectOption('bridge');
  await fill('截止时间 (ms)', 90000);
  await click('应用目标');
  for (let i = 0; i < 2; i++) {
    await click('添加以太网帧');
    if (i) {
      await label('发送端口').nth(i).selectOption({ index: 1 });
      await label('目标设备').nth(i).selectOption({ index: 2 });
    }
    for (const [name, number] of [['起点 (ms)', 85000], ['次数', 30], ['间隔 (ms)', 20]]) {
      const entry = label(name).nth(i);
      await entry.fill(String(number));
      await entry.press('Tab');
    }
  }
  const result = await run();
  const rows = result.events;
  const inputs = rows.filter(e => e.kind === 'LAB_INPUT');
  assert.equal(result.endMs, 90000);
  assert.equal(inputs.length, 60);
  assert.equal(inputs[0].tMs, 85000);
  assert.equal(inputs[1].tMs, 85000);
  assert.ok(rows.every((event, i) => event.seq === i + 1 && (!i || event.tMs >= rows[i - 1].tMs)));
  assert.equal(new Set(inputs.map(r => r.traceId)).size, 60);
  for (const id of ['H1', 'H2']) {
    assert.equal(inputs.filter(e => e.nodeId === id).length, 30);
    assert.equal(rows.filter(e => e.nodeId === id && e.kind === 'LAB_OUTPUT').length, 30);
  }
  const starts = () => messages.filter(m => m.type === 'run.start').length;
  const n = starts();
  const check = async seq => {
    await fill('事件序号', seq);
    const seen = rows.slice(0, seq);
    for (const [name, kind] of Object.entries({inputs: 'LAB_INPUT', outputs: 'LAB_OUTPUT', SWITCH: 'SWITCH', TX: 'TX'})) {
      const actual = await page.locator('[data-metric=' + name + ']').innerText();
      assert.equal(actual, String(seen.filter(e => e.kind === kind).length));
    }
  };
  for (const seq of [rows.length, inputs[0].seq - 1, inputs[0].seq, inputs[1].seq, inputs[41].seq, rows.length]) await check(seq);
  assert.equal(starts(), n);
  console.log('90 秒模拟，85 秒等待，两端各 30 帧，' + rows.length + ' 条事件，同毫秒双向计数和回退通过');
}
