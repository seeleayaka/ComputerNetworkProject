import assert from 'node:assert/strict';
import test from 'node:test';
import { Draft, keyOf, sourceKey } from '../../studio/src/project.js';
import { declaration, trafficFor, stack, checkTrialSteps, validSamples } from '../../studio/src/extension-model.js';
import { addExample } from '../../studio/src/extension-setup.js';
import { channelList, seriesFor, readings, checkReadings } from '../../studio/src/signals.js';
import { meterSlice } from '../../studio/src/layers.js';
import { receipts } from '../../studio/src/frames.js';
import { direction } from '../../studio/src/traffic.js';
import { checkRows } from '../../studio/src/study.js';
import templates from '../../studio/build/extensions.json' with { type: 'json' };

function sample() {
  const p = new Draft().data;
  const x = structuredClone(templates.temperature);
  p.extensions = [x];
  addExample(p, x, trafficFor(x));
  const data = { protocol: x.id, name: x.name, layer: x.layer, lower: x.lower, programId: x.receive,
    callback: 'on_receive', role: 'receive', action: 'up', note: '读取', inputs: { values: {}, hex: '5401070000' },
    outputs: { values: { temp: 0 }, hex: '' }, observations: { celsius: 0 } };
  const a = { seq: 1, kind: 'EXTENSION', nodeId: 'H2', tMs: 1, portId: 'eth0', traceId: 't', data };
  const b = structuredClone(a);
  b.seq = 2;
  b.data.inputs.hex = '540107ffda';
  b.data.outputs.values.temp = -38;
  b.data.observations.celsius = -3.8;
  return { p, x, a, b };
}

test('对比只允许改本机启用的发送版本声明的整数输入，原稿及输出不变', () => {
  const { p, x } = sample();
  const flow = p.flows[0];
  flow.traffic.values = {};
  const before = structuredClone(p);
  const compare = (field, values = [234, 0, -38]) => {
    const sweep = { variable: 'flow.' + flow.id + '.input.' + field, values };
    const rows = values.map((value, index) => {
      const project = structuredClone(p);
      project.flows[0].traffic.values[field] = value;
      return { index, value, project };
    });
    return checkRows(p, { sweep }, rows);
  };
  assert.equal(compare('temp')[2].project.flows[0].traffic.values.temp, -38);
  assert.throws(() => compare('version', [1, 2]));
  assert.throws(() => compare('unexpected'));
  assert.throws(() => compare('temp.extra'));
  assert.throws(() => compare('temp', [0, -32769]));
  assert.deepEqual(p, before);
  p.nodes.find(n => n.id === flow.source).extensionRoles = { [x.id]: { send: null } };
  assert.throws(() => compare('temp'));
});

test('同毫秒读数、负值和零值只取当前或更早记录，未采集不会补值', () => {
  const { p, a, b } = sample();
  const run = { project: p, events: [a,b], state: { seq: 0 } };
  const slice = () => meterSlice(run, { layer: 'app' });
  assert.equal(seriesFor(p, slice()), null);
  assert.deepEqual(channelList(p, slice()), []);
  run.state.seq = 1;
  const first = seriesFor(p, slice());
  assert.deepEqual(first.points.map(d => d.values), [[0]]);
  assert.equal(first.items[0].unit, '°C');
  run.state.seq = 2;
  const pair = { signal: 'EXTENSION/temperature/signal/celsius', overlay: 'EXTENSION/temperature/outputs/temp', kind: 'bars' };
  assert.deepEqual(seriesFor(p, slice(), pair).points.map(d => d.values), [[0, 0], [-3.8, -3.8]]);
  const pinned = meterSlice(run, { layer: 'app', selected: 1 });
  assert.equal(seriesFor(p, pinned).items[0].value, 0);
  run.state.seq = 1;
  assert.equal(seriesFor(p, slice(), pair).points.length, 1);
  const hidden = structuredClone(a);
  for (const k of ['inputs','outputs','observations']) delete hidden.data[k];
  assert.deepEqual(readings(p, hidden), []);
  assert.equal(seriesFor(p, { event: hidden, position: 0, rows: [hidden] }), null);
});

test('自动读数跟随当前调用，交付只沿用同一设备同一业务的读数', () => {
  const { p, a, b } = sample();
  const end = { seq: 3, kind: 'DELIVER', traceId: 't', nodeId: 'H2', tMs: 2, data: {} };
  const scope = { rows: [a, b, end], event: end, position: 2 };
  b.traceId = 'other';
  assert.equal(seriesFor(p, scope).items[0].seq, 1);
  assert.equal(seriesFor(p, { ...scope, event: { ...end, nodeId: 'H3' } }), null);
  const unrelated = { ...end, kind: 'SEND', traceId: 'third' };
  const next = { ...scope, rows: [a, b, unrelated], event: unrelated };
  assert.equal(seriesFor(p, next), null);
  assert.equal(seriesFor(p, next, { signal: 'EXTENSION/temperature/signal/celsius' }).items[0].seq, 2);
});

test('同一业务按下层协议、去回方向和实际 IP 标识区分重传以及重组', () => {
  const project = { extensions: [templates.http, templates.tcp] };
  const send = { packetId: 1, ipBytes: null, src: 'A', dst: 'B', traffic: { kind: 'extension', protocol: 'http' } };
  const header = { src: 'A', dst: 'B', protocol: 6, ident: 129, len: 157 };
  const reply = { ...header, src: 'B', dst: 'A', len: 232 };
  assert.equal(direction(header, send, project), 'request');
  assert.equal(direction(reply, send, project), 'reply');
  assert.equal(direction({ ...header, protocol: 1 }, send, project), null);
  const events = [{ seq: 1, kind: 'SEND', data: send },
    { seq: 2, kind: 'SPLIT', data: { headerIn: header } },
    { seq: 3, kind: 'SPLIT', data: { headerIn: reply } },
    { seq: 4, nodeId: 'a', kind: 'REASSEMBLED', data: { ident: 129 } }];
  const nodes = { a: { ports: { eth: { ip: 'A' } } }, b: { ports: { eth: { ip: 'B' } } } };
  const run = { events, project, history: () => events, state: { nodes } };
  assert.equal(receipts(run, 'flow', 'reply').joined.seq, 4);
  assert.equal(receipts(run, 'flow').joined, undefined);
  events.push({ seq: 5, kind: 'SPLIT', data: { headerIn: { ...header, ident: 193 } } },
    { seq: 6, nodeId: 'b', kind: 'REASSEMBLED', data: { ident: 129 } });
  assert.equal(receipts(run, 'flow').split.seq, 5);
  assert.equal(receipts(run, 'flow').joined, undefined);
  assert.equal(receipts(run, 'flow').length, 137);
  assert.equal(receipts(run, 'flow', 'reply').length, 212);
  events.push({ seq: 7, nodeId: 'b', kind: 'REASSEMBLED', data: { ident: 193 } });
  assert.equal(receipts(run, 'flow').joined.seq, 7);
});

test('同一层可换表，编辑视图保留信任和仿真结果，换源码重新审阅', () => {
  const { p } = sample();
  const draft = new Draft(p);
  draft.trusted = true;
  draft.edit(q => { q.instruments = { application: { kind: 'bars', signal: 'EXTENSION/temperature/outputs/temp' } }; });
  assert.equal(keyOf(p), keyOf(draft.data));
  assert.equal(sourceKey(p), sourceKey(draft.data));
  assert.ok(draft.trusted && draft.dirty);
  draft.edit(q => { q.extensions[0].programs[0].source += '\n# edited'; });
  assert.equal(draft.trusted, false);
  assert.notEqual(keyOf(p), keyOf(draft.data));
});

test('字段、单位和采样名来自 Python 的静态接口，重命名协议可复用同一张表', () => {
  const { p, x, a } = sample();
  x.name = a.data.name = '湿度仪';
  x.id = a.data.protocol = 'humidity';
  x.programs[0].source = x.programs[0].source.replaceAll('celsius', 'humidity').replaceAll('接收温度','室内湿度')
    .replaceAll('°C', '%');
  a.data.observations = { humidity: 0 };
  assert.deepEqual(readings(p,a)[0], { key: 'EXTENSION/humidity/signal/humidity', value: 0,
    primary: true, unit: '%', name: '室内湿度', group: '湿度仪' });
  assert.ok(validSamples(x.programs[0], { humidity: 0 }));
  assert.ok(!validSamples(x.programs[0], { humidity: 'not a number' }));
  assert.throws(() => declaration({ source: 'INTERFACE = {"ports":[{"name":"a","port":1,"nextPort":2}]}' }));
  assert.throws(() => declaration({ source: 'INTERFACE = {"fields":[{"key":"n","name":"a","type":"u8","initial":350}]}' }));
  assert.throws(() => declaration({ source: 'INTERFACE = {"signals":[],"signals":[]}' }));
  assert.deepEqual(declaration({ source: '# 说明\nINTERFACE = {"ports":[]}\nraise RuntimeError()' }).signals, []);
});

test('服务依赖严格向下，端口列表本身不会添加第二条业务', () => {
  const p = new Draft().data;
  const x = structuredClone(templates.mail);
  x.programs[0].source = x.programs[0].source.replace(', "nextPort": 110', '');
  p.extensions = [x, structuredClone(templates.tcp)];
  addExample(p, x, trafficFor(x));
  assert.equal(p.flows.length, 1);
  assert.deepEqual(stack(p, x.id).map(r => r.id), ['mail', 'tcp']);
  const draft = new Draft(p);
  assert.throws(() => draft.edit(q => { q.extensions[1].lower = 'mail'; }));
  assert.throws(() => draft.edit(q => { q.extensions[0].receive = 'tcp-v1'; }));
  assert.throws(() => draft.edit(q => { q.flows[0].ipBytes = 120; }));
});

test('拒绝单层未发送的字节、伪造采样、错误版本和不属于本层的输入', () => {
  const { p, x, a } = sample();
  const active = { protocol: x.id, extensions: [x], body: '', values: { temp: 0 } };
  const send = structuredClone(a.data);
  Object.assign(send, { role: 'send', callback: 'on_send', action: 'down',
    inputs: { values: { tag: 84, version: 1, seq: 7, temp: 0 }, hex: '' }, outputs: a.data.inputs });
  delete send.observations;
  const steps = [{ nodeId: 'Sender', tMs: 0, data: send }, { nodeId: 'Receiver', tMs: 1, data: a.data }];
  checkTrialSteps(active, steps);
  for (const bad of [{ programId: 'temperature-v2' }, { layer: 'physical' }, { observations: { unknown: 0 } },
    { inputs: { hex: 'ff', values: {} } }, { outputs: { hex: '', values: { temp: 32768 } } }]) {
    const copy = structuredClone(steps);
    Object.assign(copy[1].data, bad);
    assert.throws(() => checkTrialSteps(active, copy));
  }
  const sent = { target: 'H2', event: { nodeId: 'H1', data: { traffic: trafficFor(x) } } };
  checkReadings(p, a, sent, assert.ok);
  const parent = { kind: 'PROTOCOL', data: { protocol: 'udp', role: 'receive', outputs: { payload: '00' } } };
  assert.throws(() => checkReadings(p, a, sent, assert.ok, parent), /字节/);
});
