'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {decide,bits}=require('../companion/subnet.js');

test('PC-A 到 PC-B 跨网段，ARP 请求默认网关的 MAC，IP 目的地址不变',()=>{
  assert.deepEqual(decide(),{
    src:'192.168.10.10',dst:'192.168.20.10',prefix:24,mask:'255.255.255.0',
    srcNet:'192.168.10.0',dstNet:'192.168.20.0',local:false,arpTarget:'192.168.10.1',warning:''
  });
});

test('同网段静态主机、DHCP 主机与网关都直接解析目标地址',()=>{
  for (const dst of ['192.168.10.11','192.168.10.100','192.168.10.1']) {
    const result=decide({dst});
    assert.equal(result.local,true);
    assert.equal(result.arpTarget,dst);
    assert.equal(result.warning,'');
  }
});

test('误配 /16 导致发送方把远端主机当成本地邻居',()=>{
  const d=decide({prefix:16});
  assert.equal(d.mask,'255.255.0.0');
  assert.equal(d.srcNet,'192.168.0.0');
  assert.equal(d.dstNet,d.srcNet);
  assert.equal(d.local,true);
  assert.equal(d.arpTarget,'192.168.20.10');
  assert.equal(d.warning,'');
});

test('跨网段且下一跳不在本地才阻止转发，同网段通信不依赖网关',()=>{
  const gw='192.168.20.1';
  const remote=decide({gw});
  assert.equal(remote.local,false);
  assert.equal(remote.arpTarget,null);
  assert.match(remote.warning,/网关.*不在.*网段/);
  const local=decide({gw,dst:'192.168.10.11'});
  assert.equal(local.arpTarget,'192.168.10.11');
  assert.equal(local.warning,'');
});

test('按实际前缀判断主机位，/23 的 .255 和 .0 可以是普通主机',()=>{
  const d=decide({prefix:23,src:'192.168.10.255',dst:'192.168.11.0'});
  assert.deepEqual([d.mask,d.srcNet,d.local,d.arpTarget],
    ['255.255.254.0','192.168.10.0',true,'192.168.11.0']);
  assert.throws(()=>decide({prefix:23,dst:'192.168.11.255'}),/广播/);
  assert.throws(()=>decide({prefix:30,dst:'192.168.10.8'}),/网络地址/);
  assert.throws(()=>decide({prefix:30,dst:'192.168.10.11'}),/广播/);
});

test('从 /8 到 /30 的每个掩码和两个网络地址都与逐位运算一致',()=>{
  const and=(ip,mask)=>ip.split('.').map((byte,i)=>Number(byte)&Number(mask.split('.')[i])).join('.');
  for (let prefix=8;prefix<=30;prefix++) {
    const d=decide({prefix,gw:'192.168.10.9'});
    assert.equal(bits(d.mask).replaceAll('.',''),'1'.repeat(prefix)+'0'.repeat(32-prefix));
    assert.equal(d.srcNet,and(d.src,d.mask));
    assert.equal(d.dstNet,and(d.dst,d.mask));
    assert.equal(d.arpTarget,d.srcNet===d.dstNet?d.dst:'192.168.10.9');
  }
});

test('二进制保留各字节的前导零，接受掩码及网络地址',()=>{
  assert.equal(bits('192.168.10.10'),'11000000.10101000.00001010.00001010');
  assert.equal(bits('255.255.255.0'),'11111111.11111111.11111111.00000000');
  assert.equal(bits('0.0.0.0'),'00000000.00000000.00000000.00000000');
});

test('拒绝格式错误、不可用主机地址、本机自指和不支持的前缀',()=>{
  for (const ip of [null,10,'10.0.1','01.2.3.4','1..2.3','1.2.3.256','1.2.3.-1','1.2.3.4 ','1.2.0x2.4']) {
    assert.throws(()=>bits(ip),/十进制/);
    for (const role of ['src','dst','gw']) assert.throws(()=>decide({[role]:ip}),/十进制/);
  }
  for (const ip of ['0.0.0.0','127.0.0.1','224.0.0.9','240.0.0.1','255.255.255.255',
    '192.168.10.0','192.168.10.255']) {
    for (const role of ['src','dst','gw']) assert.throws(()=>decide({[role]:ip}),RangeError);
  }
  assert.throws(()=>decide({dst:'192.168.10.10'}),/本机/);
  assert.throws(()=>decide({gw:'192.168.10.10'}),/网关/);
  for (const prefix of [7,31,32,8.5,'24',null,NaN,Infinity]) assert.throws(()=>decide({prefix}),/前缀/);
  assert.throws(()=>decide(null),/参数/);
});

test('浏览器直载与 Node 接口一致，无需 DOM 或网络',()=>{
  const sandbox={window:{}};
  vm.runInNewContext(fs.readFileSync(require.resolve('../companion/subnet.js'),'utf8'),sandbox);
  const api=sandbox.window.PTSubnet;
  assert.deepEqual({...api.decide()},decide());
  assert.equal(api.bits('10.0.23.1'),bits('10.0.23.1'));
});
