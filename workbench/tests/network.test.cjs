'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
for (const name of ['wire','ipv4','ppp','kernel','lan','rip']) require('../../src/'+name+'.js');
require('../network.js');
const C=globalThis.Campus;
const host=(id,opts={})=>({id,type:'host',...opts});
const sw=id=>({id,type:'switch'});
const router=id=>({id,type:'router'});
const link=(a,b,opts={})=>({id:a+'-'+b,a,b,...opts});
const build=(nodes,links,clock=new C.Clock())=>C.buildNetwork({nodes,links},clock);
const paths=(clock,seq)=>clock.log.filter(e=>e.kind==='TX' && e.seq===seq && e.proto==='DATA' && !e.header.off)
  .map(e=>e.from+'-'+e.to);
function campus() {
  return {
    nodes:[host('A',{ip:'192.168.10.10',gateway:'192.168.10.1'}),sw('S1'),router('R1'),router('R2'),
      router('R3'),router('R4'),sw('S2'),host('B',{ip:'192.168.20.10',gateway:'192.168.20.1'})],
    links:[link('A','S1'),link('S1','R1'),link('R4','S2'),link('S2','B'),
      link('R1','R4',{net:'10.0.14.0',up:false}),link('R1','R2',{net:'10.0.12.0'}),
      link('R2','R3',{net:'10.0.23.0',mtu:620}),link('R3','R4',{net:'10.0.34.0'})]
  };
}
function start(spec) {
  const clock=new C.Clock(-1000), net=C.buildNetwork(spec,clock);
  for (const r of net.routers) r.start(2000);
  clock.run(-400);
  net.links['R1-R4']?.set(true);
  clock.run(0);
  return {...net,clock};
}

test('构建真实设备与可序列化的端口计划，不启动时钟、不改写拓扑',()=>{
  const spec=campus(), saved=structuredClone(spec), clock=new C.Clock(-1000);
  const {hosts,routers,switches,nodes,links,plan}=C.buildNetwork(spec,clock);
  assert.deepEqual(spec,saved);
  assert.deepEqual([clock.now,clock.log.length,clock.queue.length],[-1000,0,0]);
  assert.deepEqual([hosts.length,routers.length,switches.length],[2,4,2]);
  assert.ok(hosts.every(n=>n instanceof C.Host && n===nodes[n.name]));
  assert.ok(switches.every(n=>n instanceof C.Switch && n===nodes[n.name]));
  assert.ok(routers.every(n=>n instanceof C.Router && n===nodes[n.name]));
  assert.deepEqual(plan,JSON.parse(JSON.stringify(plan)));
  assert.deepEqual(plan.warnings,[]);
  const macs=[];
  for (const n of Object.values(plan.nodes)) {
    assert.equal(new Set(n.ports.map(p=>p.name)).size,n.ports.length);
    for (const p of n.ports) {
      const port=nodes[n.id].ports.get(p.name);
      assert.equal(port.link,links[p.link]);
      assert.equal(port.mtu,p.mtu);
      if (p.mac) macs.push(p.mac);
    }
  }
  assert.equal(macs.length,8);
  assert.equal(new Set(macs).size,macs.length);
  for (const e of Object.values(plan.links)) {
    const wire=links[e.id];
    assert.ok(wire instanceof C.Link);
    assert.equal(wire.kbps,0);
    assert.deepEqual([wire.a.owner.name,wire.b.owner.name,wire.a.name,wire.b.name,wire.up,wire.delay],
      [e.a,e.b,e.aPort,e.bPort,e.up,60]);
  }
  const edge=links['R2-R3'];
  assert.deepEqual([edge.medium,edge.a.ip,edge.a.neighborIp,edge.a.mtu,edge.b.mtu],
    ['p2p','10.0.23.1','10.0.23.2',620,1500]);
});

test('主链路断开后 RIP 按真实链路改道，只有 R2 到 R3 方向产生三片',()=>{
  const {nodes:{A,B,R1},links,clock}=start(campus());
  assert.equal(R1.lookup(B.nic.ip).metric,2);
  A.send(1,B.nic.ip,1500,64,false);
  clock.run(1000);
  assert.deepEqual(paths(clock,1),['A-S1','S1-R1','R1-R4','R4-S2','S2-B']);
  links['R1-R4'].set(false);
  assert.equal(R1.lookup(B.nic.ip),null);
  clock.run(2300);
  assert.equal(R1.lookup(B.nic.ip).metric,4);
  A.send(2,B.nic.ip,1500,64,false);
  clock.run(2900);
  B.send(3,A.nic.ip,1500,64,false);
  clock.run(3500);
  const route=['A-S1','S1-R1','R1-R2','R2-R3','R3-R4','R4-S2','S2-B'];
  assert.deepEqual(paths(clock,2),route);
  assert.deepEqual(paths(clock,3),route.reverse().map(s=>s.split('-').reverse().join('-')));
  const splits=clock.log.filter(e=>e.kind==='SPLIT');
  assert.deepEqual(splits.map(e=>[e.node,e.seq,e.fragments.map(f=>f.len)]),[['R2',2,[620,620,300]]]);
  assert.ok(A.received.has(3) && B.received.has(1) && B.received.has(2));
  links['R1-R4'].set(true);
  clock.run(3560);
  assert.equal(R1.lookup(B.nic.ip).peer,'R4');
});

test('同网主机直连和交换机级联均用 ARP 解析对端地址',()=>{
  for (const n of [0,1,2,3]) {
    const nodes=[host('A'),...Array.from({length:n},(_,i)=>sw('S'+i)),host('B')];
    const links=nodes.slice(1).map((b,i)=>link(nodes[i].id,b.id));
    const {nodes:{A,B},clock,switches}=start({nodes,links});
    assert.equal(A.nic.ip,'192.168.10.10');
    assert.equal(B.nic.ip,'192.168.10.11');
    A.send(1,B.nic.ip,120,32,false);
    clock.run(1000);
    assert.ok(B.received.has(1));
    assert.deepEqual(clock.log.filter(e=>e.kind==='ARP' && e.node==='A' && e.target).map(e=>e.target),[B.nic.ip]);
    assert.ok(switches.every(s=>s.fdb.size===2));
    assert.equal(paths(clock,1).length,n+1);
  }
});

test('沿用外层设置的 ARP 超时和链路带宽，五段高延迟以太网仍能完成交付',()=>{
  const clock=new C.Clock();
  clock.arpTimeout=1500;
  const nodes=[host('A'),sw('S1'),sw('S2'),sw('S3'),sw('S4'),host('B')];
  const edges=nodes.slice(1).map((b,i)=>link(nodes[i].id,b.id,{delay:100}));
  const net=build(nodes,edges,clock);
  assert.deepEqual(net.plan.warnings,[]);
  for (const wire of Object.values(net.links)) wire.kbps=1000;
  net.nodes.A.send(1,net.nodes.B.nic.ip,1500,32,false);
  clock.run(2000);
  assert.ok(net.nodes.B.received.has(1));
  assert.ok(!clock.log.some(e=>e.kind==='ARP_TIMEOUT'));
  assert.ok(clock.log.filter(e=>e.kind==='TX').every(e=>e.serialization>0));
});

test('扩容和移除路由器、交换机、主机后重新构建，真实收发与路由表同步变化',()=>{
  const spec=campus(), original=structuredClone(spec);
  spec.nodes.push(router('R5'),sw('S3'),host('C'));
  spec.links.push(link('R2','R5'),link('R5','S3'),link('S3','C'));
  const {nodes:{A,C:pc,R1},clock}=start(spec);
  assert.equal(pc.nic.ip,'192.168.30.10');
  assert.equal(R1.lookup(pc.nic.ip).peer,'R2');
  A.send(10,pc.nic.ip,600,32,false);
  clock.run(1200);
  assert.ok(pc.received.has(10));
  assert.deepEqual(paths(clock,10),['A-S1','S1-R1','R1-R2','R2-R5','R5-S3','S3-C']);
  spec.nodes.splice(original.nodes.length);
  spec.links.splice(original.links.length);
  const reduced=start(spec);
  assert.equal(reduced.nodes.R1.lookup(pc.nic.ip),null);
  assert.deepEqual(Object.keys(reduced.nodes),original.nodes.map(n=>n.id));
  assert.equal(reduced.nodes.A.pending.size,0);
  assert.equal(reduced.nodes.S1.fdb.size,0);
});

test('同一路由器多个独立 LAN 可互通，交换机多接主机时预留手动地址',()=>{
  const spec={nodes:[host('A'),host('H',{ip:'172.16.3.10',gateway:'172.16.3.254'}),sw('S'),router('R'),host('B')],
    links:[link('A','S',{mtu:620}),link('S','H'),link('R','S'),link('B','R')]};
  const {nodes:{R,A,H,B},clock,plan}=start(spec);
  assert.equal(A.nic.ip,'172.16.3.11');
  assert.equal(A.gateway,'172.16.3.254');
  assert.equal(plan.links['A-S'].mtu,1500);
  assert.notEqual(R.lookup(H.nic.ip).port,R.lookup(B.nic.ip).port);
  A.send(1,B.nic.ip,1500,32,false);
  clock.run(900);
  assert.ok(B.received.has(1));
  assert.deepEqual(paths(clock,1),['A-S','S-R','R-B']);
});

test('故意配置 /16 会使 PC-A 对远端主机发 ARP 并超时',()=>{
  const spec=campus();
  spec.nodes[0].bits=16;
  const {nodes:{A,B},clock,plan}=start(spec);
  assert.match(plan.warnings.join(' '),/A.*\/16.*掩码/);
  A.send(1,B.nic.ip,256,32,false);
  clock.run(1000);
  assert.equal(clock.log.find(e=>e.kind==='SEND').target,B.nic.ip);
  assert.match(clock.log.find(e=>e.kind==='DROP').message,/ARP/);
  assert.ok(!B.received.has(1));
});

test('初始断开的直连网段不会被宣告可达，长时间断开后恢复仍更新邻居',()=>{
  const spec={nodes:[router('X'),router('Y'),host('H')],links:[link('X','Y'),link('Y','H',{up:false})]};
  const {nodes:{X,Y,H},links,clock}=start(spec);
  const ip=H.nic.ip, wire=links['Y-H'];
  assert.equal(X.lookup(ip),null);
  assert.equal(Y.lookup(ip),null);
  wire.set(true);
  assert.equal(Y.lookup(ip).metric,1);
  assert.equal(X.lookup(ip),null);
  clock.run(60);
  assert.equal(X.lookup(ip).metric,2);
  wire.set(false);
  clock.run(120);
  assert.equal(X.lookup(ip),null);
  clock.run(14000);
  assert.equal(X.lookup(ip),null);
  assert.equal(Y.routes.get('192.168.10.0/24').metric,16);
  wire.set(true);
  clock.run(14060);
  assert.equal(X.lookup(ip).peer,'Y');
  assert.deepEqual(clock.log.filter(e=>e.kind==='ROUTE' && e.node==='Y').map(e=>e.next.metric),[1,16,1]);
});

test('允许空白和孤立设备，未接线时不伪造发送，也不访问空端口',()=>{
  assert.deepEqual(build([],[]).plan,{nodes:{},links:{},warnings:[]});
  const clock=new C.Clock(), net=build([host('A'),router('R'),sw('S')],[],clock);
  assert.equal(net.plan.nodes.A.ports[0].link,null);
  net.nodes.A.send(1,'192.168.99.10',100,32,false);
  assert.equal(clock.log.at(-1).kind,'DROP');
  assert.equal(clock.queue.length,0);
  assert.equal(net.nodes.R.routes.size,0);
});

test('自动 /30 避开显式网段，方向不同的 MTU 与时延分别生效',()=>{
  const net=build(['X','Y','Z','W'].map(router),[
    link('X','Y',{mtu:70,backMtu:100,delay:10}),link('Y','Z',{net:'10.0.1.0'}),
    link('W','X',{net:'10.0.1.4',delay:100})]);
  const x=net.links['X-Y'], w=net.links['W-X'];
  assert.deepEqual([x.a.mtu,x.b.mtu,x.delay,w.delay],[70,100,10,100]);
  assert.notEqual(net.plan.links['X-Y'].net,'10.0.1.0');
  assert.deepEqual([w.a.ip,w.b.ip],['10.0.1.5','10.0.1.6']);
});

test('错误接线在启动前被拦截，包括二层环路和穿过多台交换机的双网关',()=>{
  const a=host('A'), r=router('R'), s=sw('S'), u=sw('U');
  assert.throws(()=>build([a],[link('A','B')]),/不存在/);
  assert.throws(()=>build([a],[link('A','A')]),/自身/);
  assert.throws(()=>build([a,s],[link('A','S'),link('S','A')]),/重复/);
  assert.throws(()=>build([a,s,u],[link('A','S'),link('U','A')]),/单网卡/);
  assert.throws(()=>build([s,u,sw('V')],[link('S','U'),link('U','V'),link('V','S',{up:false})]),/二层环路/);
  assert.throws(()=>build([r,s,u,router('Q')],[link('R','S'),link('Q','U'),link('S','U')]),/广播域/);
  assert.throws(()=>build([r,s,u],[link('R','S'),link('U','R'),link('S','U')]),/广播域/);
});

test('拒绝保留编号、重名、无效类型和不合法链路参数',()=>{
  for (const id of ['_A','0A','A.1','constructor','prototype','hasOwnProperty','__proto__','a'.repeat(25)]) {
    assert.throws(()=>build([host(id)],[]),/编号/);
  }
  assert.throws(()=>build([sw('A'),router('A')],[]),/重复/);
  assert.throws(()=>build([{id:'Q',type:'bridge'}],[]),/类型/);
  for (const opts of [{mtu:67},{mtu:1501},{backMtu:1.2},{delay:9},{delay:101},{up:1},{id:'X'}]) {
    assert.throws(()=>build([router('X'),router('Y')],[link('X','Y',opts)]));
  }
});

test('拒绝无效主机、重复地址、未对齐的 /30、重叠局域网和重复 PPP 网段',()=>{
  for (const opts of [{ip:'0.0.0.0'},{ip:'127.0.0.1'},{ip:'1.2.3.255'},{ip:'192.168.0.0'},
    {ip:'1.2.03.4'},{ip:'10.0.0.8',bits:30},{ip:'224.0.0.1'},{gateway:'10.1.1.255'},
    {gateway:'10.0.0.1',ip:'10.0.0.1'},{bits:7},{bits:31},{bits:24.5}]) {
    assert.throws(()=>build([host('A',opts)],[]));
  }
  const ip='192.168.10.20';
  assert.throws(()=>build([host('A',{ip}),host('B',{ip})],[]),/地址重复/);
  const routers=['R','S','T'].map(router);
  for (const net of ['10.0.14.1','10.0.0.0/30','224.0.1.0','0.0.0.0','10.2.0.256',null]) {
    assert.throws(()=>build(routers,[link('R','S',{net})]));
  }
  const net='192.168.10.0';
  assert.throws(()=>build(routers,[link('R','S',{net}),link('S','T',{net})]),/重复/);
  assert.throws(()=>build([...routers,host('H',{ip})],[link('H','T'),link('R','S',{net})]),/重叠/);
  assert.throws(()=>build([...routers,host('A',{ip}),host('B',{ip:'192.168.10.30'})],
    [link('A','R'),link('B','S')]),/网段重复/);
});
