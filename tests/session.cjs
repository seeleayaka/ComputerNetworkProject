'use strict';
const assert=require('node:assert/strict');
const C=require('./load.cjs');
require('../src/session.js');
const {restore,restoreText,maxBytes}=C.Session;
let count=0;
function test(name,body) {
  body();
  console.log('通过 '+String(++count).padStart(2,'0')+'　'+name);
}
const exportLog=lab=>JSON.parse(JSON.stringify(lab.result()));
const queue=lab=>lab.clock.queue.map(({t,order,kind})=>[t,order,kind]);
function roundTrip(lab,finish=false) {
  const original=lab.result(), copy=restoreText(JSON.stringify(original));
  assert.notEqual(lab,copy);
  assert.deepEqual(copy.result(),original);
  assert.deepEqual(queue(copy),queue(lab));
  assert.equal(copy.done,lab.done);
  assert.equal(copy.auto,lab.auto);
  if (finish) assert.deepEqual(copy.advance(C.endTime).result(),lab.advance(C.endTime).result());
}

test('预热、冷启动、无故障、缺片、误码与常规日志复算结果一致',()=>{
  roundTrip(new C.Lab());
  for (const opt of [{cold:true},{auto:false},{loss:true},{bitError:true},{skipRip:true},{}]) {
    roundTrip(new C.Lab(opt).advance(C.endTime));
  }
});
test('暂停于报文在途和分片重组途中，继续执行仍得到原实验结果',()=>{
  for (const t of [255,5000,6285,11005]) roundTrip(new C.Lab().advance(t),true);
  const small=new C.Lab({mtu:68}).advance(6319);
  small.step();
  assert.ok(small.nodes.B.reassembly.groups.size);
  roundTrip(small,true);
});
test('手动接管取消定时断链，多轮切换及重复设置均可复算',()=>{
  const lab=new C.Lab().advance(250);
  for (const [t,up] of [[275,false],[555,true],[1111,true],[2367,false],[6655,true],[7550,false]]) {
    lab.advance(t).setPrimary(up);
  }
  roundTrip(lab.advance(9654),true);
});
test('同一毫秒在多个队列任务之间切换主链路，逐次恢复操作顺序',()=>{
  const lab=new C.Lab().advance(1999);
  lab.step(); lab.setPrimary(false);
  lab.step(); lab.setPrimary(true); lab.setPrimary(false);
  lab.step(); lab.setPrimary(true);
  assert.ok(lab.commands.every(cmd=>cmd.t===2000));
  assert.notEqual(lab.commands[0].order,lab.commands[1].order);
  assert.equal(lab.commands[1].order,lab.commands[2].order);
  roundTrip(lab,true);
});
test('定时器无新日志时根据队列编号恢复，末毫秒单步暂停仍可继续',()=>{
  const lab=new C.Lab().advance(12009), before=lab.log.length;
  lab.step(); lab.step();
  assert.equal(lab.now,12010);
  assert.equal(lab.log.length,before);
  lab.setPrimary(false);
  lab.step();
  roundTrip(lab,true);
  const last=new C.Lab().advance(C.endTime-1);
  last.step();
  assert.equal(last.now,C.endTime);
  assert.equal(last.done,false);
  roundTrip(last,true);
});
test('兼容旧版缺少版本、游标与误码开关的完整日志和中途单步日志',()=>{
  const lab=new C.Lab().advance(1999);
  lab.step(); lab.setPrimary(false); lab.step();
  for (const t of [null,C.endTime]) {
    if (t!==null) lab.advance(t);
    const old=exportLog(lab);
    delete old.version; delete old.cursor; delete old.config.bitError;
    assert.deepEqual(restore(old).result(),lab.result());
  }
});
test('导入文件中的事件、统计和报文文本不进入复算结果，也不改写原文件',()=>{
  const lab=new C.Lab().advance(6500), raw=exportLog(lab);
  const forged='<span>外部内容</span>';
  raw.events[0].message=forged;
  raw.events.at(-1).kind=forged;
  raw.events.find(e=>e.kind==='RIP_RX').decisions=[{reason:forged}];
  raw.stats.received=999;
  raw.packets[0].path=[forged];
  const saved=JSON.stringify(raw);
  assert.deepEqual(restore(raw).result(),lab.result());
  assert.equal(JSON.stringify(raw),saved);
  assert.deepEqual(restoreText('\uFEFF'+saved).result(),lab.result());
});
test('拒绝非日志文件、超限内容、未知版本、非法参数和伪造字段',()=>{
  for (const value of [null,'',[],{},'null','0','not JSON','{}']) assert.throws(()=>restoreText(value));
  assert.throws(()=>restoreText(' '.repeat(maxBytes+1)),/32 MiB/);
  const lab=new C.Lab();
  for (const change of [
    o=>o.version=2,o=>delete o.cursor,o=>o.now=-1,o=>o.now=16001,o=>o.now=3.5,
    o=>o.config.mtu=67,o=>o.config.df=1,o=>o.config.auto='false',o=>o.config.up=o.config.down,
    o=>o.config.test=true,o=>delete o.config.ttl,o=>o.config.constructor='x',
    o=>o.commands=Array(513).fill({}),o=>o.events=[],o=>o.packets=null,o=>o.stats=null
  ]) {
    const raw=exportLog(lab);
    change(raw);
    assert.throws(()=>restore(raw));
  }
});
test('拒绝超前、倒序或缺字段的手动操作及与本地队列不符的事件位置',()=>{
  const lab=new C.Lab().advance(255);
  lab.setPrimary(false);
  lab.advance(455).setPrimary(true);
  lab.advance(510);
  for (const change of [
    o=>o.commands.reverse(),o=>o.commands[0].order++,o=>o.commands[1].before++,
    o=>o.commands[0].t=900,o=>o.commands[0].up=1,o=>delete o.commands[1].order,
    o=>o.commands[0].before=-1,o=>o.commands[0].order=null,o=>o.cursor.before--,
    o=>o.cursor.order++,o=>o.events.at(-1).t++,o=>o.events[1].n=0,o=>o.packets.pop(),
    o=>{o.events.push({n:o.events.length,t:o.now}); o.cursor.before++;}
  ]) {
    const raw=exportLog(lab);
    change(raw);
    assert.throws(()=>restore(raw));
  }
});
console.log('共 '+count+' 项日志复算测试全部通过。');
