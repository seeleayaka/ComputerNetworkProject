'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const O=require('../companion/observations.js');
const source=fs.readFileSync(require.resolve('../companion/observations.js'),'utf8');
const primary='R    192.168.20.0/24 [120/1] via 10.0.14.2, 00:00:11, GigabitEthernet0/1';
const backup='R    192.168.20.0 [120/3] via 10.0.12.2, 00:00:07, GigabitEthernet0/2';

test('离线浏览器、AMD 和 Node 得到相同接口',()=>{
  const sandbox={window:{}};
  vm.runInNewContext(source,sandbox);
  let amd;
  const define=(_,factory)=>{amd=factory();};
  define.amd={};
  vm.runInNewContext(source,{define});
  for (const api of [sandbox.window.PTObservations,amd,O]) {
    assert.equal(api.parseRoute(primary).kind,'primary');
    assert.equal(api.summarize([{sent:'5',received:'4'}]).totals.lost,1);
    assert.equal(api.csv([]),O.csv([]));
  }
});

test('完整 show ip route 仅匹配目标 RIP 行及真实距离、跳数、出接口',()=>{
  const text=['R1#show ip route','Codes: L - local, C - connected, R - RIP',
    'Gateway of last resort is not set','     10.0.0.0/8 is variably subnetted, 8 subnets, 2 masks',
    'R       10.0.23.0/30 [120/1] via 10.0.12.2, 00:00:11, GigabitEthernet0/2',
    'C    192.168.10.0/24 is directly connected, GigabitEthernet0/0',primary,'R1#'].join('\r\n');
  assert.deepEqual(O.parseRoute(text),{kind:'primary',raw:primary,routes:[
    {distance:120,hops:1,nextHop:'10.0.14.2',iface:'GigabitEthernet0/1'}
  ]});
});

test('Packet Tracer 省略 /24 及接口换行时识别备用路径',()=>{
  const text='R1#show ip route rip\r\n\t'+backup.replace(' Gigabit','\n      Gigabit')+'\nR1#';
  const result=O.parseRoute(text);
  assert.equal(result.kind,'backup');
  assert.deepEqual(result.routes,[{nextHop:'10.0.12.2',distance:120,hops:3,iface:'GigabitEthernet0/2'}]);
  assert.match(result.raw,/GigabitEthernet0\/2/);
  assert.equal(O.parseRoute('R 192.168.20.0 255.255.255.0 [121/2] via 10.0.12.2, Gi0/2').kind,'backup');
});

test('多下一跳承接本前缀，忽略新前缀的续行与完全重复条目',()=>{
  const text=['R    192.168.20.0/24',' [120/2] via 10.0.14.2, 00:00:03, Gi0/1',
    ' [120/2] via 10.0.12.2, 00:00:04, Gi0/2',' [120/2] via 10.0.12.2, 00:00:04, Gi0/2',
    'R    192.168.30.0/24 [120/3] via 10.0.19.2, 00:00:00, Gi0/3',
    ' [120/3] via 10.0.25.2, 00:00:01, Serial0/1/0'].join('\n');
  const r=O.parseRoute(text);
  assert.equal(r.kind,'multiple');
  assert.deepEqual(r.routes.map(x=>[x.nextHop,x.hops,x.iface]),[
    ['10.0.14.2',2,'Gi0/1'],['10.0.12.2',2,'Gi0/2']
  ]);
  assert.doesNotMatch(r.raw,/10\.0\.19\.2|10\.0\.25\.2/);
  assert.equal(O.parseRoute(primary+'\n'+primary).kind,'primary');
});

test('复制多次完整命令只取最后一个快照，不把前后变化当成多路',()=>{
  const text='R1#show ip route\n'+primary+'\nR1#show ip route rip\n'+backup;
  assert.equal(O.parseRoute(text).kind,'backup');
  assert.equal(O.parseRoute(text.replaceAll('show ip route','sh ip ro')).kind,'backup');
  assert.equal(O.parseRoute(text+'\nR1#show ip route rip\nR1#').kind,'none');
});

test('陌生但有效的下一跳归为其他，缺失接口保持为空',()=>{
  const r=O.parseRoute('R   192.168.20.0/24 [ 115 / 5 ]\r via 172.16.0.1, 00:00:29');
  assert.equal(r.kind,'other');
  assert.deepEqual(r.routes,[{distance:115,hops:5,nextHop:'172.16.0.1',iface:null}]);
});

test('排除静态路由、近似地址、错误掩码、不合法度量及错误下一跳',()=>{
  for (const text of ['',null,undefined,'Codes: R - RIP','% Network not in table',
    primary.replace('R ','S '),primary.replace('R ','O '),primary.replace('.0/24','.0/25'),
    primary.replace('.0/24','.0/240'),primary.replace('.0/24','.01/24'),
    primary.replace('120/1','120/16'),primary.replace('120/1','120/0'),
    primary.replace('120/1','255/3'),primary.replace('10.0.14.2','10.0.14.999'),
    primary.replace('10.0.14.2','10.0.14.2.5'),primary.replace('10.0.14.2','10.0.14.02')]) {
    assert.deepEqual(O.parseRoute(text),{kind:'none',routes:[],raw:''});
  }
});

const records=[
  {stage:'正常',time:'12.20',sent:'10',received:'10',fragments:'0'},
  {stage:'断链',time:89.5,sent:'12',received:10,fragments:'30',
    outageStart:'41.15',recovery:'55.25',routeStart:'41.15',routeStable:'54.006'},
  {stage:'恢复',time:118.25,sent:8,received:8,fragments:0}
];
test('实录计数和计时独立计算，总丢包率按全部发送量加权',()=>{
  const before=JSON.stringify(records);
  const {rows,totals,errors}=O.summarize(records);
  assert.deepEqual(errors,[]);
  assert.deepEqual(totals,{sent:30,received:28,lost:2,fragments:30,lossRate:2/30});
  assert.equal(rows[1].time,89.5);
  assert.equal(rows[1].lost,2);
  assert.equal(rows[1].lossRate,2/12);
  assert.equal(rows[1].outageSeconds,14.1);
  assert.equal(rows[1].convergenceSeconds,12.856);
  assert.equal(rows[0].convergenceSeconds,null);
  assert.equal(rows[2].outageSeconds,null);
  assert.equal(JSON.stringify(records),before);
});

test('空字段与真实零区分，未完整录入时不把缺值纳入合计',()=>{
  const {rows,totals,errors}=O.summarize([{stage:'正常',sent:'0',received:0,time:'  ',fragments:'',
    outageStart:0,recovery:0,routeStart:0,routeStable:0},{sent:'5',received:null,fragments:3,routeStart:5}]);
  assert.deepEqual(errors,[]);
  assert.equal(rows[0].lost,0);
  assert.equal(rows[0].lossRate,null);
  assert.equal(rows[0].outageSeconds,0);
  assert.equal(rows[0].convergenceSeconds,0);
  assert.equal(rows[0].time,null);
  assert.equal(rows[0].fragments,null);
  assert.equal(rows[1].convergenceSeconds,null);
  assert.deepEqual(totals,{sent:5,received:null,fragments:null,lost:null,lossRate:null});
  assert.ok(Object.values(O.summarize([]).totals).every(v=>v===null));
});

test('非法计数、负时刻及逆序时刻给出逐行错误，不生成无效差值',()=>{
  const {rows,totals,errors}=O.summarize([
    {sent:1,received:2,fragments:1.2,time:-5},
    {sent:'0x10',received:false,fragments:NaN,outageStart:2,recovery:1,routeStart:5,routeStable:4},
    {sent:Infinity,received:'7个',fragments:Number.MAX_SAFE_INTEGER+1}
  ]);
  assert.equal(errors.length,rows.reduce((n,r)=>n+r.errors.length,0));
  assert.ok(rows.every(r=>r.errors.length>0));
  assert.equal(rows[0].lost,null);
  assert.equal(rows[0].lossRate,null);
  assert.equal(rows[1].convergenceSeconds,null);
  assert.equal(rows[1].outageSeconds,null);
  assert.equal(totals.lossRate,null);
  assert.equal(totals.fragments,null);
  assert.throws(()=>O.summarize(null),TypeError);
});

test('中文 CSV 带 BOM、换行、空值、合计和每一阶段的两类时间差',()=>{
  const data=O.csv(records);
  assert.equal(data.charCodeAt(0),0xfeff);
  assert.match(data,/路由收敛耗时_s/);
  const lines=data.slice(1,-2).split('\r\n');
  assert.equal(lines.length,5);
  const cells=lines.map(line=>line.slice(1,-1).split('","'));
  assert.ok(cells.every(row=>row.length===cells[0].length));
  assert.equal(cells[1][9],'');
  assert.deepEqual(cells[2].slice(7,13),['41.15','55.25','14.1','41.15','54.006','12.856']);
  assert.deepEqual(cells[4].slice(0,7),['合计','','30','28','2','6.666667','30']);
  assert.doesNotMatch(data,/undefined|NaN|null|Infinity/);
  assert.match(O.csv([{stage:'A,"B"'}]),/"A,""B"""/);
  assert.match(O.csv([{stage:' =2+5'}]),/"'=2\+5"/);
});
