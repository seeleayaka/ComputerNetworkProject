'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const C=require('../server.cjs').loadCore();
require('../canvas.js');
require('../tour.js');
const {prepare,route,timeline,graph}=C.dualLesson;
const data=prepare(), r=data.r, at=t=>C.stateAt(r,t);
test('双故障：检查初始路径、两次改道、北线恢复与直连回切',()=>{
  for(const [t,peer,m] of [[0,'R7',2],[3000,null,16],[4053,'R2',4],[7000,'R2',4],
    [7052,null,16],[8053,'R4',5],[11105,'R2',4],[14053,'R7',2]]){
    const a=route(at(t),'R1');
    assert.deepEqual([a.active?a.peer:null,a.metric],[peer,m]);
  }
  assert.deepEqual(r.metrics.packets[16].path,['PC-A','S1','R1','R4','R5','R6','R7','S2','PC-B']);
  const control=C.project('dual');
  control.settings.rip=false;
  assert.equal(C.simulate(control).metrics.received,0);
});
test('双故障：三片按偏移重组，链路中断后移除在途标记',()=>{
  assert.deepEqual(at(4525).flying.filter(e=>e.seq===9).map(e=>e.header.off),[0,75,150]);
  assert.equal(at(4747).metrics.received,6);
  assert.equal(at(4750).metrics.received,7);
  assert.equal(at(6999).flying.filter(e=>e.seq===14).length,2);
  assert.equal(at(7000).flying.filter(e=>e.seq===14).length,0);
  assert.equal(r.events.filter(e=>e.seq===14&&e.kind==='WIRE_DROP').length,3);
  const {sent,received,lost,fragments,packets}=r.metrics;
  assert.deepEqual([sent,received,lost,fragments],[32,27,5,36]);
  assert.deepEqual(packets.filter(p=>p.reason).map(p=>p.seq),[7,8,14,15,16]);
});
test('五项动画的 32 种组合保持同一仿真时刻和结果',()=>{
  const before=JSON.stringify(r);
  const keys=['ip','rip','split','fault','repair'];
  const states=[0,376,3000,4053,4525,7001,7052,8053,11105,14053,19000].map(at);
  for(let i=0;i<32;i++){
    const flags=Object.fromEntries(keys.map((k,j)=>[k,!!(i&(1<<j))]));
    const scale=timeline(flags);
    assert.equal(scale.toTime(scale.duration),r.end);
    let prev=-1;
    for(const s of states){
      const pos=scale.toPlay(s.t);
      assert.ok(pos>prev);prev=pos;
      assert.equal(Math.round(scale.toTime(pos)),s.t);
      assert.doesNotMatch(graph(data,s,flags),/NaN|undefined/);
    }
  }
  assert.equal(JSON.stringify(r),before);
});
