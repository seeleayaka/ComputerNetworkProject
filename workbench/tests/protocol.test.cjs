'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const C=require('../server.cjs').loadCore();
require('../charts.js');
const octets=s=>Uint8Array.from(Buffer.from(s.replaceAll(' ',''),'hex'));
const data=Uint8Array.from({length:1480},(_,i)=>i%256);
const original=C.pack({src:'192.168.10.10',dst:'192.168.20.10',id:13,ttl:63,data});
const split=mtu=>C.forward(C.parse(original),mtu).packets.map(C.parse);

test('参考资料第 3 页算例与 RFC 1071 的奇数末字节规则',()=>{
  const steps=[];
  assert.equal(C.checksum(octets('00 01 F2 03 F4 F5 F6 F7'),steps),0x220d);
  assert.equal(steps.at(-1).sum,0xddf2);
  assert.equal(C.checksum(octets('FF FF 00 01 FF')),0x00fe);
  assert.equal(C.checksum(octets('01')),0xfeff);
});
test('IPv4 修改 TTL 后原校验失效，未修改数据报保持可解析',()=>{
  const bytes=original.slice();
  bytes[8]--;
  assert.throws(()=>C.parse(bytes),/校验/);
  const p=C.parse(C.pack({...C.parse(original),ttl:62}));
  assert.equal(p.ttl,62);assert.deepEqual(p.data,data);
  assert.equal(C.checksum(p.header),0);
});
test('从最小 MTU 到整包，逐字节扫描全部 MTU，验证边界、标识与对齐',()=>{
  for (let mtu=68;mtu<=1500;mtu++) {
    const fs=split(mtu);
    let start=0;
    for (const [i,f] of fs.entries()) {
      assert.equal(f.len,f.data.length+20);
      assert.ok(f.len<=mtu);
      assert.equal(f.ttl,62);
      assert.equal(f.id,13);
      assert.equal(f.off*8,start);
      assert.equal(f.mf,i<fs.length-1);
      if (f.mf) assert.equal(f.data.length%8,0);
      assert.deepEqual(f.data,data.subarray(start,start+f.data.length));
      start+=f.data.length;
    }
    assert.equal(start,data.length);
  }
});
test('六种到达次序都只交付一次，忽略内容一致的重复片',()=>{
  const fragments=split(620);
  for (const order of ['012','021','102','120','201','210']) {
    const r=new C.Reassembly(),[a,b,c]=[...order].map(i=>fragments[i]);
    assert.equal(r.add(a).status,'waiting');
    assert.equal(r.add(a).status,'duplicate');
    assert.equal(r.add(b).status,'waiting');
    const result=r.add(c);
    assert.equal(result.status,'complete');assert.equal(r.groups.size,0);
    assert.deepEqual(C.parse(result.bytes).data,data);
  }
});
test('重叠片拒绝整组，不同四元组独立计时，旧的超时回调不清理新组',()=>{
  const r=new C.Reassembly(),[a,b]=split(620);
  const old=r.add(a);
  const other=r.add({...a,src:'192.168.10.11'});
  assert.equal(r.add({...b,off:74}).status,'reject');
  const next=r.add(a);
  assert.equal(r.expire(old.key,old.token),false);
  assert.equal(r.groups.size,2);
  assert.equal(r.expire(other.key,other.token),true);
  assert.equal(r.expire(next.key,next.token),true);
  assert.equal(r.groups.size,0);
});
test('PPP 帧转义、FCS 字节序和误码拒收',()=>{
  const bytes=octets('7E 7D 00 1F 11 13');
  const frame=octets('7E FF 03 00 21 7D 5E 7D 5D 00 1F 11 13 BA 9D 7E');
  assert.equal(C.fcs16(new TextEncoder().encode('123456789')),0x906e);
  assert.deepEqual(C.ppp(bytes),frame);
  assert.deepEqual(C.readPpp(frame).data,bytes);
  frame[10]^=1;
  assert.throws(()=>C.readPpp(frame),/FCS/);
});
test('RIPv2 固定 24 字节响应向量，解码保留 /24 和度量 3',()=>{
  const bytes=octets('02 02 00 00 00 02 00 00 C0 A8 14 00 FF FF FF 00 00 00 00 00 00 00 00 03');
  const entries=[{net:'192.168.20.0',bits:24,metric:3}];
  assert.deepEqual(C.rip(entries),bytes);
  assert.deepEqual(C.readRip(bytes),entries);
  bytes[23]=17;
  assert.throws(()=>C.readRip(bytes),/表项/);
});
test('SVG 和交互图共享事件，局部导出不预写未来交付或路由切换',()=>{
  const run=C.simulate(C.project());
  const early=C.plotFigure(run,5000),end=C.plotFigure(run);
  assert.match(early,/发送 10　交付 9　丢失 0　待决 1/);
  assert.match(C.plotFigure(run,5100),/发送 10　交付 10　丢失 0　待决 0/);
  assert.doesNotMatch(early,/R2 · 4|#13　发送/);
  assert.match(end,/发送 30　交付 28　丢失 2/);
  assert.match(end,/#13　发送 6.250 s　交付 6.750 s/);
  assert.match(end,/#11　发送 5.250 s　丢失 5.376 s/);
  assert.doesNotMatch(end,/<script|NaN|undefined/);
  assert.equal(C.plotFigure(run,run.end+1),end);
});
