import test from 'node:test';
import assert from 'node:assert/strict';
import { lineEvidence } from '../../studio/src/evidence.js';

function signals() {
  const record = (seq,tMs,kind,nodeId,data) => ({ seq, tMs, kind, nodeId, data,
    portId:'eth0', traceId:'data', parentSeq:seq === 1 ? null : seq-1 });
  return {
    captureBuiltins:true,
    events:[
      record(1,0,'PROTOCOL','A',{protocol:'line',role:'send',action:'send',inputs:{payload:'a5'},outputs:{raw:'9966'}}),
      record(2,4,'TX','A',{frameHex:'a5',queuedMs:4}),
      record(3,11,'RX','B',{}),
      record(4,11,'PROTOCOL','B',{protocol:'line',role:'receive',action:'accept',inputs:{raw:'9966'},outputs:{payload:'a5'}}),
    ],
  };
}

function verify(result) {
  for (const event of result.events) lineEvidence(event,result,true);
}

test('物理编码可先于发送排队，实际收发必须交接同一电平与帧', () => {
  verify(signals());
  for (const damage of [
    e => e[0].data.inputs.payload = 'b5',
    e => e[0].data.outputs.raw = '123456',
    e => e[0].data.builtin = true,
    e => e[1].parentSeq = null,
    e => e[1].data.queuedMs = 3,
    e => e[1].data.preheatLevels = '9966',
    e => e[3].nodeId = 'A',
    e => e[3].tMs++,
    e => e[3].data.inputs.raw = '66ee',
    e => e[3].data.outputs.payload = 'a6',
    e => e[3].kind = 'PROTOCOL_OFF',
    e => e.pop(),
  ]) {
    const result = signals();
    damage(result.events);
    assert.throws(() => verify(result));
  }
});

test('预热排队跨零点的 TX 只接受有依据的电平证据，并与实际接收逐字节核对', () => {
  const result = signals(), rows = result.events;
  const tx = rows[1];
  rows[0] = { kind:'LINK', data:{} };
  tx.parentSeq = null;
  tx.data.queuedMs = 5;
  result.deviceRoles = { A: { line: { send:'manchester' } } };
  const check = () => { for (const e of rows) lineEvidence(e,result,false); };
  assert.throws(check);
  for (const bad of ['99','996600','99A6','gg66','9967',null]) {
    tx.data.preheatLevels = bad;
    assert.throws(check);
  }
  tx.data.preheatLevels = '9966';
  check();
  tx.data.queuedMs = 4;
  assert.throws(check);
  tx.data.queuedMs = 5;
  delete result.deviceRoles;
  assert.throws(check);
  tx.data.preheatLevels = rows[3].data.inputs.raw = 'a5';
  check();
  result.captureBuiltins = false;
  rows.pop();
  assert.throws(check);
  delete tx.data.preheatLevels;
  check();
});

test('解码不一致和停用可回放，但必须同时看到对应的丢弃原因', () => {
  const result = signals(), rows = result.events;
  rows[3].data.outputs.payload = 'ff';
  rows.push({...rows[3],seq:5,parentSeq:4,kind:'DROP',data:{reason:'line_decode_mismatch'}});
  verify(result);
  rows[3].kind='PROTOCOL_OFF';
  assert.throws(() => verify(result));
  rows[4].data.reason='disabled_line_receive';
  verify(result);
  rows[4].tMs++;
  assert.throws(() => verify(result));
});
