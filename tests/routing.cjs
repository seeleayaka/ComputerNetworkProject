'use strict';
const assert=require('node:assert/strict');
const C=require('./load.cjs');
let count=0;
function test(name,body) {
  body();
  console.log('通过 '+String(++count).padStart(2,'0')+'　'+name);
}
const events=(model,kind)=>model.log.filter(e=>e.kind===kind);
const main=new C.Lab().advance(C.endTime);
const received=events(main,'RIP_RX');
const decision=(node,peer,t,prefix=C.DEST)=>received.find(e=>e.node===node && e.peer===peer &&
  e.t===t && e.decisions.some(d=>d.prefix===prefix)).decisions.find(d=>d.prefix===prefix);
const entry=(metric,net='192.168.20.0')=>({net,bits:24,metric});

// Inject real encoded responses without a sender trace or periodic traffic.
function isolated() {
  const clock=new C.Clock(), r=new C.Router(clock,'R1');
  for (const i of [2,3]) {
    const peer=new C.Device(clock,'R'+i), base='10.0.1'+i+'.';
    const port=r.addPort('p'+i,{ip:base+'1',bits:30,peer:peer.name,neighborIp:base+'2'});
    peer.receive=()=>{};
    new C.Link('R1-'+peer.name,port,peer.port('in'),'p2p');
  }
  const feed=(name,entries,options={})=>{
    const port=r.ports.get(name), src=options.src??port.neighborIp;
    const data=C.udp(src,C.GROUP,options.sport??520,520,C.rip(entries));
    const pkt=C.pack({src,dst:C.GROUP,ttl:1,id:7,data,...options});
    const before=clock.log.length;
    r.receive(port,pkt);
    return clock.log[before];
  };
  return {r,clock,feed};
}

test('四台路由器接收的每条决策都与报文字节、发送端及后续路由变化相符',()=>{
  assert.deepEqual([...new Set(received.map(e=>e.node))].sort(),['R1','R2','R3','R4']);
  assert.ok(received.some(e=>e.entries.length>1));
  for (const e of received) {
    const tx=main.log[e.tx];
    assert.equal(tx.kind,'RIP_TX');
    assert.ok(tx.n<e.n);
    assert.deepEqual([tx.id,tx.node,tx.peer,tx.hex],[e.id,e.peer,e.node,e.hex]);
    assert.deepEqual(C.readRip(Uint8Array.from(e.hex.split(' '),x=>parseInt(x,16))),e.entries);
    assert.equal(e.decisions.length,e.entries.length);
    let next=e.n+1;
    for (const [i,d] of e.decisions.entries()) {
      const a=e.entries[i];
      assert.deepEqual([d.prefix,d.reported,d.candidate,d.reverse],
        [a.net+'/'+a.bits,a.metric,Math.min(16,a.metric+1),tx.entries[i].reverse]);
      assert.ok(d.reason && d.action);
      if (!d.changed) {
        if (d.action!=='refresh') assert.deepEqual(d.prev,d.next);
        continue;
      }
      const change=main.log[next++];
      assert.deepEqual([change.kind,change.node,change.t,change.prefix,change.prev,change.next],
        ['ROUTE',e.node,e.t,d.prefix,d.prev,d.next]);
    }
  }
});

test('直连度量为 1，R1 对目的网段的本地度量依次为 2、16、4、2',()=>{
  assert.deepEqual(main.stats().routes.map(r=>r.metric),[2,16,4,2]);
  const connected=decision('R4','R1',10);
  assert.deepEqual([connected.action,connected.changed,connected.next.metric],['direct',false,1]);
  const viaBackup=decision('R1','R2',6010), viaMain=decision('R1','R4',11010);
  assert.deepEqual([viaBackup.action,viaBackup.prev.metric,viaBackup.reported,viaBackup.next.metric],
    ['recover',16,3,4]);
  assert.deepEqual([viaMain.action,viaMain.prev.metric,viaMain.reported,viaMain.next.metric],
    ['replace',4,1,2]);
  assert.equal(decision('R2','R1',10).action,'equal');
  assert.equal(decision('R1','R2',10).action,'worse');
});

test('同一邻居两次通告 16，区分失效和毒性逆转，均不撤销经另一邻居的路径',()=>{
  const failed=decision('R2','R1',5010), reversed=decision('R2','R1',6020);
  for (const d of [failed,reversed]) {
    assert.deepEqual([d.reported,d.candidate,d.changed,d.next.peer],[16,16,false,'R3']);
  }
  assert.equal(failed.reverse,false);
  assert.match(failed.reason,/失效/);
  assert.doesNotMatch(failed.reason,/毒性逆转/);
  assert.equal(reversed.reverse,true);
  assert.match(reversed.reason,/毒性逆转/);
});

test('同一响应内按顺序处理重复前缀，刷新不触发变化，每端口只通告一次变化集合',()=>{
  const {feed,clock}=isolated();
  const e=feed('p2',[entry(1),entry(4),entry(2),entry(2),entry(15,'192.168.21.0'),entry(1,'192.168.22.0')]);
  assert.deepEqual(e.decisions.map(d=>d.action),['learn','worsen','improve','refresh','unreachable','learn']);
  assert.deepEqual(e.decisions.map(d=>d.changed),[true,true,true,false,false,true]);
  for (let i=1;i<4;i++) assert.deepEqual(e.decisions[i].prev,e.decisions[i-1].next);
  assert.equal(e.decisions[4].next,null);
  assert.match(e.decisions[4].reason,/15.*16/);
  assert.equal(events(clock,'ROUTE').length,4);
  assert.deepEqual(events(clock,'RIP_TX').map(m=>m.entries.map(a=>a.metric)),[[16,16],[3,2]]);
});

test('原邻居刷新延长生存期，等价通告和重复失效不延长计时',()=>{
  const {r,clock,feed}=isolated();
  feed('p2',[entry(1)]);
  clock.run(500);
  const refresh=feed('p2',[entry(1)]).decisions[0];
  assert.deepEqual([refresh.prev.updated,refresh.next.updated,refresh.changed],[0,500,false]);
  clock.run(1000);
  assert.equal(feed('p3',[entry(1)]).decisions[0].action,'equal');
  clock.run(12499);
  assert.equal(r.lookup(C.TARGET).metric,2);
  clock.run(12500);
  assert.equal(r.lookup(C.TARGET),null);
  const invalid=events(clock,'RIP_TX').filter(e=>e.t===12500);
  assert.equal(invalid.length,2);
  assert.ok(invalid.every(e=>e.entries[0].metric===16 && !e.entries[0].reverse));
  clock.run(13000);
  assert.equal(feed('p2',[entry(16)]).decisions[0].action,'stale');
  clock.run(20500);
  assert.equal(r.routes.has(C.DEST),false);
  assert.equal(events(clock,'GC').length,1);
});

test('当前邻居撤销、重新学习和度量饱和，旧清理事件不删除新路由',()=>{
  const {r,clock,feed}=isolated();
  feed('p2',[entry(1)]);
  const d=feed('p2',[entry(16)]).decisions[0];
  assert.deepEqual([d.action,d.changed,d.reverse,d.next.metric],['withdraw',true,null,16]);
  assert.match(d.reason,/无法区分/);
  clock.run(200);
  assert.equal(feed('p3',[entry(3)]).decisions[0].action,'recover');
  clock.run(8000);
  assert.equal(r.lookup(C.TARGET).peer,'R3');
  const limit=feed('p3',[entry(15)]).decisions[0];
  assert.deepEqual([limit.action,limit.reported,limit.next.metric],['withdraw',15,16]);
  assert.match(limit.reason,/15.*16/);
  assert.equal(r.lookup(C.TARGET),null);
});

test('错误邻居、非单跳组播、错误源端口与分片控制包均不写入路由',()=>{
  const {r,clock,feed}=isolated();
  for (const opts of [{src:'10.0.13.2'},{ttl:2},{ttl:0},{sport:501},{off:1},{mf:true}]) {
    assert.equal(feed('p2',[entry(1)],opts).kind,'INVALID');
  }
  assert.equal(events(clock,'RIP_RX').length,0);
  assert.equal(r.routes.has(C.DEST),false);
});

test('关闭发送端追踪不改变选路、收发结果与定时器',()=>{
  const lab=new C.Lab(), clock=lab.clock, record=clock.record.bind(clock);
  clock.record=(kind,...args)=>kind==='RIP_TX' ? undefined : record(kind,...args);
  lab.advance(C.endTime);
  assert.deepEqual(lab.stats(),main.stats());
  assert.deepEqual(lab.result().packets,main.result().packets);
  for (const name of ['R1','R2','R3','R4']) assert.deepEqual(lab.nodes[name].table(),main.nodes[name].table());
  assert.deepEqual(clock.queue.map(j=>[j.t,j.order,j.kind]),main.clock.queue.map(j=>[j.t,j.order,j.kind]));
  assert.ok(events(lab,'RIP_RX').filter(e=>e.t>10).every(e=>e.tx===null));
});
console.log('共 '+count+' 项路由测试全部通过。');
