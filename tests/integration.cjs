'use strict';
const assert=require('node:assert/strict');
const C=require('./load.cjs');
for (const moduleName of ['view','frames','control','header','analysis','replay']) require('../src/'+moduleName+'.js');
let count=0;
function test(name,body) {
  body();
  console.log('通过 '+String(++count).padStart(2,'0')+'　'+name);
}
const run=(options={},t=C.endTime)=>new C.Lab(options).advance(t);
const model=run();
const row=(lab,n=13)=>lab.packets().find(r=>r.seq===n);

test('同一原报从以太网切换到 PPP，再封装为以太网帧',()=>{
  const r=row(model);
  const core=r.hops.filter(x=>x.from==='R2');
  assert.equal(r.hops.length,15);
  assert.deepEqual(core.map(e=>[e.bytes,e.frameBytes,e.frameEscapes,e.frameFcs]),
    [[620,633,5,'902C'],[620,632,4,'8E0F'],[300,310,2,'2624']]);
  assert.match(C.Frames.view(r),/620 \+ 8 \+ 5 = 633 B/);
  assert.match(C.Frames.frameView(r.hops[0]),/1518 B/);
  assert.deepEqual(r.hops.filter(e=>e.from==='S2').map(e=>e.bytes),[638,638,318]);
  assert.equal(core.reduce((n,e)=>n+e.frameBytes,0),1575);
});
test('同一条 RIP 消息能从路由时间线追溯到发送、接收和本机选路',()=>{
  const chosen=model.log.find(e=>e.kind==='RIP_RX' && e.node==='R1' && e.t===6010);
  const trace=C.Control.history(model,'R1',C.DEST);
  assert.deepEqual(trace.map(r=>[r.t,r.route.metric]),[[0,2],[5000,16],[6010,4],[11010,2]]);
  assert.equal(model.log[chosen.tx].hex,chosen.hex);
  const html=C.Control.message(model,chosen);
  assert.match(html,/min\(16, 3 \+ 1\) = 4/);
  assert.match(html,/毒性逆转/);
  assert.match(html,/不可达 · 16/);
  assert.match(html,/R2 · 4/);
  for (const node of ['R1','R2','R3','R4']) {
    for (const prefix of [C.DEST,'192.168.10.0/24']) {
      assert.doesNotMatch(C.Control.view(model,null,node,prefix),/undefined|NaN/);
    }
  }
});
test('误码只作用于一份线路副本，保持路由、出口数据及其他原报不变',()=>{
  const m=run({bitError:true});
  const bad=m.log.filter(e=>e.kind==='WIRE_DROP');
  assert.equal(bad.length,1);
  const b=bad[0];
  assert.equal(b.message,'PPP FCS 错误');
  assert.equal(model.log[b.tx].frameHead,b.frameHead);
  assert.equal(b.receivedHead,b.frameHead.replace('21 45','21 44'));
  assert.match(C.Frames.view(row(m)),/45 变为 44/);
  assert.deepEqual(m.stats().routes,model.stats().routes);
  assert.deepEqual([m.stats().firstSeq,m.stats().recoveryMs,m.stats().fragments],[14,1820,30]);
  assert.equal(m.nodes.B.received.has(13),false);
  assert.deepEqual(m.nodes.B.received.get(14),model.nodes.B.received.get(14));
});
test('两个分片均被丢弃时没有重组计时器，最后一次链路丢弃即为判失时间',()=>{
  const lab=run({mtu:765,loss:true,bitError:true},6289);
  assert.equal(row(lab).parts,2);
  assert.equal(lab.stats().pending,1);
  lab.advance(6290);
  assert.equal(lab.stats().pending,0);
  assert.equal(lab.nodes.B.reassembly.groups.size,0);
  const p=C.Analysis.summarize(lab).packets.at(-1);
  assert.equal(p.lostAt,6290);
  assert.match(p.reason,/实验注入丢片.*PPP FCS.*全部分片/);
  assert.match(C.UI.packetView(row(lab),true),/未交付此原报/);
  assert.equal(lab.advance(C.endTime).stats().lost,12);
});
test('先发后断与先断后发按同一事件顺序统计故障期间的最长连续漏收',()=>{
  const manual=run({auto:false},250);
  manual.setPrimary(false);
  manual.advance(3000);
  const timed=run({down:250},3000);
  assert.deepEqual(manual.stats().lossIds,timed.stats().lossIds);
  assert.equal(manual.stats().slotMs,1500);
  assert.equal(timed.stats().slotMs,2000);
  assert.equal(C.Analysis.summarize(manual).phases[1].lost,3);
  assert.equal(C.Analysis.summarize(timed).phases[1].lost,4);
});
test('连续快速断开后，后一轮恢复不会改写前一轮回切耗时',()=>{
  const m=run({auto:false},1000);
  m.setPrimary(false); m.advance(2600); m.setPrimary(true);
  m.advance(2602); m.setPrimary(false); m.advance(4400); m.setPrimary(true);
  m.advance(C.endTime);
  assert.equal(m.stats().revertMs,null);
  assert.equal(C.Analysis.summarize(m).phases.length,5);
  assert.equal(m.nodes.R1.lookup(C.TARGET).peer,'R4');
  assert.deepEqual(C.Session.restore(m.result()).result(),m.result());
});
test('截取的 JSON 快照不随之后的操作增长，复算后结果一致',()=>{
  const m=run({},6280);
  const snapshot=m.result();
  const n=snapshot.events.length;
  m.setPrimary(true);
  m.advance(C.endTime);
  assert.equal(snapshot.events.length,n);
  assert.equal(snapshot.commands.length,0);
  const restored=C.Session.restore(snapshot);
  assert.deepEqual(restored.advance(C.endTime).result(),model.result());
});
test('八组实验的链路、首部、路由决策和统计可视图均不写回内核',()=>{
  for (const {model:m} of C.compareScenarios()) {
    const before=JSON.stringify(m.result());
    const html=[C.Control.view(m,null),C.Analysis.view(m),C.Analysis.csv(m)];
    for (const r of m.packets()) {
      html.push(C.UI.packetView(r,false),C.Header.view(r.events[0].header),C.Frames.view(r));
    }
    assert.doesNotMatch(html.join('\n'),/undefined|NaN|Infinity/);
    assert.equal(JSON.stringify(m.result()),before);
  }
});
console.log('共 '+count+' 项模块集成测试全部通过。');
