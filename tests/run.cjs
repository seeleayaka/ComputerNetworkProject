'use strict';
const assert=require('node:assert/strict');
const C=require('./load.cjs');
const {Lab,parse,pack,forward,checksum,view,hex,Reassembly}=C;
let count=0;
function test(name,body) {
  body();
  console.log('通过 '+String(++count).padStart(2,'0')+'　'+name);
}
const run=(opt,t=C.endTime)=>new Lab(opt).advance(t);
const fixture=(size=1500,opts={}) => pack({src:'192.168.10.10',dst:'192.168.20.10',id:13,
  data:Uint8Array.from({length:size-20},(_,i)=>i%251),...opts});
const original=parse(fixture());
const pieces=forward(parse(forward(original,1500).packets[0]),620).packets.map(parse);
const main=run();
const events=(s,k)=>s.log.filter(e=>e.kind===k);
const packet=(s,i)=>s.packets().find(p=>p.seq===i);

test('资料第 3 页与 RFC 1071 算例，折叠和 DDF2，校验字段 220D',()=>{
  const b=Uint8Array.of(0,1,0xf2,3,0xf4,0xf5,0xf6,0xf7);
  assert.equal(checksum(b),0x220d);
  assert.equal(checksum(Uint8Array.of(0xff,0xff,0,1,255)),0x00fe);
  assert.equal(checksum(Uint8Array.of(1)),0xfeff);
});
test('地址检查与 CIDR，包括 /0、/32 和非连续掩码',()=>{
  for (const n of [0,1,8,23,24,30,31,32]) assert.equal(C.prefix(C.mask(n)),n);
  for (const ip of ['123..2.1','123.2345.2.1','10.0.0.1.','01.2.3.4','-1.1.1.1']) assert.throws(()=>C.addr(ip));
  assert.throws(()=>C.prefix(0xff00ff00));
  assert.equal(C.network('192.168.20.10',24),'192.168.20.0');
  assert.equal(C.sameNet('192.168.10.10','192.168.20.10',24),false);
});
test('以太网 CRC-32、ARP 格式、填充与坏帧拦截',()=>{
  assert.equal(C.crc32(new TextEncoder().encode('123456789')),0xcbf43926);
  const mac='02:00:00:00:00:01';
  const f=C.ethernet(mac,C.BROADCAST,0x806,C.arp(1,mac,'10.0.0.1','10.0.0.2'));
  assert.equal(f.length,64);
  const r=C.readEthernet(f);
  assert.equal(C.readArp(r.data).tpa,'10.0.0.2');
  assert.equal(r.type,0x806);
  f[24]^=1;
  assert.throws(()=>C.readEthernet(f),/FCS/);
});
test('首部按网络字节序编码，TTL 被改动时校验失败',()=>{
  assert.equal(original.sum,0xd59f);
  assert.equal(checksum(original.header),0);
  const b=fixture(); b[8]--;
  assert.throws(()=>parse(b),/校验/);
  assert.equal(parse(forward(original,1500).packets[0]).sum,0xd69f);
  assert.throws(()=>parse(fixture().slice(0,80)),/长度/);
  const extra=C.join(fixture(32),new Uint8Array(14));
  assert.equal(parse(extra).data.length,12);
});
test('UDP 伪首部与载荷校验，区分 IP 首部错误与业务数据错误',()=>{
  const b=C.udp(original.src,original.dst,40000,9000,Uint8Array.of(10,11,12,13,14));
  assert.equal(C.readUdp(original.src,original.dst,b).data.length,5);
  b[12]^=1;
  const p=parse(pack({...original,data:b}));
  assert.throws(()=>C.readUdp(p.src,p.dst,p.data),/校验失败/);
});
test('三个分片的总长、偏移、MF、TTL、标识、校验和',()=>{
  assert.deepEqual(pieces.map(p=>[p.len,p.off,+p.mf,p.ttl,p.id,hex(p.sum)]),
    [[620,0,1,62,13,'BB0F'],[620,75,1,62,13,'BAC4'],[300,150,0,62,13,'DBB9']]);
  assert.deepEqual(C.join(...pieces.map(p=>p.data)),original.data);
});
test('MTU 边界、末片可不对齐、DF 和 TTL 顺序',()=>{
  assert.equal(forward(parse(fixture(620)),620).packets.length,1);
  assert.deepEqual(forward(parse(fixture(621)),620).packets.map(b=>b.length),[620,21]);
  assert.deepEqual(forward(original,619).packets.map(b=>parse(b).off),[0,74,148]);
  assert.equal(forward(parse(fixture(619,{df:true})),619).packets.length,1);
  assert.equal(forward({...original,df:true},620).code,4);
  assert.equal(forward({...original,df:true,ttl:1},620).type,11);
  assert.throws(()=>forward(original,67));
});
test('乱序重组、重复片与缺口检查',()=>{
  const x=new Reassembly();
  assert.equal(x.add(pieces[2]).status,'waiting');
  assert.equal(x.add(pieces[0]).status,'waiting');
  assert.equal(x.add(pieces[0]).status,'duplicate');
  const r=x.add(pieces[1]);
  assert.equal(r.status,'complete');
  assert.deepEqual(parse(r.bytes).data,original.data);
  assert.equal(x.groups.size,0);
});
test('重叠片拒绝，超时令牌不能删除同键的新组',()=>{
  const x=new Reassembly(),first=x.add(pieces[0]);
  assert.equal(x.add({...pieces[1],off:74}).status,'reject');
  const second=x.add(pieces[0]);
  assert.equal(x.expire(first.key,first.token),false);
  assert.equal(x.expire(second.key,second.token),true);
});
test('同一标识、不同源地址的重组缓存隔离',()=>{
  const x=new Reassembly();
  x.add(pieces[0]); x.add({...pieces[1],src:'192.168.10.11'}); x.add(pieces[2]);
  assert.equal(x.groups.size,2);
  assert.equal(x.add(pieces[1]).status,'complete');
  assert.equal(x.groups.size,1);
});
test('二次分片继承原偏移与 MF，反序恢复载荷',()=>{
  const small=pieces.flatMap(p=>forward(p,257).packets.map(parse));
  assert.equal(small.filter(p=>!p.mf).length,1);
  assert(small.some(p=>p.off===75));
  const x=new Reassembly();
  const r=small.reverse().map(p=>x.add(p)).at(-1);
  assert.deepEqual(parse(r.bytes).data,original.data);
});
test('跨 240 个长度与 MTU 组合验证切片边界和重组字节',()=>{
  for (let i=0;i<240;i++) {
    const size=32+(i*151)%1469, mtu=68+(i*191)%1433;
    const p=parse(fixture(size)), parts=forward(p,mtu).packets.map(parse);
    assert(parts.every(x=>x.len<=mtu && x.ttl===63 && (!x.mf || x.data.length%8===0)));
    assert.deepEqual(C.join(...parts.map(x=>x.data)),p.data);
    assert.equal(parts.filter(x=>!x.mf).length,1);
    if (parts.length>1) {
      const x=new Reassembly();
      const r=parts.reverse().map(f=>x.add(f)).at(-1);
      assert.deepEqual(parse(r.bytes).data,p.data);
    }
  }
});
test('时钟同刻先入先出，回调产生的新事件排在已入队事件后',()=>{
  const c=new C.Clock(),out=[];
  c.at(10,'a',()=>{out.push(1); c.at(10,'c',()=>out.push(3));});
  c.at(10,'b',()=>out.push(2)); c.run(10);
  assert.deepEqual(out,[1,2,3]);
  assert.throws(()=>c.run(9));
});
test('链路给每次发送留副本，断开后重接不能复活旧的在途包',()=>{
  const c=new C.Clock(),a=new C.Device(c,'a'),b=new C.Device(c,'b'),list=[];
  b.receive=(_,bytes)=>list.push(bytes[0]);
  const p=a.port('p'),link=new C.Link('ab',p,b.port('p'),'p2p');
  const bytes=fixture(); p.send(bytes); bytes[0]=0; c.run(10);
  assert.deepEqual(list,[0x45]);
  p.send(fixture()); link.set(false); link.set(true); c.run(20);
  assert.deepEqual(list,[0x45]);
  assert.equal(events(c,'WIRE_DROP').length,1);
});
test('交换机只按 MAC 学习，未知单播泛洪、已知单播及同端口过滤',()=>{
  const sw=new C.Switch(new C.Clock(),'S'),ports=['p1','p2','p3'].map(n=>sw.port(n));
  const emitted=[];
  for (const p of ports) p.link={up:true,transmit:src=>emitted.push(src.name)};
  const a='02:00:00:00:01:01',b='02:00:00:00:01:02';
  const f=(s,d)=>C.ethernet(s,d,0x88b5,new Uint8Array(40));
  sw.receive(ports[0],f(a,b)); assert.deepEqual(emitted,['p2','p3']);
  emitted.length=0; sw.receive(ports[1],f(b,a)); assert.deepEqual(emitted,['p1']);
  emitted.length=0; sw.receive(ports[0],f(b,a)); assert.deepEqual(emitted,[]);
  assert.equal(sw.fdb.get(b).port,'p1');
  sw.clock.run(300001); sw.age(); assert.equal(sw.fdb.size,0);
});
test('冷启动先 ARP 排队，再交付。热启动命中网关缓存',()=>{
  const cold=run({cold:true},400);
  assert.equal(packet(cold,1).delivered,380);
  assert.equal(packet(main,1).delivered,300);
  assert.equal(cold.nodes.S1.fdb.size,2);
  assert.equal(cold.nodes.A.cache.get('eth0/192.168.10.1').mac,'02:00:00:10:00:01');
  assert.equal(events(cold,'ARP').filter(e=>e.node==='A')[0].target,'192.168.10.1');
  assert.equal(cold.nodes.A.pending.size,0);
});
test('RIP 响应解析及不合法度量拒绝',()=>{
  const b=C.rip([{net:'192.168.20.0',bits:24,metric:3}]);
  assert.equal(b.length,24);
  assert.equal(C.readRip(b)[0].metric,3);
  b[23]=17;
  assert.throws(()=>C.readRip(b),/RIP/);
});
test('R1 本地度量与邻居通告值分列，毒性逆转只发往下一跳',()=>{
  const updates=events(main,'ROUTE').filter(e=>e.node==='R1' && e.prefix===C.DEST && e.t>=0);
  assert.deepEqual(updates.map(e=>[e.t,e.reported,e.next.metric]),[[5000,null,16],[6010,3,4],[11010,1,2]]);
  const sent=events(main,'RIP_TX').filter(e=>e.t===6000 && e.node==='R2');
  const read=e=>e.entries.find(x=>x.net==='192.168.20.0').metric;
  assert.equal(read(sent.find(e=>e.peer==='R3')),16);
  assert.equal(read(sent.find(e=>e.peer==='R1')),3);
});
test('原下一跳报告更差的距离时必须更新，同代价保留原路',()=>{
  const lab=run({},300),r=lab.nodes.R1;
  const feed=(name,cost)=>{
    const port=r.ports.get(name);
    const msg=C.rip([{net:'192.168.20.0',bits:24,metric:cost}]);
    const b=C.pack({src:port.neighborIp,dst:C.GROUP,id:2,ttl:1,
      data:C.udp(port.neighborIp,C.GROUP,520,520,msg)});
    port.owner.receive(port,b);
  };
  feed('p14',6); assert.equal(r.lookup(C.TARGET).metric,7);
  feed('p12',6); assert.equal(r.lookup(C.TARGET).peer,'R4');
  feed('p12',3); assert.equal(r.lookup(C.TARGET).peer,'R2');
});
test('最长前缀优先，不可达项不能用于转发',()=>{
  const r=run({},300).nodes.R1;
  r.routes.set('192.168.20.10/32',{net:C.TARGET,bits:32,metric:9,port:'p12',peer:'R2'});
  assert.equal(r.lookup(C.TARGET).peer,'R2');
  r.routes.get('192.168.20.10/32').metric=16;
  assert.equal(r.lookup(C.TARGET).peer,'R4');
});
test('原邻居静默后 12 s 失效、再过 8 s 清理',()=>{
  const lab=run({},50),r=lab.nodes.R1;
  for (const name of ['R1-R4','R1-R2']) lab.links[name].filter=(_,m)=>m.proto!=='RIP'||m.to!=='R1';
  lab.auto=false;
  lab.clock.run(12011);
  assert.equal(r.routes.get(C.DEST).metric,16);
  lab.clock.run(20011);
  assert.equal(r.routes.has(C.DEST),false);
});
test('默认全程 30 发 28 收，断链两包丢失，交付、路由和时隙三种时间',()=>{
  const s=main.stats();
  assert.deepEqual([s.sent,s.received,s.lost,s.pending,s.fragments,s.fragmented],[30,28,2,0,30,10]);
  assert.deepEqual(s.lossIds,[11,12]);
  assert.deepEqual([s.routeMs,s.backupMs,s.recoveryMs,s.slotMs,s.revertMs],[1010,1320,1320,1000,10]);
  assert(s.stable);
  assert.equal(events(main,'INVALID').length,0);
  assert.equal(main.nodes.B.reassembly.groups.size,0);
});
test('实际逐跳路径、完整载荷与端到端 TTL',()=>{
  const p=packet(main,13);
  assert.deepEqual(p.path,['A','S1','R1','R2','R3','R4','S2','B']);
  assert.equal(p.delivered,6320);
  assert.equal(p.ttl,60);
  assert.equal(packet(main,1).ttl,62);
  assert.equal(packet(main,23).ttl,62);
  assert.deepEqual(main.nodes.B.received.get(13),C.appBytes(13,1472));
  assert.equal(events(main,'REASSEMBLED').filter(e=>e.node!=='B').length,0);
  assert.deepEqual(packet(main,13).events.find(e=>e.kind==='SPLIT').fragments.map(f=>f.sum),[0xbb0f,0xbac4,0xdbb9]);
});
test('仅改变备用 MTU 后，原路径与丢包不变，分片消失',()=>{
  const alt=run({mtu:1500});
  assert.deepEqual(alt.stats().routes,main.stats().routes);
  assert.deepEqual(alt.stats().lossIds,main.stats().lossIds);
  assert.equal(alt.stats().fragments,0);
  assert.equal(alt.stats().viaBackup,10);
  assert.deepEqual(packet(alt,13).path,packet(main,13).path);
});
test('DF 超长和 TTL 到期时，ICMP 通过回程路由到达 A',()=>{
  const df=run({df:true});
  assert.equal(df.stats().received,18);
  assert.equal(df.stats().fragments,0);
  assert.equal(packet(df,13).icmp,'3/4');
  assert.equal(events(df,'ICMP_RX').find(x=>x.seq===13).mtu,620);
  assert.equal(packet(df,11).icmp,'3/0');
  assert.equal(df.stats().backupMs,null);
  assert.equal(df.stats().recoveryMs,6300);
  const ttl=run({ttl:1},400);
  assert.equal(packet(ttl,1).icmp,'11/0');
  assert.equal(ttl.stats().lost,1);
});
test('中间缺片时末片抵达也不交付，超时后仅计一次丢失',()=>{
  const m=run({loss:true},6500);
  assert.equal(packet(m,13).reason,null);
  assert.equal(m.nodes.B.reassembly.groups.size,1);
  m.advance(C.endTime);
  assert.equal(packet(m,13).reason,'重组超时，仍有缺片');
  assert.equal(m.stats().lost,12);
  assert.equal(m.stats().pending,0);
  assert.equal(m.nodes.B.reassembly.groups.size,0);
});
test('变更断链时刻与更新周期，结果不是固定剧本',()=>{
  assert.deepEqual(run({down:5540}).stats().lossIds,[12]);
  assert.equal(run({period:4000}).stats().routeMs,3010);
  assert.equal(run({auto:false}).stats().received,30);
  const manual=run({auto:false},1280);
  manual.setPrimary(false); manual.advance(3450);
  manual.setPrimary(true); manual.advance(C.endTime);
  assert.deepEqual(manual.stats().lossIds,[4]);
  assert.equal(manual.stats().routeMs,730);
});
test('链路在发送途中断开，计入原报丢失',()=>{
  const mid=run({down:275});
  assert.equal(packet(mid,1).wireFault,'传输期间链路中断');
  assert.equal(mid.stats().pending,0);
  assert.equal(mid.stats().lost+mid.stats().received,30);
});
test('逐事件执行与一次跑完整体轨迹一致，可重复复位',()=>{
  const lab=new Lab();
  while (!lab.done) lab.step();
  assert.equal(lab.step(),null);
  assert.deepEqual(lab.log,main.log);
  assert.deepEqual(run().result(),main.result());
});
test('只拦截 R2 发往 R1 的 RIP 通告，备用物理链路通着也无法改道',()=>{
  const lab=new Lab().advance(4800);
  lab.links['R1-R2'].filter=(_,m)=>m.proto!=='RIP' || m.from!=='R2';
  lab.advance(7000);
  assert.equal(lab.links['R1-R2'].up,true);
  assert.equal(lab.nodes.R1.lookup(C.TARGET),null);
  assert.equal(lab.stats().fragments,0);
  lab.links['R1-R2'].filter=null;
  lab.advance(8010);
  assert.equal(lab.nodes.R1.lookup(C.TARGET).peer,'R2');
  assert.equal(lab.stats().routeMs,3010);
  lab.advance(16000);
  assert.equal(lab.stats().fragmented,6);
});
test('R2 转发完全由自身表项决定，移除表项后不能靠预设路径送达',()=>{
  const lab=run({},6230);
  lab.nodes.R2.routes.delete(C.DEST);
  lab.advance(6400);
  assert.equal(packet(lab,13).reason,'无可用路由');
  assert.equal(packet(lab,13).events.find(e=>e.kind==='DROP').node,'R2');
  assert.equal(lab.nodes.B.received.has(13),false);
});
test('切换主链路不会在队列外直接向远端路由器写入路由',()=>{
  const lab=run({auto:false},300);
  const before=lab.nodes.R2.table();
  lab.setPrimary(false);
  assert.deepEqual(lab.nodes.R2.table(),before);
  assert.equal(lab.nodes.R1.lookup(C.TARGET),null);
  lab.setPrimary(true);
  assert.equal(lab.nodes.R1.lookup(C.TARGET),null);
  lab.advance(309);
  assert.equal(lab.nodes.R1.lookup(C.TARGET),null);
  lab.advance(310);
  assert.equal(lab.nodes.R1.lookup(C.TARGET).metric,2);
});
test('界面漏一次 RIP 场景只丢一个控制报文，数据面在下一周期恢复',()=>{
  const sim=run({skipRip:true}), s=sim.stats();
  const missed=events(sim,'WIRE_DROP');
  assert.deepEqual(missed.map(e=>[e.proto,e.t,e.from,e.to]),[['RIP',6000,'R2','R1']]);
  assert.deepEqual([s.routeMs,s.recoveryMs,s.firstSeq,s.lost,s.received,s.fragments],[3010,3320,17,6,24,18]);
});
test('68 字节出口把两个 RIP 表项分成两份响应，数据和控制报文均符合 MTU',()=>{
  for (const mtu of [68,71,72]) {
    const m=run({mtu});
    const tx=events(m,'TX').filter(e=>e.from==='R2' && e.to==='R3');
    assert.ok(tx.length>0 && tx.every(e=>e.bytes<=mtu));
    assert.deepEqual(tx.filter(e=>e.proto==='RIP' && e.t===2000).map(e=>e.bytes),
      mtu<72?[52,52]:[72]);
    assert.equal(m.stats().received,28);
    assert.equal(m.stats().pending,0);
    assert.deepEqual(m.nodes.B.received.get(13),main.nodes.B.received.get(13));
  }
});
require('../src/view.js');
require('../src/replay.js');
test('逐跳回放按实际时刻分组，展示子网与分片计算且不改写实验记录',()=>{
  const p=packet(main,13), original=JSON.stringify(main.result());
  const list=C.UI.stages(p);
  assert.deepEqual(list.map(g=>g.node),['A','S1','R1','R2','R3','R4','S2','B']);
  assert.deepEqual(list.flatMap(g=>g.events),p.events);
  assert.match(C.UI.stageContent(p,list[0]),/AND 255\.255\.255\.0 = 192\.168\.20\.0/);
  assert.match(C.UI.stageContent(p,list[3]),/0xBAC4/);
  assert.match(C.UI.stageContent(p,list[7]),/1480 \/ 1480 B/);
  assert.equal(JSON.stringify(main.result()),original);
});
test('缺片、DF、低 TTL、冷启动和不切断时的回放仅解释实际发生的事件',()=>{
  for (const opt of [{loss:true},{df:true},{ttl:1},{cold:true},{auto:false},{down:275},{mtu:68}]) {
    const lab=run(opt);
    for (const p of lab.packets()) {
      const stages=C.UI.stages(p);
      const html=stages.map(g=>C.UI.stageContent(p,g)).join('');
      assert.doesNotMatch(html,/undefined|NaN/);
      assert.equal(html.includes('UDP 校验通过'),p.delivered!==null);
      if (p.seq===13 && opt.loss) assert.match(html,/880 \/ 1480 B/);
      if (p.seq===13 && opt.df) assert.match(html,/ICMP 3\/4/);
      if (p.seq===1 && opt.cold) assert.match(html,/等候地址解析完成/);
    }
  }
});
test('拓扑在途标记来自真实发送，按时刻消失，分片丢失后仅显示在线的份数',()=>{
  const l=run({},249);
  assert.deepEqual(C.UI.inFlight(l),[]);
  assert.deepEqual(C.UI.inFlight(l.advance(255)),[{from:'A',to:'S1',seq:1,count:1,ratio:0.5}]);
  assert.deepEqual(C.UI.inFlight(l.advance(6285)),[{from:'R2',to:'R3',seq:13,count:3,ratio:0.5}]);
  assert.deepEqual(C.UI.inFlight(l.advance(6320)),[]);
  assert.equal(C.UI.inFlight(run({loss:true},6285))[0].count,2);
  assert.deepEqual(C.UI.inFlight(run({down:275},276)),[]);
  assert.deepEqual(C.UI.inFlight(run({df:true},6285)),[]);
});
test('界面和导出命令共用八个实验条件，每次都装配独立设备',()=>{
  const list=C.compareScenarios();
  assert.equal(new Set(list.map(x=>x.model.nodes.R1)).size,8);
  assert.deepEqual(list.map(x=>x.s.received),[30,28,28,18,18,29,24,27]);
  assert.deepEqual(list.map(x=>x.s.fragments),[0,30,0,0,30,30,18,30]);
  assert.ok(list.every(x=>x.s.pending===0 && x.s.sent===x.s.received+x.s.lost));
  assert.deepEqual(list[1].model.log,main.log);
});
console.log('共 '+count+' 项测试全部通过。');
