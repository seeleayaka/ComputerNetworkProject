'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const C=require('../server.cjs').loadCore();
const TARGET='192.168.20.10',DEST='192.168.20.0/24';
const context={now:16000,period:2000,source:'A',target:'B',fault:'R1-R4',
  gateway:'R1',destination:TARGET,initial:[]};
const analyze=(events,options={})=>C.analyzeRun(events,{...context,...options});
const send=(t,seq)=>({t,kind:'SEND',node:'A',seq});
const link=(t,up)=>({t,kind:'LINK',node:context.fault,up});
const deliver=(t,seq)=>({t,kind:'DELIVER',node:'B',seq});
const drop=(t,seq,message)=>({t,kind:'DROP',node:'R1',seq,message});
const numbered=events=>events.map((e,i)=>({...e,n:100+i}));
const totals=m=>[m.sent,m.received,m.lost,m.pending,m.fragments];

function simulation(config={}) {
  const spec=C.project();
  Object.assign(spec.settings,config);
  const {events,context:ctx,end}=C.simulate(spec);
  return now=>C.analyzeRun(events,{...ctx,now:now??end});
}

test('内核日志按原报汇总，常规、断链、回切和事件编号可复核',()=>{
  const m=simulation()();
  assert.deepEqual(Object.keys(m),['sent','received','lost','pending','fragments','packets','phases','routes','intervals']);
  assert.deepEqual(totals(m),[30,28,2,0,30]);
  assert.deepEqual(m.phases.map(p=>[p.phase,...totals(p)]),
    [['normal',10,10,0,0,0],['down',12,10,2,0,30],['up',8,8,0,0,0]]);
  assert.deepEqual(m.routes.map(r=>[r.t,r.metric,r.peer]),[[0,2,'R4'],[5000,16,null],[6053,4,'R2'],[11053,2,'R4']]);
  assert.deepEqual(m.intervals,[
    {t:5000,up:false,until:11000,routeMs:1053,confirmed:true,outageMs:1500,firstFailed:5250,firstDelivered:6750},
    {t:11000,up:true,until:18000,routeMs:53,confirmed:true,outageMs:null,firstFailed:null,firstDelivered:null}
  ]);
  const p=m.packets[12];
  assert.deepEqual(p.path,['PC-A','S1','R1','R2','R3','R4','S2','PC-B']);
  assert.equal(p.parts,3);
  assert.equal(p.delivered,6750);
  assert.equal(p.reason,null);
  assert.equal(p.icmp,null);
  assert.ok(p.events.length>3 && p.events.every((n,i)=>Number.isInteger(n) && (!i || n>p.events[i-1])));
  assert.equal(m.packets[10].icmp,'3/0');
});

test('截止时刻不预判收包、丢包和稳定，故障段最后一条有效选路须持续一个周期',()=>{
  const read=simulation();
  const empty=read(0);
  assert.deepEqual(totals(empty),[0,0,0,0,0]);
  assert.equal(empty.routes.length,1);
  assert.deepEqual(empty.intervals,[]);
  assert.deepEqual(totals(read(250)),[1,0,0,1,0]);
  assert.equal(read(5000).intervals[0].routeMs,null);
  assert.equal(read(5375).intervals[0].firstFailed,null);
  assert.equal(read(5376).intervals[0].firstFailed,5250);
  assert.equal(read(6749).intervals[0].outageMs,null);
  assert.equal(read(6750).intervals[0].outageMs,1500);
  assert.equal(read(8052).intervals[0].confirmed,false);
  assert.equal(read(8053).intervals[0].confirmed,true);
  assert.equal(read(11000).intervals[1].routeMs,null);
  assert.equal(read(11053).intervals[1].routeMs,53);
});

test('手动同毫秒反复切换，按顺序划分零长度窗口，其他链路事件不切段',()=>{
  const events=numbered([send(100,1),link(100,false),send(100,2),link(100,true),send(100,3),
    link(100,false),{t:100,kind:'LINK',node:'S1-R1',up:false},send(100,4),deliver(101,1),
    drop(101,2,'断线'),deliver(102,3),drop(103,4,'断线'),send(110,5),send(111,6),
    deliver(115,6),deliver(120,5),link(130,true),send(131,7)]);
  const m=analyze(events,{now:150});
  assert.deepEqual(m.packets.map(p=>p.phase),['normal','down','up','down','down','down','up']);
  assert.deepEqual(m.phases.map(totals),[[1,1,0,0,0],[4,2,2,0,0],[2,1,0,1,0]]);
  assert.deepEqual(m.intervals.map(w=>[w.t,w.until,w.firstFailed,w.firstDelivered,w.outageMs]),
    [[100,100,100,null,null],[100,100,null,null,null],[100,130,100,115,15],[130,150,null,null,null]]);
  assert.deepEqual(m.packets[0].events,[100,108]);
  assert.ok(m.intervals.every(w=>w.routeMs===null && w.confirmed===false));
});

test('有效最长前缀、失效后回退、清理、重复通告及同代价换端口',()=>{
  const prefix=DEST,host=TARGET+'/32',wildcard='0.0.0.0/0';
  const route=(prefix,metric,peer,port)=>({prefix,metric,peer,via:'10.0.0.2',port});
  const initial=[route(wildcard,1,'R9','g9'),route(prefix,4,'R2','g2'),
    {...route(host,2,'R4','g4'),active:false},route('192.168.21.0/24',1,'R0','g0')];
  const update=(t,next,node='R1')=>({kind:'ROUTE',t,node,prefix:next.prefix,next});
  const gc=(t,prefix)=>({kind:'GC',t,node:'R1',prefix});
  const events=numbered([link(100,false),update(101,route(prefix,16,'R2','g2'),'R9'),
    update(102,route(host,7,'R4','g4')),update(103,route(prefix,3,'R5','g5')),
    update(104,route(host,7,'R4','g4')),update(105,route(host,16,'R4','g4')),
    gc(106,host),update(107,route(prefix,3,'R5','g6')),gc(108,prefix),gc(109,wildcard),
    update(110,route(prefix,2,'R4','g4')),update(111,route(prefix,2,'R4','g4'))]);
  const m=analyze(events,{initial,now:120,period:10});
  assert.deepEqual(m.routes.map(r=>[r.t,r.metric,r.peer,r.port]),[
    [0,4,'R2','g2'],[102,7,'R4','g4'],[105,3,'R5','g5'],[107,3,'R5','g6'],
    [108,1,'R9','g9'],[109,16,null,null],[110,2,'R4','g4']
  ]);
  assert.equal(m.routes.at(-1).via,'10.0.0.2');
  assert.equal(m.intervals[0].routeMs,10);
  assert.equal(m.intervals[0].confirmed,true);
  assert.equal(analyze(events,{initial,now:109}).intervals[0].routeMs,null);
  assert.deepEqual(analyze(events,{initial,gateway:null}).routes,[]);
});

test('同网新增主机收到泛洪副本，旁路电缆断开不妨碍目标端完整交付',()=>{
  const clock=new C.Clock();
  const host=(id,n)=>new C.Host(clock,id,{ip:'192.168.1.'+n,bits:24,
    mac:'02:00:00:00:00:0'+n},'192.168.1.1');
  const a=host('Desk',2),b=host('NewHost',3),c=host('Side',4);
  const sw=new C.Switch(clock,'Bridge');
  new C.Link('input',a.nic,sw.port('in'),'lan',true,10);
  new C.Link('output',sw.port('toB'),b.nic,'lan',true,30);
  const side=new C.Link('spur',sw.port('toC'),c.nic,'lan',true,10);
  // The sender knows B's MAC, but the switch has no entry and floods this frame.
  a.cache.set('eth0/'+b.nic.ip,{expires:1000,mac:b.nic.mac});
  a.send(1,b.nic.ip,100,16,false);
  clock.at(12,'断线',()=>side.set(false));
  clock.run(60);
  const read=now=>analyze(clock.log,{source:a.name,target:b.name,destination:b.nic.ip,
    gateway:null,now,fault:'spur'});
  assert.ok(clock.log.some(e=>e.kind==='WIRE_DROP' && e.to==='Side'));
  assert.deepEqual(totals(read(20)),[1,0,0,1,0]);
  const m=read(60);
  assert.deepEqual(m.routes,[]);
  assert.deepEqual(totals(m),[1,1,0,0,0]);
  assert.deepEqual(m.packets[0].path,['Desk','Bridge','NewHost']);
  assert.equal(m.packets[0].reason,null);
  assert.equal(m.packets[0].delivered,40);
  assert.equal(m.packets[0].phase,'normal');
});

test('在途断链按发送段判失，链路错误、ARP 超时和缺片超时不臆测',()=>{
  const read=simulation({down:400});
  assert.deepEqual(totals(read(473)),[1,0,0,1,0]);
  assert.deepEqual(totals(read(474).phases[0]),[1,0,1,0,0]);
  assert.match(read(474).packets[0].reason,/链路中断/);
  const lost=simulation({lose:true});
  assert.equal(lost(7725).packets[12].reason,null);
  assert.match(lost(7726).packets[12].reason,/重组超时/);
  assert.deepEqual(totals(lost()),[30,27,3,0,30]);
  assert.deepEqual(totals(simulation({auto:false})()),[30,30,0,0,0]);
  const events=numbered([send(0,42),{kind:'ARP',node:'A',t:0},{kind:'ARP_TIMEOUT',node:'A',t:500},
    drop(500,42,'ARP 解析超时'),drop(1500,42,'无人接收超时')]);
  assert.equal(analyze(events,{now:499}).pending,1);
  assert.equal(analyze(events).packets[0].reason,'ARP 解析超时');
  assert.equal(simulation({cold:true})(1008).packets[0].delivered,1008);
});

test('二次分片按每次实际生成计数，重复丢同一片不结算，全部缺失后只记一个原报',()=>{
  const split=(t,offsets)=>({kind:'SPLIT',t,node:'G',seq:1,fragments:offsets.map(off=>({off}))});
  const miss=(t,off)=>({kind:'WIRE_DROP',t,node:'trunk',seq:1,proto:'DATA',from:'G',to:'Q',header:{off}});
  const events=numbered([send(1,1),split(2,[0,75,150]),split(3,[0,40]),
    miss(4,0),miss(5,0),miss(6,150),miss(7,40),miss(8,75)]);
  assert.deepEqual(totals(analyze(events,{now:7})),[1,0,0,1,5]);
  assert.deepEqual(totals(analyze(events)),[1,0,1,0,5]);
  assert.match(analyze(events).packets[0].reason,/全部分片/);
});

test('重组成功仍须等待目标主机交付，重复交付及其他业务不改变结果',()=>{
  const events=numbered([{...send(0,9),node:'C'},{...send(1,8),header:{dst:'192.168.1.12'}},
    send(2,1),{t:3,kind:'REASSEMBLED',seq:1,node:'B'},{...deliver(4,1),node:'Z'},
    deliver(5,1),deliver(6,1),drop(7,1,'重复副本'),{kind:'WIRE_DROP',t:7,seq:1,proto:'ICMP'}]);
  assert.deepEqual(totals(analyze(events,{now:4})),[1,0,0,1,0]);
  const m=analyze(events);
  assert.equal(m.packets[0].delivered,5);
  assert.equal(m.packets[0].reason,null);
  assert.deepEqual(totals(m),[1,1,0,0,0]);
  const df=simulation({df:true})();
  assert.equal(df.packets[12].icmp,'3/4');
  assert.deepEqual(totals(df),[30,18,12,0,0]);
});

test('中文逐报 CSV 使用 BOM、CRLF、双引号和空值，区分丢失与待决',()=>{
  const csv=C.packetCsv(simulation()(6250));
  assert.equal(csv[0],'\ufeff');
  const rows=csv.slice(1,-2).split('\r\n').map(s=>s.slice(1,-1).split('","'));
  assert.ok(csv.endsWith('\r\n'));
  assert.equal(rows.length,14);
  assert.ok(rows.every(r=>r.length===rows[0].length));
  assert.deepEqual(rows[1].slice(0,7),['1','正常','250','600','350','已交付','0']);
  assert.equal(rows[1][7],'PC-A → S1 → R1 → R4 → S2 → PC-B');
  assert.deepEqual(rows[11].slice(2,6),['5250','','','已丢失']);
  assert.equal(rows[11][9],'ICMP 3/0');
  assert.deepEqual(rows[13].slice(2,6),['6250','','','待决']);
  const quoted=C.packetCsv(analyze(numbered([send(0,1),drop(1,1,'=a,"b"')])));
  assert.match(quoted,/"'=a,""b"""/);
});

test('分析与导出不改写输入、初始路由和先前产物',()=>{
  const input={events:numbered([send(0,1),link(0,false),drop(4,1,'超时')]),
    options:{...context,initial:[{prefix:DEST,active:true,metric:2,peer:'R4',port:'g1'}]}};
  const before=structuredClone(input);
  function freeze(o) {
    if (!o || typeof o!=='object') return;
    for (const v of Object.values(o)) freeze(v);
    Object.freeze(o);
  }
  freeze(input);
  const run=()=>C.analyzeRun(input.events,input.options);
  const original=run();
  freeze(original);
  assert.equal(C.packetCsv(original),C.packetCsv(run()));
  assert.deepEqual(run(),original);
  assert.deepEqual(input,before);
});

test('目标端末跳断开，旁路泛洪副本不能抵达单网卡目的主机',()=>{
  const tx=(from,to,t)=>({t,from,to,node:from,kind:'TX',proto:'DATA',seq:1,header:{off:0}});
  const events=numbered([send(1,1),tx('A','S1',1),tx('S1','B',5),tx('S1','Side',5),
    {t:7,node:'S1-B',kind:'LINK',up:false},
    {...tx('S1','B',10),kind:'WIRE_DROP',message:'传输期间链路中断'}]);
  const options={fault:'S1-B',gateway:null};
  assert.deepEqual(totals(analyze(events,{...options,now:9})),[1,0,0,1,0]);
  const m=analyze(events,options);
  assert.deepEqual(totals(m),[1,0,1,0,0]);
  assert.deepEqual(m.packets[0].path,['A','S1','B']);
  assert.equal(m.packets[0].reason,'传输期间链路中断');
});

test('发送后无人接收时保留待决，只有实际超时补充记录才触发判失',()=>{
  const events=numbered([send(10,1),{t:20,node:'S1',kind:'SWITCH',action:'泛洪'},
    link(100,false),drop(3000,1,'无人接收超时')]);
  assert.deepEqual(totals(analyze(events,{now:2999})),[1,0,0,1,0]);
  const m=analyze(events,{now:3000});
  assert.deepEqual(totals(m.phases[0]),[1,0,1,0,0]);
  assert.equal(m.packets[0].reason,'无人接收超时');
  assert.equal(m.intervals[0].firstFailed,null);
});
