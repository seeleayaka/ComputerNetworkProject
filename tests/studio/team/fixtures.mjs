// Create training inputs from reviewed repository scenarios in a fresh folder.
// Do not trust or run a participant's files to make examples.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, copyFile, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { root, preparedProject } from '../helpers.mjs';
import { topicBrowser } from '../topic-browser.mjs';
import { duplexBrowser, vlanAdmission } from '../workbench-browser.mjs';

const projects = [
  ['T01 三主机学习', 'lan3', true], ['T02 同网始终泛洪', 'lan3-flood'],
  ['P01 全协议校园网', 'programmable'], ['P02 两种接收版本', 'roles-lan'],
  ['P03 两主机内置采集', 'roles-builtin', true], ['P04 两主机采集', 'capture'],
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
  flush: 'K08 清空缓存', rip: 'K09 路由器动态操作',
};

const read = async file => JSON.parse(await readFile(join(root, file), 'utf8'));
export async function teamFiles(ctx, { run, trust }) {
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
    if (name.startsWith('T01')) {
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
  await copyFile(join(root, 'scenarios/studies/campus-mtu.study.json'), join(aux, 'campus-mtu.study.json'));
  await emit(out, 'manifest', info);
  console.log('Sample pairs', info.length);
}
