'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const fs=require('node:fs');
const vm=require('node:vm');
const F=require('../companion/frames.js');
const hex=bytes=>Buffer.from(bytes).toString('hex');
const list=items=>items.map(f=>f.bytes);

// Independent modulo-65535 reference, including odd-length ICMP payloads.
function residue(bytes) {
  return bytes.reduce((sum,v,i)=>(sum+v*(i%2?1:256))%65535,0);
}
function repairHeader(bytes) {
  bytes[10]=bytes[11]=0;
  const sum=65535-residue(bytes.subarray(0,20));
  bytes[10]=sum>>>8; bytes[11]=sum&255;
  assert.equal(residue(bytes.subarray(0,20)),0);
}
test('浏览器独立脚本与 Node 模块产生相同的合成数据',()=>{
  const sandbox={window:{}};
  vm.runInNewContext(fs.readFileSync(require.resolve('../companion/frames.js'),'utf8'),sandbox);
  const api=sandbox.window.CampusFrames;
  const {original,fragments}=api.create();
  assert.match(api.notice,/合成/);
  assert.equal(hex(original),hex(F.create().original));
  assert.ok(api.verify(fragments,original));
  assert.equal(hex(api.pcap(list(fragments))),hex(F.pcap(list(F.create().fragments))));
});
test('默认 ICMP Echo Request 的首部、标志、偏移及校验字段符合固定向量',()=>{
  const {original,fragments,blocked}=F.create();
  assert.equal(blocked,false);
  assert.equal(hex(original.subarray(0,28)),'450005dc000d00007e0197afc0a80a0ac0a8140a08001bb100010001');
  assert.equal(residue(original.subarray(0,20)),0);
  assert.equal(residue(original.subarray(20)),0);
  assert.match(Buffer.from(original.subarray(28,56)).toString('ascii'),/SYNTHETIC/);
  assert.deepEqual(fragments.map(f=>[f.total,f.offset,f.mf,f.checksum]),[
    [620,0,true,0x7b1f],[620,75,true,0x7ad4],[300,150,false,0x9bc9]
  ]);
  assert.deepEqual(fragments.map(f=>hex(f.bytes.subarray(0,20))),[
    '4500026c000d20007e017b1fc0a80a0ac0a8140a',
    '4500026c000d204b7e017ad4c0a80a0ac0a8140a',
    '4500012c000d00967e019bc9c0a80a0ac0a8140a'
  ]);
  assert.deepEqual(Buffer.concat(fragments.map(f=>f.bytes.subarray(20))),Buffer.from(original.subarray(20)));
  assert.ok(F.verify(fragments,original));
  assert.ok(F.verify(list(fragments).reverse(),original));
});
test('DF 超限禁止分片，等于 MTU 时保留 DF 并返回独立副本',()=>{
  const denied=F.create({df:true});
  assert.ok(denied.blocked);
  assert.equal(denied.original[6],0x40);
  assert.deepEqual(denied.fragments,[]);
  assert.equal(F.verify([],denied.original),false);
  const allowed=F.create({df:true,total:620,mtu:620});
  assert.equal(allowed.blocked,false);
  assert.equal(allowed.fragments.length,1);
  assert.ok(F.verify(allowed.fragments,allowed.original));
  assert.deepEqual(allowed.fragments[0].bytes,allowed.original);
  allowed.fragments[0].bytes[6]=0;
  assert.equal(allowed.original[6],0x40);
});
test('动态地址、最大 ID、最小 TTL、奇数总长及最短 ICMP 包',()=>{
  const m=F.create({src:'10.7.8.9',dst:'172.16.1.2',total:621,mtu:620,id:65535,ttl:1});
  assert.deepEqual(m.fragments.map(f=>f.total),[620,21]);
  for (const f of m.fragments) {
    assert.equal(hex(f.bytes.subarray(4,6)),'ffff');
    assert.equal(f.bytes[8],1);
    assert.equal(hex(f.bytes.subarray(12,20)),'0a070809ac100102');
  }
  assert.equal(residue(m.original.subarray(20)),0);
  assert.ok(F.verify(m.fragments,m.original));
  const small=F.create({total:28,mtu:68,id:0,ttl:255});
  assert.equal(hex(small.original.subarray(20)),'0800f7fd00010001');
  assert.ok(F.verify(small.fragments,small.original));
});
test('非 8 字节对齐的 MTU、极端长度及随机式确定性边界组合',()=>{
  const cases=[[619,619],[620,619],[1211,619],[65535,68],[65535,65535],[68,68],[69,68]];
  for (let i=0;i<80;i++) cases.push([28+(i*97)%5000,68+(i*123)%1488]);
  for (const [total,mtu] of cases) {
    const {original,fragments}=F.create({total,mtu});
    let cursor=0;
    for (const f of fragments) {
      assert.equal(f.offset*8,cursor);
      assert.ok(f.total<=mtu);
      assert.equal(f.total,f.bytes.length);
      if (f.mf) assert.equal(f.total-20,Math.floor((mtu-20)/8)*8);
      assert.equal(residue(f.bytes.subarray(0,20)),0);
      cursor+=f.total-20;
    }
    assert.equal(cursor,total-20);
    assert.ok(F.verify([...fragments].reverse(),original));
  }
});
test('缺片、重复片、伪造元数据及载荷差错不通过重组验证',()=>{
  const {fragments,original}=F.create();
  const [a,b,c]=fragments;
  for (const bad of [[a,c],[a,b],[a,a,b,c],[a,{...b,offset:76},c],[a,{...b,mf:false},c],
    [a,{...b,checksum:0},c],[a,{...b,total:619},c],[a,null,c]]) assert.equal(F.verify(bad,original),false);
  assert.equal(F.verify(fragments,F.create({id:42}).original),false);
  const packets=list(fragments);
  packets[1][25]^=1;
  assert.equal(F.verify(packets,original),false);
  assert.equal(residue(original.subarray(20)),0);
});
test('即使重算了片首部校验和，错误偏移、标志及地址仍拒绝',()=>{
  for (const [index,mask] of [[7,1],[6,0x20],[6,0x80],[12,1],[4,1],[8,1],[9,1]]) {
    const {fragments,original}=F.create();
    const packets=list(fragments);
    packets[1][index]^=mask;
    repairHeader(packets[1]);
    assert.equal(F.verify(packets,original),false);
  }
});
test('PCAP 2.4 小端、链路类型 101、时间戳、记录长度及原始 IP 字节',()=>{
  const {fragments}=F.create();
  const file=F.pcap(list(fragments));
  assert.ok(file instanceof Uint8Array);
  assert.equal(file.length,1612);
  assert.equal(hex(file.subarray(0,24)),'d4c3b2a1020004000000000000000000ffff000065000000');
  const data=Buffer.from(file);
  let pos=24;
  for (const [i,f] of fragments.entries()) {
    assert.equal(data.readUInt32LE(pos),0);
    assert.equal(data.readUInt32LE(pos+4),1000*i);
    assert.equal(data.readUInt32LE(pos+8),f.total);
    assert.equal(data.readUInt32LE(pos+12),f.total);
    assert.deepEqual(file.slice(pos+16,pos+16+f.total),f.bytes);
    pos+=16+f.total;
  }
  assert.equal(pos,file.length);
  assert.equal(F.pcap([]).length,24);
  const many=F.create({mtu:68,total:65535});
  const last=Buffer.from(F.pcap(list(many.fragments)));
  assert.equal(last.readUInt32LE(24+1000*(16+68)),1);
  assert.equal(last.readUInt32LE(24+1000*(16+68)+4),0);
});
test('拒绝越界参数、非法地址、损坏首部和截断包',()=>{
  for (const opt of [{total:27},{total:65536},{mtu:67},{mtu:65536},{ttl:0},{ttl:256},
    {id:-1},{id:65536},{total:32.5},{mtu:NaN},{id:'13'},{df:'false'},{src:'10.0.1'},
    {dst:'01.2.3.4'},{src:'-1.2.3.4'},{dst:'1.2.3.256'},{src:'1.2.3.4.'}]) assert.throws(()=>F.create(opt));
  const {fragments,original}=F.create();
  assert.throws(()=>F.pcap([original.subarray(0,-1)]));
  assert.throws(()=>F.pcap([new Uint8Array(1)]));
  assert.throws(()=>F.pcap(fragments));
  original[10]^=1;
  assert.throws(()=>F.pcap([original]));
  assert.equal(F.verify(fragments,original),false);
});
