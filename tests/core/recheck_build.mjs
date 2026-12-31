// Run via recheck_service.py. Only the reviewed library is loaded; both graphs
// must be built with public controls in fresh browser contexts.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const port = Number(process.env.STUDIO_TEST_PORT);
assert.ok(Number.isInteger(port) && port >= 49152 && port <= 65535, '需要独立测试端口');
assert.ok(process.env.STUDIO_LAB_ROOT && process.argv[2] === '--trusted-local', '请通过 recheck_service 启动');
const src = resolve(process.env.STUDIO_LAB_ROOT);
const url = 'http://127.0.0.1:' + port + '/';
const { withBrowser } = await import(pathToFileURL(join(src, 'tests/studio/helpers.mjs')));
const { differences, packetsCSV } = await import(pathToFileURL(join(src, 'studio/src/report.js')));
const standard = JSON.parse(await readFile(join(src, 'scenarios/standard.library.json'), 'utf8'));
const out = await mkdtemp(join(dirname(src), 'blank-'));

async function build(ctx, setup) {
  const { page, click, label, fill, btn, nodes, links, messages, save, events } = ctx;
  page.setDefaultTimeout(20000);
  assert.equal(await nodes(), 0);
  assert.equal(await links(), 0);
  await click('协议库');
  await click('载入标准库');
  assert.deepEqual(JSON.parse(await save('导出协议库')), standard);
  await click('待审阅');
  await click('确认信任源码');
  await click('网络拓扑');
  assert.equal(messages.some(m => m.type === 'run.start'), false);

  async function setLast(name, value) {
    const field = label(name).last();
    await field.fill(String(value));
    await field.press('Tab');
  }
  async function edit(name) {
    await btn(name).press('Enter');
    if (await btn('编辑设备属性').isVisible()) await click('编辑设备属性');
  }
  async function wire(a, b, pa, pb) {
    const before = await links();
    await click('连接设备 (C)');
    for (const [node, id] of [[a, pa], [b, pb]]) {
      await click(node);
      if (await page.locator('#modal[open]').count()) {
        await page.locator('.port-options button').filter({ hasText: id }).click();
      }
    }
    assert.equal(await links(), before + 1, a + ' → ' + b);
  }
  async function exported(title) {
    await click('导出整轮记录');
    const download = page.waitForEvent('download');
    await page.locator('#modal button').filter({ hasText: title }).click();
    return readFile(await (await download).path(), 'utf8');
  }
  async function run(name) {
    const project = JSON.parse(await save());
    assert.deepEqual(project.protocols, standard);
    assert.ok(project.nodes.every(n => !Object.keys(n.bindings ?? {}).length));
    const start = messages.length;
    await click('运行');
    const terminal = () => messages.slice(start).find(m =>
      ['run.completed', 'run.error', 'run.cancelled'].includes(m.type));
    const deadline = Date.now() + 30000;
    while (!terminal() && Date.now() < deadline) await new Promise(done => setTimeout(done, 50));
    const msg = terminal();
    assert.equal(msg?.type, 'run.completed', msg?.payload?.message ?? name);
    assert.equal(messages.slice(start).filter(m => m.type === 'run.start').length, 1);
    const result = msg.payload;
    await page.waitForFunction(n => document.querySelector('.seq input')?.max === String(n), result.events.length);
    await click('跳到终点');
    assert.equal(await events(), String(result.events.length));
    const replay = await exported('工程与回放');
    const csv = await exported('逐包 CSV');
    const record = JSON.parse(replay);
    assert.deepEqual(record.project, project);
    assert.deepEqual(record.message, msg);
    assert.equal(csv, '\uFEFF' + packetsCSV(result));
    await writeFile(join(out, name + '.replay.json'), replay);
    await writeFile(join(out, name + '.packets.csv'), csv);
    const { sent, delivered, lost, fragments } = result.metrics;
    console.log(name, [sent, delivered, lost, fragments], result.events.length);
    return { project, result };
  }
  await click('批量添加');
  await setup({ click, btn, label, fill, setLast, nodes, links, wire, edit, run });
}

// Both scenarios use a UDP workload over the actual cabling. Use the same
// goal picker as a new project and allow time for the last delivery.
async function configureUdp(click, label, fill, endMs) {
  await click('实验输入');
  await label('最高层').selectOption('transport');
  await label('测试目标').selectOption('udp');
  await click('推荐组合');
  await fill('截止时间 (ms)', endMs);
  await click('应用目标');
}

async function campus({ click, btn, label, fill, setLast, nodes, links, wire, edit, run }) {
  for (const [name, count] of [['主机数量', 2], ['交换机数量', 2], ['路由器数量', 4]]) await fill(name, count);
  await click('放入画布');
  assert.equal(await nodes(), 8);
  const address = async (ip, bits) => {
    await fill('IPv4 地址', ip);
    await fill('前缀长度', bits);
  };
  for (const [i, site] of [[1, 11], [2, 22]]) {
    await click('主机 H' + i);
    await address('172.20.' + site + '.10', 24);
    await fill('默认网关', '172.20.' + site + '.1');
  }
  const endpoints = [
    ['12.1', '14.1'], ['12.2', '23.1'], ['23.2', '34.1'], ['34.2', '14.2'],
  ];
  for (const [index, ports] of endpoints.entries()) {
    const router = index + 1;
    await click('路由器 R' + router);
    const edge = router === 1 || router === 4;
    for (const id of edge ? ['lan2'] : ['lan2', 'lan1']) {
      await click(id);
      await click('删除端口 ' + id);
      if (await btn('确认删除').isVisible()) await click('确认删除');
    }
    if (edge) {
      await click('lan1');
      await address(router === 1 ? '172.20.11.1' : '172.20.22.1', 24);
    }
    for (const [p, suffix] of ports.entries()) {
      await click('ppp' + (p + 1));
      await address('10.70.' + suffix, 30);
      if (router === 2 && p === 1) await fill('出口 MTU', 700);
    }
  }
  for (const [a, b, first, last] of [[1, 2, 1, 1], [2, 3, 2, 1], [3, 4, 2, 1], [1, 4, 2, 2]]) {
    await wire('路由器 R' + a, '路由器 R' + b, 'ppp' + first, 'ppp' + last);
  }
  for (const [side, router] of [[1, 1], [2, 4]]) {
    await wire('主机 H' + side, '交换机 S' + side, 'eth0', 'p1');
    await wire('交换机 S' + side, '路由器 R' + router, 'p2', 'lan1');
  }
  assert.equal(await links(), 8);
  for (let i = 1; i <= 8; i++) {
    await edit('链路 L' + i);
    await fill('时延 (ms)', 50);
    if (i === 4) await label('初始接通').uncheck();
  }
  await configureUdp(click, label, fill, 18000);
  await click('添加 UDP 任务');
  await fill('次数', 30);
  await fill('IP 总长 (B)', 1500);
  await click('时序');
  await fill('预热时长', 5200);
  await label('冷启动 ARP').uncheck();
  for (const [ms, up] of [[-2700, true], [5000, false], [11000, true]]) {
    await click('新增动作');
    await label('定时链路').last().selectOption('L4');
    await label('通断').last().selectOption(String(up));
    await setLast('时刻 (ms)', ms);
  }
  const a = await run('campus-700');
  await edit('链路 L2');
  await fill('R2 出口 MTU', 1500);
  const b = await run('campus-1500');
  assert.deepEqual(differences(a.project, b.project), [['/nodes/R2/ports/ppp2/mtu', 700, 1500]]);
  for (const { result } of [a, b]) {
    const { sent, delivered, lost, packets } = result.metrics;
    assert.deepEqual([sent, delivered, lost], [30, 28, 2]);
    assert.deepEqual(packets.filter(p => p.reason).map(p => [p.ordinal, p.reason]),
      [[11, 'no_route'], [12, 'no_route']]);
    const hop = n => packets.find(p => p.ordinal === n).path;
    assert.deepEqual(hop(10), ['H1', 'S1', 'R1', 'R4', 'S2', 'H2']);
    assert.deepEqual(hop(13), ['H1', 'S1', 'R1', 'R2', 'R3', 'R4', 'S2', 'H2']);
    assert.deepEqual(hop(30), hop(10));
  }
  assert.equal(a.result.metrics.fragments, 30);
  assert.equal(b.result.metrics.fragments, 0);
  const rerouted = a.result.metrics.packets.find(p => p.ordinal === 13);
  assert.equal(rerouted.fragments, 3);
  const trace = a.result.events.filter(e => e.traceId === rerouted.traceId);
  assert.ok(trace.some(e => e.kind === 'SPLIT' && e.nodeId === 'R2' && e.data.mtu === 700));
  assert.deepEqual(trace.filter(e => ['REASSEMBLED', 'DELIVER'].includes(e.kind))
    .map(e => [e.nodeId, e.kind]), [['H2', 'REASSEMBLED'], ['H2', 'DELIVER']]);
}

async function shared({ click, label, fill, setLast, nodes, links, wire, edit, run }) {
  await fill('主机数量', 3);
  await fill('交换机数量', 1);
  await click('放入画布');
  assert.equal(await nodes(), 4);
  for (const [i, id] of ['A', 'B', 'C'].entries()) {
    await click('主机 H' + (i + 1));
    await click('修改设备编号');
    await fill('设备编号', id);
    await click('确定');
    await fill('IPv4 地址', '172.31.9.' + (i + 1) * 10);
    await fill('前缀长度', 24);
    await wire('主机 ' + id, '交换机 S1', 'eth0', 'p' + (i + 1));
  }
  assert.equal(await links(), 3);
  await configureUdp(click, label, fill, 5000);
  for (const [source, start, bytes] of [['A', 100, 80], ['B', 1200, 80], ['A', 3000, 1500], ['B', 3000, 1500]]) {
    await click('添加 UDP 任务');
    await label('源主机').last().selectOption(source);
    assert.equal(await label('目标主机').last().inputValue(), 'C');
    await setLast('起点 (ms)', start);
    await setLast('IP 总长 (B)', bytes);
  }
  const a = await run('shared-1000');
  await edit('链路 L3');
  await fill('速率 (kbit/s)', 100);
  const b = await run('shared-100');
  assert.deepEqual(differences(a.project, b.project), [['/links/L3/rateKbps', 1000, 100]]);
  for (const [round, delays, txMs] of [[a, [66, 66, 46, 59], 13], [b, [83, 83, 155, 277], 122]]) {
    assert.equal(round.result.metrics.delivered, 4);
    assert.deepEqual(round.result.metrics.packets.map(p => p.doneMs - p.sentMs), delays);
    const shared = round.result.events.filter(e =>
      e.kind === 'TX' && e.nodeId === 'S1' && e.portId === 'p3' && e.tMs >= 3000);
    assert.deepEqual(shared.map(e => [e.data.txMs, e.data.queuedMs]), [[txMs, 0], [txMs, txMs]]);
  }
}

for (const scenario of [campus, shared]) await withBrowser(url, ctx => build(ctx, scenario));
console.log('空画布重建校园和共享出口，已核对四轮回放与 CSV', out);
