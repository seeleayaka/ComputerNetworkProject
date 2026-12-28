'use strict';
const assert=require('node:assert/strict');
const C=require('./load.cjs');
let count=0;
function test(name,body) {
  body();
  console.log('通过 '+String(++count).padStart(2,'0')+'　'+name);
}
const octets=s=>Uint8Array.from(Buffer.from(s.replaceAll(' ',''),'hex'));
const sample=octets('7E 7D 00 1F 11 13');
const vector=octets('7E FF 03 00 21 7D 5E 7D 5D 00 1F 11 13 BA 9D 7E');
const packet=()=>C.pack({src:'10.0.14.1',dst:'10.0.14.2',id:7,data:sample});
function pair(medium='p2p') {
  const clock=new C.Clock(), a=new C.Device(clock,'A'), b=new C.Device(clock,'B');
  const left=a.port('x'), right=b.port('y'), received=[];
  a.receive=b.receive=(port,bytes)=>received.push({port,bytes});
  const link=new C.Link('A-B',left,right,medium);
  return {clock,left,right,received,link};
}

test('CRC-16/IBM-SDLC 标准检查值和 RFC 1662 附录 C 余数',()=>{
  const input=new TextEncoder().encode('123456789');
  assert.equal(C.fcs16(input),0x906e);
  assert.equal(C.fcs16(C.join(input,octets('6E 90')))^0xffff,0xf0b8);
});
test('固定帧向量，ACCM 为零，FCS 按低字节在前传输',()=>{
  // Fixed vectors use the MSB-first 0x1021 polynomial with reversed input and result bits.
  assert.deepEqual(C.ppp(sample),vector);
  assert.deepEqual(C.readPpp(vector),{protocol:0x21,data:sample,fcs:0x9dba});
  for (const [input,expected] of [['1F','7E FF 03 00 21 1F 7D 5D CD 7E'],
    ['C9','7E FF 03 00 21 C9 C6 7D 5E 7E']]) {
    assert.deepEqual(C.ppp(octets(input)),octets(expected));
    assert.deepEqual(C.readPpp(octets(expected)).data,octets(input));
  }
});
test('全部字节、连续转义、1500 字节长载荷和非零偏移视图',()=>{
  for (const data of [Uint8Array.from({length:256},(_,i)=>i),
    Uint8Array.from({length:1500},(_,i)=>i%2 ? 0x7d : 0x7e)]) {
    const frame=C.ppp(data), padded=C.join(octets('00 01'),frame,octets('00'));
    assert.deepEqual(C.readPpp(padded.subarray(2,-1)).data,data);
  }
});
test('帧损坏、截断、转义中断及错误的地址和协议均被拒绝',()=>{
  const corrupt=vector.slice(); corrupt[10]^=1;
  assert.throws(()=>C.readPpp(corrupt),/FCS/);
  assert.throws(()=>C.readPpp(vector.slice(0,6)),/过短/);
  assert.throws(()=>C.readPpp(vector.slice(1)),/边界/);
  assert.throws(()=>C.readPpp(vector.slice(0,-1)),/边界/);
  assert.throws(()=>C.readPpp(octets('7E FF 03 00 21 7E 00 7E')),/未转义/);
  assert.throws(()=>C.readPpp(octets('7E FF 03 00 21 01 7D 7E')),/中断/);
  assert.throws(()=>C.readPpp(octets('7E FE 03 00 21 01 C6 3F 7E')),/地址/);
  assert.throws(()=>C.readPpp(octets('7E FF 03 00 57 01 96 90 7E')),/协议/);
});
test('双向编码传输保持逐字节相等，发送端改写不影响接收',()=>{
  const {clock,left,right,received,link}=pair();
  const original=packet(), first=original.slice(), frame=C.ppp(original);
  link.frameFault=(onWire,tx)=>{
    assert.deepEqual(onWire,frame);
    assert.equal(tx.bytes,original.length);
    assert.equal(tx.frameBytes,onWire.length);
    assert.equal(tx.frameEscapes,onWire.length-original.length-8);
    assert.equal(tx.frameProtocol,'0021');
    assert.equal(tx.frameFcs,C.hex(C.readPpp(onWire).fcs));
    assert.equal(tx.frameHead,C.dump(onWire.subarray(0,16)));
    assert.equal(tx.frameTail,C.dump(onWire.subarray(-8)));
  };
  assert.equal(left.send(first),true);
  first.fill(0);
  assert.equal(right.send(original),true);
  clock.run(9);
  assert.equal(received.length,0);
  clock.run(10);
  assert.deepEqual(received,[{port:right,bytes:original},{port:left,bytes:original}]);
  assert.deepEqual(clock.log.map(e=>[e.kind,e.medium,e.from]),[['TX','p2p','A'],['TX','p2p','B']]);
});
test('传输副本注入单比特错误，接收时丢帧，下一帧正常',()=>{
  const {clock,left,received,link}=pair();
  const bytes=packet();
  link.frameFault=frame=>{ frame[5]^=1; };
  left.send(bytes);
  assert.deepEqual(bytes,packet());
  clock.run(10);
  assert.equal(received.length,0);
  assert.deepEqual(clock.log.map(e=>[e.t,e.kind,e.seq]),[[0,'TX',7],[10,'WIRE_DROP',7]]);
  const [sent,dropped]=clock.log;
  assert.equal(dropped.message,'PPP FCS 错误');
  assert.equal(dropped.tx,sent.n);
  assert.equal(dropped.frameHead,sent.frameHead);
  assert.match(sent.frameHead,/^7E FF 03 00 21 45 /);
  assert.equal(dropped.receivedHead,sent.frameHead.replace('21 45 ','21 44 '));
  link.frameFault=null;
  left.send(bytes);
  clock.run(20);
  assert.deepEqual(received.map(r=>r.bytes),[bytes]);
});
test('断开时拒绝发送，重接后旧帧仍失效',()=>{
  const {clock,left,received,link}=pair();
  left.send(packet());
  link.set(false);
  assert.equal(left.send(packet()),false);
  link.set(true);
  clock.run(10);
  assert.equal(received.length,0);
  assert.deepEqual(clock.log.filter(e=>e.kind==='WIRE_DROP').map(e=>e.message),
    ['链路关闭','传输期间链路中断']);
});
test('局域网保留 Ethernet II 及原始长度，不重复封装',()=>{
  const {clock,left,received,link}=pair('lan');
  const frame=C.ethernet('02:00:00:00:00:01',C.BROADCAST,0x800,packet());
  link.frameFault=()=>assert.fail('局域网不应进入 PPP 故障钩子');
  left.send(frame); clock.run(10);
  const tx=clock.log[0];
  assert.deepEqual([tx.medium,tx.bytes,tx.ethertype,tx.frameBytes],['lan',64,'0800',undefined]);
  assert.deepEqual(received[0].bytes,frame);
});
test('默认场景中所有骨干网通告及数据均走 PPP，片长沿用 IP 单位',()=>{
  const lab=new C.Lab().advance(C.endTime);
  const core=lab.log.filter(e=>e.kind==='TX' && e.medium==='p2p');
  assert.ok(core.some(e=>e.proto==='RIP'));
  assert.ok(core.every(e=>e.frameProtocol==='0021' && e.frameBytes===e.bytes+8+e.frameEscapes));
  assert.deepEqual(core.filter(e=>e.seq===13 && e.link==='R2-R3')
    .map(e=>[e.bytes,e.frameEscapes,e.frameBytes,e.frameFcs]),
    [[620,5,633,'902C'],[620,4,632,'8E0F'],[300,2,310,'2624']]);
  assert.equal(lab.stats().received,28);
});
test('仅破坏第一个业务包，统计和原报详情保留链路校验错误',()=>{
  const lab=new C.Lab({auto:false});
  lab.primary.frameFault=(frame,tx)=>{ if (tx.seq===1) frame[5]^=1; };
  lab.advance(C.endTime);
  assert.deepEqual(lab.stats().lossIds,[1]);
  assert.equal(lab.packets()[0].wireFault,'PPP FCS 错误');
  assert.equal(lab.nodes.B.received.has(1),false);
  assert.equal(lab.stats().received,29);
});
console.log('共 '+count+' 项 PPP 测试全部通过。');
