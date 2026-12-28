'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const frames=require('../companion/frames.js');
const {run}=require('../companion/checksum.js');
const native=frames.create({id:8,ttl:30});
const defaults=frames.create();

// Independent reference: add every word before folding the combined carries.
function reference(bytes,zeroField=false) {
  const header=Buffer.from(bytes);
  if (zeroField) header.writeUInt16BE(0,10);
  let total=0;
  for (let i=0;i<(header[0]&15)*4;i+=2) total+=header.readUInt16BE(i);
  while (total>=65536) total=total%65536+Math.floor(total/65536);
  return total;
}

test('独立浏览器脚本与 Node 接口一致，可跨窗口读取 Uint8Array',()=>{
  const sandbox={window:{}};
  vm.runInNewContext(fs.readFileSync(require.resolve('../companion/checksum.js'),'utf8'),sandbox);
  const api=sandbox.window.PTChecksum;
  const bytes=native.fragments[0].bytes;
  assert.deepEqual(structuredClone(api.run(bytes)),run(bytes));
  assert.deepEqual(structuredClone(api.run(bytes,{ttl:29})),run(bytes,{ttl:29}));
});

test('按页面使用的 ID 8、出口 TTL 30 核对三个分片及分片前模板',()=>{
  const result=native.fragments.map(f=>run(f.bytes));
  assert.deepEqual(result.map(r=>r.computed),[0xdb24,0xdad9,0xfbce]);
  assert.deepEqual(result.map(r=>r.steps[3].word),[0x2000,0x204b,0x0096]);
  for (const r of result) {
    assert.equal(r.original,r.computed);
    assert.equal(r.ttl,30);
    assert.equal(r.steps[2].word,8);
    assert.equal(r.valid,true);
  }
  assert.equal(run(native.original).computed,0xf7b4);
});

test('保留合成器默认 ID 13、TTL 126 的校验值，不把载荷当首部',()=>{
  const result=defaults.fragments.map(f=>run(f.bytes));
  assert.deepEqual(result.map(r=>r.computed),[0x7b1f,0x7ad4,0x9bc9]);
  assert.ok(result.every(r=>r.ttl===126 && r.valid && r.original===r.computed));
  const bytes=defaults.original.slice(),before=run(bytes);
  assert.equal(before.computed,0x97af);
  bytes.fill(0xff,20);
  assert.deepEqual(run(bytes),before);
  assert.deepEqual(run(bytes.subarray(0,20)),before);
});

test('从首部第一个字开始，以网络序逐字展示两次进位回加，第六个字置零',()=>{
  const {steps}=run(native.fragments[0].bytes);
  assert.equal(steps.length,10);
  assert.deepEqual(steps.map(s=>s.word),[0x4500,0x026c,8,0x2000,0x1e01,0,0xc0a8,0x0a0a,0xc0a8,0x140a]);
  assert.deepEqual(steps.map(s=>s.after),[0x4500,0x476c,0x4774,0x6774,0x8575,0x8575,0x461e,0x5028,0x10d1,0x24db]);
  assert.deepEqual(steps[6],{word:0xc0a8,before:0x8575,sum:0x1461d,carry:1,after:0x461e});
  for (const [i,s] of steps.entries()) {
    assert.equal(s.before,i===0?0:steps[i-1].after);
    assert.equal(s.sum,s.before+s.word);
    assert.equal(s.carry,Number(s.sum>=65536));
    assert.equal(s.after,s.sum%65536+s.carry);
  }
});

test('改 TTL 保留旧字段并失效，恢复 TTL 或写入重算值后均可通过',()=>{
  for (const [i,p] of native.fragments.entries()) {
    const bytes=Buffer.from(p.bytes);
    const copy=Buffer.from(bytes);
    const changed=run(bytes,{ttl:29});
    assert.deepEqual(bytes,copy);
    assert.equal(changed.ttl,29);
    assert.equal(changed.steps[4].word,0x1d01);
    assert.equal(changed.original,p.checksum);
    assert.equal(changed.computed,[0xdc24,0xdbd9,0xfcce][i]);
    assert.equal(changed.valid,false);
    assert.equal(run(bytes,{ttl:30}).valid,true);
    bytes[8]=29;
    assert.deepEqual(run(bytes),changed);
    bytes.writeUInt16BE(changed.computed,10);
    assert.equal(run(bytes).valid,true);
    assert.equal(reference(bytes),0xffff);
  }
});

test('IHL 6 到 15 的选项参与计算，保留子视图以外的字节和非对齐起点',()=>{
  for (let words=6;words<=15;words++) {
    const size=words*4;
    const buffer=Buffer.alloc(size+19,0xa5);
    const bytes=buffer.subarray(3,3+size+7);
    bytes.set(native.original.subarray(0,20));
    bytes[0]=0x40|words;
    bytes.writeUInt16BE(bytes.length,2);
    bytes.fill(1,20,size);
    bytes.writeUInt16BE(0xffff-reference(bytes,true),10);
    const snapshot=Buffer.from(buffer);
    const r=run(bytes);
    assert.equal(r.steps.length,words*2);
    assert.equal(r.steps.at(-1).word,0x0101);
    assert.equal(r.valid,true);
    assert.equal(r.computed,bytes.readUInt16BE(10));
    for (const ttl of [0,1,254,255]) {
      const custom=Buffer.from(bytes);
      custom[8]=ttl;
      assert.equal(run(bytes,{ttl}).computed,0xffff-reference(custom,true));
    }
    assert.deepEqual(buffer,snapshot);
    bytes[size-1]^=1;
    assert.equal(run(bytes).valid,false);
  }
});

test('按包含旧字段的折叠和验证，覆盖反码加法的两种零表示',()=>{
  const bytes=Buffer.from(native.original.subarray(0,20));
  bytes.writeUInt16BE(0,4);
  bytes.writeUInt16BE(0,10);
  bytes.writeUInt16BE(0xffff-reference(bytes),4);
  assert.equal(run(bytes).computed,0);
  for (const value of [0,0xffff,1,0xfffe]) {
    bytes.writeUInt16BE(value,10);
    const r=run(bytes);
    assert.equal(r.original,value);
    assert.equal(r.computed,0);
    assert.equal(r.valid,reference(bytes)===0xffff);
  }
});

test('拒绝错误字节类型、版本、被截断的首部、非法总长和越界 TTL',()=>{
  for (const bad of [null,undefined,[],new Uint16Array(20),new Uint8ClampedArray(20),
    new DataView(new ArrayBuffer(20)),new ArrayBuffer(20)]) assert.throws(()=>run(bad),TypeError);
  const header=native.original.slice(0,20);
  assert.throws(()=>run(header.subarray(0,19)),RangeError);
  for (const first of [0x65,0x44,0x46,0x4f]) {
    const wrong=header.slice();
    wrong[0]=first;
    assert.throws(()=>run(wrong),RangeError);
  }
  const short=header.slice();
  short[2]=0; short[3]=19;
  assert.throws(()=>run(short),RangeError);
  for (const ttl of [-1,256,2.5,'30',false,null,NaN,Infinity]) {
    assert.throws(()=>run(header,{ttl}),RangeError);
  }
});
