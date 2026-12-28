'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const C=require('../server.cjs').loadCore();
require('../canvas.js');require('../lessons.js');
require('../classroom.js');
const L=C.lessons;

test('冷启动只安装直连项，两端分别沿链路学习目的网段',()=>{
  for(const reverse of [false,true]){
    const d=L.learn(reverse);
    assert.ok(Object.values(d.initial).flat().every(x=>x.source==='直连'));
    const ids=reverse?['R1','R2','R3','R4']:['R4','R3','R2','R1'];
    const snapshot=t=>ids.map(id=>d.at(t).table[id]?.metric??null);
    assert.deepEqual(snapshot(-1),[1,null,null,null]);
    assert.deepEqual(snapshot(51),[1,null,null,null]);
    assert.deepEqual(snapshot(52),[1,2,null,null]);
    assert.deepEqual(snapshot(104),[1,2,3,null]);
    assert.deepEqual(snapshot(156),[1,2,3,4]);
    assert.deepEqual(snapshot(2053),snapshot(156));
    assert.deepEqual(d.changes.map(x=>x.reason),['启动','触发','触发']);
    assert.equal(d.at(156).table[ids[3]].peer,ids[2]);
  }
});
test('毒性逆转回告 16，周期通告不重复安装，报文字段可复算',()=>{
  const d=L.learn();
  const reverse=d.reports.filter(x=>x.decision.reverse);
  assert.ok(reverse.length>=3&&reverse.every(x=>x.decision.reported===16));
  for(const r of d.reports){
    const entries=C.readRip(Uint8Array.from(r.packet.hex.split(' '),v=>parseInt(v,16)));
    assert.equal(entries.find(v=>v.net+'/'+v.bits===d.prefix).metric,r.decision.reported);
    if(r.start===2000)assert.equal(r.decision.changed,false);
  }
});
test('同一组路由器收敛后实际转发，下一跳来自刚得到的表项',()=>{
  for(const rev of [false,true]){
    const d=L.learn(rev);
    const hops=d.probe.filter(e=>e.kind==='TX'&&e.medium==='p2p');
    assert.equal(hops.length,3);
    for(const h of hops)assert.equal(h.to,d.at(h.t).table[h.from].peer);
    const rx=d.probe.at(-1);
    assert.deepEqual([rx.node,rx.kind,rx.payload,rx.header.ttl],[rev?'PC-A':'PC-B','DELIVER',472,60]);
  }
});
test('ARP 请求在本地广播域泛洪，回复仅发向请求方',()=>{
  const ev=L.run({cold:true,count:1,auto:false},true).events.filter(e=>e.kind==='TX'&&e.proto==='ARP'&&e.from==='S1');
  assert.deepEqual(ev.map(e=>[e.to,e.arp.op]),[['R1',1],['PC-C',1],['PC-A',2]]);
});
test('逐跳转发 TTL 设为 1、2 时分别在 R1、R4 过期',()=>{
  for(const ttl of [1,2]){
    const ev=L.run({ttl,count:1,auto:false}).events;
    assert.equal(ev.find(e=>e.kind==='DROP').node,ttl===1?'R1':'R4');
    assert.ok(ev.some(e=>e.kind==='ICMP_RX'&&e.type===11&&e.code===0));
  }
});
test('重组时首片启动超时，末片不填补中间空洞',()=>{
  const row=lose=>L.run({lose}).events.filter(e=>e.seq===13);
  const lost=row(true);
  assert.deepEqual(lost.filter(e=>e.kind==='BUFFER').map(e=>e.header.off),[0,150]);
  assert.equal(lost.at(-1).t-lost.find(e=>e.kind==='BUFFER').t,1000);
  assert.equal(lost.at(-1).kind,'DROP');
  assert.equal(row(false).at(-1).kind,'DELIVER');
});
test('FIFO 容量不含正在发送的报文，满载同刻先完成再接收',()=>{
  for(const rate of [1,2,4])for(const cap of [2,4,8])for(const gap of [3,6,12]){
    const q=L.fifo(rate,cap,gap),a=q.at(q.end);
    assert.equal(a.sent+a.lost,12);
    assert.ok(q.snapshots.every(v=>v.waiting.length<=cap));
    const accepted=q.rows.filter(v=>!v.drop);
    assert.equal(a.mean,accepted.reduce((s,v)=>s+v.start-v.t,0)/a.sent);
    if(q.service<=gap)assert.deepEqual([a.lost,a.mean],[0,0]);
  }
  const small=L.fifo(1,2,3),large=L.fifo(1,8,3);
  assert.deepEqual([small.at(small.end).lost,large.at(large.end).lost],[7,1]);
});
test('逐项检查详细与简略动画的起始、过渡和结束状态',()=>{
  assert.equal(L.experiments.length,9);
  for(const build of L.experiments){
    const base={size:1500,bits:24,ttl:64,reverse:false,lose:false,rate:1,capacity:4,gap:3};
    const other={size:500,bits:16,ttl:2,reverse:true,lose:true,rate:4,capacity:2,gap:6};
    for(const o of [base,other]){
      const lab=build(o);
      lab.stages.forEach(({a,b},i)=>{
        for(const q of [0,.5,1])for(const detail of [false,true]){
          const view=lab.draw(i,a+Math.floor((b-a)*q),q,detail);
          assert.doesNotMatch(view,/undefined|NaN|\[object Object\]/);
        }
      });
    }
  }
});
