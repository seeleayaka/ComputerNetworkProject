// Create training inputs from reviewed repository scenarios in a fresh folder.
// Do not trust or run a participant's files to make examples.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, copyFile, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { verifyVariants } from './variants.mjs';
import { root, preparedProject } from '../helpers.mjs';
import { extensionSuite } from '../extensions-live.mjs';
import { topicBrowser } from '../topic-browser.mjs';
import { duplexBrowser, vlanAdmission } from '../workbench-browser.mjs';

const projects = [
  ['T01 三主机学习', 'lan3', true], ['T02 同网始终泛洪', 'lan3-flood'],
  ['P01 全协议校园网', 'programmable'], ['P02 两种接收版本', 'roles-lan'],
  ['P03 两主机内置采集', 'roles-builtin', true], ['P04 关闭输入采集', 'capture', false, p => {
    Object.assign(p.settings, { captureInputs: false, captureBuiltins: false });
  }],
  ['R01 校园网基线', 'campus', true], ['R02 大出口', 'campus', false, p => {
    p.nodes.find(n => n.id === 'R2').ports.find(v => v.id === 'ppp23').mtu = 1500;
  }],
  ['R03 禁止分片', 'campus', false, p => { p.flows[0].df = true; }],
  ['R04 丢一片', 'campus', false, p => {
    p.settings.dropOnce = { flowId: 'data', ordinal: 13, nodeId: 'R2', portId: 'ppp23', fragmentIndex: 2 };
  }],
  ['R05 拒绝备用路由', 'campus-reject'], ['R06 跨网段基线', 'direct', true],
  ['R07 TTL 为 1', 'direct', false, p => { p.flows[0].ttl = 1; }],
  ['R08 源前缀过宽', 'direct', false, p => { p.nodes.find(n => n.id === 'PC-A').ports[0].bits = 16; }],
  ['R09 仅 RIP 通告', 'roles-rip'],
  ['W01 应答分片', 'roles-dns'], ['W02 混合业务', 'traffic'], ['W03 UDP 与回显', 'services'],
];
const controls = {
  first: 'K01 首次交付', blocked: 'K02 缺地址与正常帧', port: 'K03 关闭端口', direction: 'K04 单向阻断',
  off: 'K05 协议停用', recovery: 'K06 恢复协议', timed: 'K07 首次交付后停用',
  flush: 'K08 清空缓存', rip: 'K09 四路由器通告',
};

const read = async file => JSON.parse(await readFile(resolve(root, file), 'utf8'));
export async function teamFiles(ctx, { run, seek, until, atEnd, starts, trust }) {
  const { page, btn, click, save, upload } = ctx;
  page.setDefaultTimeout(18000);
  const out = await mkdtemp(join(root, 'build/team-files-'));
  console.log(out);
  const lib = join(out, 'NetLab实验目录');
  const aux = join(out, '辅助材料');
  for (const folder of [aux, ...['网络拓扑', '网络快照', '实验记录'].map(n => join(lib, n))])
    await mkdir(folder, { recursive: true });
  const emit = (dir, filename, doc) => writeFile(join(dir, filename + '.json'), JSON.stringify(doc), { flag: 'wx' });
  const info = [];
  const collect = async (name, topology = false) => {
    if (await btn('实验编排').getAttribute('aria-current') === 'page') await click('网络工作台');
    if (await btn('待审阅').count()) await trust();
    const payload = await run();
    if (!name) return payload;
    const snapshot = JSON.parse(await save());
    const record = JSON.parse(await save('保存实验记录'));
    assert.equal(record.format, 'netlab-record');
    assert.deepEqual(record.message.payload.events, payload.events);
    const id = record.request.planId;
    const active = await preparedProject(page, record);
    const plan = snapshot.plans.find(p => p.id === id) || snapshot.plans[0];
    assert.deepEqual(await preparedProject(page, snapshot, plan?.id), active, name + ' 回放输入与快照有差异');
    record.name = name;
    const opened = await page.request.post(new URL('/api/v2/files/open', page.url()).href, { data: { file: record } });
    assert.ok(opened.ok(), (await opened.text()).slice(0, 160));
    assert.deepEqual((await opened.json()).message, record.message);
    await emit(join(lib, '网络快照'), name + '.snapshot', snapshot);
    await emit(join(lib, '实验记录'), name + '.record', record);
    if (topology) {
      const skeleton = JSON.parse(await save('保存网络拓扑'));
      assert.ok(!skeleton.nodes.some(node => node.ports.some(p => p.ip || p.gateway)));
      await emit(join(lib, '网络拓扑'), name + '.topology', skeleton);
    }
    if (name.startsWith('X02')) {
      const water = snapshot.project.extensions.find(p => p.id === 'water' || p.key === 'water') ?? snapshot.project.extensions[0];
      const program = water.programs.find(p => p.id === water.send);
      assert.match(program.source, /实际高度/);
      await writeFile(join(aux, 'water.py'), program.source, { flag: 'wx' });
    }
    if (name.startsWith('T01')) {
      const many = join(out, '压力材料');
      await mkdir(many);
      for (let n = 1; n <= 60; n++) {
        const file = structuredClone(snapshot);
        file.plans[0].name = '压测-' + String(n).padStart(3, '0');
        await emit(many, file.plans[0].name + '.snapshot', file);
      }
      await emit(many, '无效文件', { format: 'invalid' });
      await emit(aux, 'T01 原始事件', record.message);
      const cut = structuredClone(record);
      cut.message.payload.events.pop();
      await emit(aux, '反例-截短记录.record', cut);
      await emit(aux, '反例-无效文件', { format: 'invalid' });
    }
    const m = payload.metrics;
    const row = { name, nodes: active.nodes.length, links: active.links.length, events: payload.events.length,
      sent: m.sent, delivered: m.delivered, lost: m.lost, fragments: m.fragments, end: payload.endMs,
      inputs: payload.events.filter(e => e.kind === 'LAB_INPUT').length,
      outputs: payload.events.filter(e => e.kind === 'LAB_OUTPUT').length, plan: plan?.name, topology };
    info.push(row);
    console.log(name, row.events, m.sent, m.delivered, m.lost, '帧/比特', row.inputs, row.outputs);
    return payload;
  };
  // All these steps use the same controls as a student starting from blank.
  async function steps(test, names) {
    await test(ctx, () => collect(names.shift()));
    assert.equal(names.length, 0);
    await click('网络工作台');
    await save();
    await click('新建工程');
  }
  await steps((ctx, run) => extensionSuite(ctx, { run, seek, until, atEnd, starts, trust }), [
    'X01 温度为零', 'X02 自写液位', 'X03 液位停收', 'X04 TCP 正常',
    'X05 TCP 丢数据', 'X06 TCP 丢确认', 'X07 HTTP 双机', 'X08 邮件收发', 'X09 VLAN 双交换机',
  ]);
  await steps(topicBrowser, ['W04 数字线路', 'W05 长度帧', 'W06 TCP 重传', 'W07 只看 HTTP', 'W08 网页和图片']);
  await steps(vlanAdmission, ['T03 VLAN 阻断', 'T04 VLAN 恢复']);
  await steps(duplexBrowser, ['T05 双向各三十帧']);
  for (const [name, base, topology, alter] of projects) {
    const folder = ['capture', 'services'].includes(base) ? 'contracts/v1/experiments' : 'scenarios';
    const file = await read(folder + '/' + base + '.project.json');
    Object.assign(file.settings, { captureInputs: true, captureBuiltins: true });
    if (alter) alter(file);
    await upload(file, name + '.project.json');
    await click('信任并导入');
    await btn('重命名工程').waitFor();
    await collect(name, topology);
  }
  for (const [key, name] of Object.entries(controls)) {
    const path = 'build/prob-examples/' + key;
    await upload(await read(path + '.prepare.json'), name + '.prepare.json');
    await click('信任并导入');
    await btn('重命名工程').waitFor();
    const actual = await collect(name);
    assert.deepEqual(actual.events, (await read(path + '.record.json')).message.payload.events);
  }
  for (const file of [
    'examples/bridge-flood.py', 'examples/invalid-port.project.json', 'examples/lan3.project.json',
    'protocols/arp.library.json', 'protocols/quiet.library.json', 'protocols/arp.replay.json',
    'protocols/quiet.replay.json', 'experiments/arp.experiment.json', 'experiments/fragments.experiment.json',
    ...['line', 'ethernet', 'ppp', 'ipv4', 'udp', 'dns'].map(k => 'experiments/' + k + '-peer.experiment.json'),
  ]) await copyFile(join(root, 'contracts/v1', file), join(aux, file.split('/')[1]));
  const study = 'R01-MTU.study.json';
  await copyFile(join(root, 'docs/python-lab/team-tests', study), join(aux, study));
  await verifyVariants(ctx, { lib, info, run, trust });
  let total = 0;
  // Reopen only snapshots just exported by this suite. End with the R01 sweep.
  const baseline = info.find(row => row.name.startsWith('R01 '));
  for (const { name } of [...info.filter(row => row !== baseline), baseline]) {
    const filename = name + '.snapshot.json';
    const snapshot = await read(join(lib, '网络快照', filename));
    const record = await read(join(lib, '实验记录', name + '.record.json'));
    console.log('Reopen', name);
    await upload(snapshot, filename);
    if (snapshot.plans.length > 1) await click('打开编排');
    await click('信任并导入');
    assert.deepEqual(JSON.parse(await save()), snapshot, name + ' 重开快照有变化');
    const replay = await run();
    assert.deepEqual(replay.events, record.message.payload.events, name + ' 事件不一致');
    assert.deepEqual(replay.metrics, record.message.payload.metrics, name + ' 统计不一致');
    total += replay.events.length;
  }
  await click('实验编排');
  await click('批量实验');
  await ctx.label('选择对比文件').setInputFiles(join(aux, study));
  await page.locator('.study-status').filter({ hasText: '已套用' }).waitFor();
  await click('开始对照');
  await btn('编辑参数').waitFor({ timeout: 60000 });
  assert.deepEqual(await page.locator('.study-results .study-reading b').allInnerTexts(), ['3', '0']);
  console.log('Verified events', total, 'R01-MTU 3 / 0');
  await emit(out, 'manifest', info);
  console.log('Sample pairs', info.length);
}
