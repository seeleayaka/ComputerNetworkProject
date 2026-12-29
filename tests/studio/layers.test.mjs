import assert from 'node:assert/strict';
import test from 'node:test';
import { layers, framePair, layerTitle, meterSlice, signalBits } from '../../studio/src/layers.js';

const replay = () => {
  const wire = { linkId: 'L', frameId: 'f', from: {nodeId: 'A'}, to: {nodeId: 'B'} };
  const events = [
    ['PROTOCOL', 'A', { protocol: 'udp' }],
    ['TX', 'A', wire], ['LINK', null, { linkId: 'L' }], ['WIRE_DROP', 'B', wire],
    ['PROTOCOL_OFF', 'B', { protocol: 'udp', role: 'receive' }],
    ['RIP_RX', 'R', {}], ['DNS', 'B', {}],
  ].map(([kind, nodeId, data], i) => ({ seq: i+1, kind, nodeId, data, traceId: i === 5 ? 'control' : 'f1' }));
  return { events, project: { links: [{id:'L',a:wire.from,b:wire.to}] }, state:{seq:7} };
};
test('五层覆盖独立协议，也按设备、业务和事件筛选', () => {
  const run = replay();
  const protocols = [['line'], ['bridge','ppp','ethernet'], ['arp','rip','icmp','ipv4'], ['udp'], ['dns']];
  protocols.forEach((group, i) => group.forEach(name => assert.equal(layerTitle(name), layers[i][1])));
  const rows = query => meterSlice(run, query).rows.map(e => e.seq);
  assert.deepEqual(rows({layer:'line',nodeId:'B'}), [2,3,4]);
  assert.deepEqual(rows({layer:'link',nodeId:'B'}), []);
  assert.deepEqual(rows({layer:'transport',trace:'f1'}), [1,5]);
  assert.deepEqual(rows({layer:'transport',kind:'PROTOCOL_OFF'}), [5]);
  assert.deepEqual(rows({layer:'network',trace:'f1'}), []);
  assert.deepEqual(rows({layer:'app'}), [7]);
});
test('按帧号配对，回退游标不透露接收、断线或丢弃', () => {
  const run = replay();
  const tx = run.events[1], end = run.events[3];
  assert.deepEqual(framePair(run, tx), {tx, end});
  run.state.seq = 2;
  const visible = meterSlice(run, {layer:'line',selected:4});
  assert.equal(visible.next, 3);
  assert.deepEqual(visible.types, ['TX']);
  assert.deepEqual(visible.rows, [tx]);
  assert.equal(visible.event, tx);
  assert.deepEqual(framePair(run, tx), {tx,end:null});
  run.state.seq = 0;
  assert.deepEqual(framePair(run, tx), {tx:null,end:null});
  assert.deepEqual(meterSlice(run, {layer:'line'}).rows, []);
});
test('按高位在前读取实际采样，不合成理想编码', () => {
  assert.equal(signalBits('00ff69'), '000000001111111101101001');
  assert.equal(signalBits('0Faa', 3, 7), '0111110');
  assert.equal(signalBits('zz'), '');
});
