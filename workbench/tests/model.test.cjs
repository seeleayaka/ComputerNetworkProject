'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const C=require('../server.cjs').loadCore();
require('../canvas.js');
const base=C.simulate(C.project());
const run=(settings={},change=()=>{},preset='campus')=>{
  const input=C.project(preset);
  Object.assign(input.settings,settings);
  change(input);
  return C.simulate(input);
};
const projection=(value,t)=>C.stateAt(value,t);
const metrics=m=>[m.sent,m.received,m.lost,m.pending,m.fragments];
const trace=(r,k)=>r.events.filter(e=>e.kind===k);
const data=(r,seq)=>trace(r,'TX').filter(e=>e.seq===seq && e.proto==='DATA');

test('默认实验按时间和事件序号稳定排序，三阶段和选路确实由同一批事件产生',()=>{
  for (const [i,e] of base.events.entries()) {
    assert.equal(e.n,i);
    assert.ok(e.t>=(base.events[i-1]?.t??0));
  }
  assert.deepEqual(metrics(base.metrics),[30,28,2,0,30]);
  assert.deepEqual(base.metrics.phases.map(metrics),[[10,10,0,0,0],[12,10,2,0,30],[8,8,0,0,0]]);
  assert.deepEqual(base.metrics.routes.map(v=>[v.t,v.metric,v.peer]),[
    [0,2,'R4'],[5000,16,null],[6053,4,'R2'],[11053,2,'R4']
  ]);
  assert.deepEqual(base.metrics.intervals.map(i=>[i.routeMs,i.confirmed,i.outageMs]),
    [[1053,true,1500],[53,true,null]]);
  assert.deepEqual(projection(base,base.end).metrics,base.metrics);
});

test('不读取保存的结果，模型重算确定且不受画布坐标影响',()=>{
  const spec=JSON.parse(JSON.stringify(base.spec));
  spec.events=[{t:0,node:'伪造'}];spec.metrics={sent:700};
  spec.topology.nodes.forEach(n=>{n.x+=40;n.y+=10;});
  const other=C.simulate(spec);
  assert.deepEqual(other.events,base.events);
  assert.deepEqual(other.metrics,base.metrics);
  assert.equal(other.spec.events,undefined);
  assert.equal(other.spec.metrics,undefined);
});

test('时钟回退不泄露将来的收发、路由和分片信息，蓝线仅依赖当前路由表',()=>{
  const live=projection(base,6529);
  assert.equal(live.metrics.packets.at(-1).delivered,null);
  assert.deepEqual(live.flying.filter(e=>e.proto==='DATA').map(e=>e.header.off),[0,75,150]);
  assert.equal(projection(base,6749).metrics.received,10);
  assert.equal(projection(base,6750).metrics.received,11);
  assert.equal(projection(base,6473).metrics.fragments,0);
  assert.equal(projection(base,6474).metrics.fragments,3);
  const path=t=>[...C.visiblePath(base,projection(base,t)).keys()];
  assert.ok(path(450).includes('R1-R4'));
  assert.ok(!path(5000).includes('R1-R4') && !path(5000).includes('R1-R2'));
  assert.ok(path(6053).includes('R2-R3'));
  assert.deepEqual(path(11053),path(450));
  assert.equal(projection(base,8052).metrics.intervals[0].confirmed,false);
  assert.equal(projection(base,8053).metrics.intervals[0].confirmed,true);
});

test('RIP 响应字节、邻居来源和 R1 的候选度量对应，队列没有破坏溯源',()=>{
  for (const rx of trace(base,'RIP_RX')) {
    const tx=base.events[rx.tx];
    assert.ok(tx && tx.kind==='RIP_TX' && tx.node===rx.peer);
    assert.deepEqual(C.readRip(Buffer.from(tx.hex.replaceAll(' ',''),'hex')),rx.entries);
    assert.equal(tx.hex,rx.hex);
  }
  const rx=trace(base,'RIP_RX').find(e=>e.node==='R1' && e.t===6053);
  const v=rx.decisions.find(d=>d.prefix==='192.168.20.0/24');
  assert.deepEqual([v.prev.metric,v.reported,v.candidate,v.next.metric,v.next.peer],[16,3,4,4,'R2']);
});

test('PPP 按实际帧长串行发送，速率影响时延，队列不重叠',()=>{
  const frames=data(base,13).filter(e=>e.from==='R2');
  assert.deepEqual(frames.map(f=>[f.t,f.frameBytes,f.serialization,f.queued]),[
    [6474,633,20,0],[6494,632,20,20],[6514,310,10,40]
  ]);
  const free=new Map();
  for (const e of trace(base,'TX')) {
    assert.equal(e.serialization,Math.ceil(8*e.frameBytes/e.kbps));
    assert.equal(e.delay,e.serialization+e.propagation);
    const key=e.link+'/'+e.from;
    assert.ok(e.t>=(free.get(key)??0));
    free.set(key,e.t+e.serialization);
  }
  const fast=run({kbps:1000});
  assert.ok(fast.metrics.packets[0].delivered<base.metrics.packets[0].delivered);
});

test('首部各字段随实际选片改变，试减 TTL 不会污染事件',()=>{
  const group=trace(base,'SPLIT')[0];
  assert.deepEqual(group.fragments.map(f=>[f.off,f.len,+f.mf]),[[0,620,1],[75,620,1],[150,300,0]]);
  const f=group.fragments[1],original=f.hex;
  assert.equal(f.ttl,62);
  const x=C.headerMath(f),y=C.headerMath(f,61);
  assert.equal(x.steps.length,10);
  assert.deepEqual([x.valid,x.sum,y.valid,y.old,y.sum,y.residue],[true,0xbac4,false,0xbac4,0xbbc4,0]);
  assert.equal(original,f.hex);
});

test('关闭 RIP 后无路由，双主机局域网仍能收包。错误掩码和离网网关得到不同结果',()=>{
  const r=run({rip:false});
  assert.equal(trace(r,'RIP_TX').length,0);
  assert.equal(r.metrics.lost,30);
  assert.equal(run({rip:false},()=>{},'lan').metrics.received,30);
  const wide=run({},s=>{s.topology.nodes[0].bits=16;});
  assert.equal(wide.metrics.lost,30);
  assert.equal(trace(wide,'SEND')[0].target,'192.168.20.10');
  assert.match(wide.metrics.packets[0].reason,/ARP/);
  const narrow=run({},s=>{s.topology.nodes[0].bits=29;});
  assert.equal(narrow.metrics.lost,30);
  assert.match(narrow.metrics.packets[0].reason,/网段/);
});

test('DF、低 TTL 和缺片触发不同的差错路径',()=>{
  const df=run({df:true}),ttl=run({ttl:1}),omit=run({lose:true});
  assert.equal(df.metrics.packets[12].icmp,'3/4');
  assert.equal(df.metrics.fragments,0);
  assert.equal(ttl.metrics.packets[0].icmp,'11/0');
  assert.equal(ttl.metrics.lost,30);
  assert.match(omit.metrics.packets[12].reason,/重组超时/);
  assert.equal(omit.metrics.packets[13].reason,null);
  assert.equal(projection(omit,7000).metrics.packets[12].reason,null);
  assert.equal(trace(omit,'WIRE_DROP').filter(e=>e.message.includes('丢片')).length,1);
});

test('手动操作保留已发生的同毫秒操作，在途断线即使立刻恢复也不会交付旧帧',()=>{
  const spec=C.toggleAt(base.spec,'R1-R4',5000,true);
  const r=C.simulate(spec);
  assert.deepEqual(trace(r,'LINK').map(e=>[e.t,e.up]),[[5000,false],[5000,true]]);
  const mid=run({auto:false},s=>{s.actions=[{t:411,link:'R1-R4',up:false},{t:412,link:'R1-R4',up:true}];});
  assert.match(mid.metrics.packets[0].reason,/传输期间/);
  assert.ok(!projection(mid,413).flying.some(e=>e.link==='R1-R4' && e.seq===1));
  assert.equal(mid.metrics.packets[1].delivered,1100);
});

test('接入交换机无可用出口的原报结束为丢包，链路恢复后可再送达',()=>{
  for (const fault of ['S2-PC-B','S1-R1']) {
    const r=run({fault});
    assert.deepEqual(metrics(r.metrics),[30,18,12,0,0]);
    assert.match(r.metrics.packets[10].reason,/出口/);
    assert.ok(r.metrics.packets.at(-1).delivered>11000);
  }
  const lan=run({auto:true,cold:false,down:1000,up:3000,count:8},()=>{},'lan');
  assert.deepEqual(metrics(lan.metrics),[8,4,4,0,0]);
});

test('低带宽及小 MTU 在末包发完后继续排队，直到业务帧全部结算',()=>{
  const r=run({interval:200,count:60,kbps:64,auto:false},s=>{
    s.topology.links[2].up=false;s.topology.links[4].mtu=68;
  });
  assert.deepEqual(metrics(r.metrics),[60,60,0,0,60*31]);
  assert.ok(r.end>15000);
  assert.ok(r.metrics.packets.at(-1).delivered>15000);
});

test('选择故障点不影响未切换的基线，改通信方向不会套用正向 MTU',()=>{
  const settings={auto:false,source:'PC-C',target:'PC-B'};
  const a=run(settings,()=>{},'teaching'),b=run({...settings,fault:null},()=>{},'teaching');
  assert.deepEqual(a.events,b.events);
  const reversed=run({source:'PC-B',target:'PC-A'});
  assert.equal(reversed.metrics.fragments,0);
  assert.ok(reversed.metrics.packets.some(p=>p.path.includes('R3')));
});

test('R2、R3 两次分片按原报偏移组合，关闭主路后也能在同一目的端交付',()=>{
  const r=run({auto:false},s=>{
    s.topology.links[2].up=false;s.topology.links[4].mtu=820;s.topology.links[5].mtu=300;
  });
  assert.equal(r.metrics.received,30);
  const e=trace(r,'SPLIT').filter(e=>e.seq===1);
  assert.deepEqual(e.map(x=>x.node),['R2','R3','R3']);
  assert.deepEqual(e[2].fragments.map(f=>f.off),[100,135,170]);
  assert.deepEqual(e[1].fragments.map(f=>f.mf),[true,true,true]);
});

test('拒绝异常拓扑或不合法字段，允许打开空白工程',()=>{
  const blank=C.simulate(C.project('blank'));
  assert.equal(blank.metrics.sent,0);
  assert.deepEqual(blank.events,[]);
  assert.throws(()=>run({target:'PC-A'}));
  assert.throws(()=>run({interval:100}));
  assert.throws(()=>run({ttl:2.5}));
  assert.throws(()=>run({kbps:0}));
  assert.throws(()=>run({},s=>s.topology.nodes.push({id:'null',type:'switch'})));
  assert.throws(()=>run({},s=>{s.topology.nodes[0].x=-1;}));
});
