'use strict';
const assert=require('node:assert/strict');
const C=require('./load.cjs');
require('../src/view.js');
require('../src/analysis.js');
const {summarize,view,csv}=C.Analysis;
const run=(opts={},now=C.endTime)=>new C.Lab(opts).advance(now);
const sample=run();
let count=0;
function test(name,body) {
  body();
  console.log('通过 '+String(++count).padStart(2,'0')+'　'+name);
}
function consistency(lab) {
  const s=summarize(lab),stats=lab.stats();
  for (const key of ['sent','received','lost','pending','fragments','fragmented']) {
    assert.equal(s.totals[key],stats[key]);
    assert.equal(s.totals[key],s.phases.reduce((total,p)=>total+p[key],0));
  }
  assert.equal(s.phases.at(-1).end,lab.now);
  assert.deepEqual(s.phases.flatMap(p=>p.packets),s.packets);
  assert.deepEqual(s.packets.filter(p=>p.status==='lost').map(p=>p.seq),stats.lossIds);
  assert.ok(s.routes.every(r=>r.t<=lab.now));
  assert.ok(s.phases.every(p=>p.sent===p.received+p.lost+p.pending && p.end>=p.start));
  for (const p of s.packets) {
    assert.ok(p.sent<=lab.now);
    if (p.status==='lost') assert.ok(p.lostAt>=p.sent && p.lostAt<=lab.now);
    else assert.equal(p.lostAt,null);
    if (p.status==='delivered') assert.equal(p.delayMs,p.delivered-p.sent);
    else assert.equal(p.delayMs,null);
  }
  const html=view(lab);
  assert.doesNotMatch(html+csv(lab),/undefined|NaN|Infinity/);
  assert.equal((html.match(/data-analysis-seq=/g)||[]).length,s.totals.sent);
  return s;
}

test('三阶段收发、生成片数、判失比例与完整交付的加权平均时延',()=>{
  const s=consistency(sample);
  assert.deepEqual(s.phases.map(p=>[p.kind,p.start,p.end,p.sent,p.received,p.lost,p.pending,p.fragments,p.avgDelayMs]),[
    ['normal',0,5000,10,10,0,0,0,50],['down',5000,11000,12,10,2,0,30,70],['restored',11000,16000,8,8,0,0,0,50]
  ]);
  assert.equal(s.phases[1].lossRate,2/12);
  assert.equal(s.totals.avgDelayMs,(18*50+10*70)/28);
  assert.equal(s.totals.lossRate,2/30);
  assert.equal(s.totals.fragmented,10);
  assert.deepEqual(s.packets.slice(10,13).map(p=>[p.sent,p.lostAt,p.delivered]),[
    [5250,5270,null],[5750,5770,null],[6250,null,6320]
  ]);
});

test('R1 只取目的网段，预热结束给出起始值，区分跳数与本地度量',()=>{
  const s=summarize(sample);
  assert.deepEqual(s.routes.map(r=>[r.t,r.peer,r.metric,r.hops]),[
    [0,'R4',2,1],[5000,null,16,null],[6010,'R2',4,3],[11010,'R4',2,1]
  ]);
  assert.deepEqual(summarize(run({skipRip:true})).routes.map(r=>r.t),[0,5000,8010,11010]);
});

test('空快照及等待首包时不提前给出未来切换和交付',()=>{
  for (const now of [0,1,249,250,299,300,4999]) {
    const lab=run({},now),s=consistency(lab);
    assert.equal(s.phases.length,1);
    assert.equal(s.routes.length,1);
    assert.equal(s.totals.pending,Number(now>=250 && now<300));
    if (now<250) {
      assert.equal(s.totals.lossRate,null);
      assert.match(view(lab),/尚无原报/);
    }
    if (now<300) assert.equal(s.totals.avgDelayMs,null);
    assert.doesNotMatch(view(lab),/断链 1|恢复 1|6\.010 s|11\.010 s/);
  }
  assert.equal(consistency(run({},5000)).phases.length,2);
  assert.deepEqual(consistency(run({down:0},0)).phases.map(p=>p.kind),['down']);
});

test('同毫秒先断后发与先发后手动断开依照事件入队顺序区分',()=>{
  const timed=consistency(run({down:250,up:2250}));
  assert.deepEqual(timed.phases.map(p=>p.sent),[0,4,26]);
  const m=run({auto:false},250);
  m.setPrimary(false);
  const manual=consistency(m.advance(300));
  assert.deepEqual(manual.phases.map(p=>p.sent),[1,0]);
  assert.equal(manual.phases[0].lost,1);
  assert.equal(manual.packets[0].lostAt,270);
});

test('发送后主链中途切断，确认丢失以前仍在途，并始终归入发送段',()=>{
  const m=run({down:275},279);
  assert.equal(consistency(m).phases[0].pending,1);
  const s=consistency(m.advance(280));
  assert.equal(s.phases[0].lost,1);
  assert.equal(s.phases[1].sent,0);
  assert.equal(s.packets[0].lostAt,280);
  assert.match(s.packets[0].reason,/传输期间链路中断/);
});

test('多次手动开关、空窗口与重复设置同一状态均以真实 LINK 为准',()=>{
  const m=run({auto:false},250);
  for (const [t,up] of [[250,false],[4000,true],[5100,false],[5200,false],[8000,true]]) {
    m.advance(t); m.setPrimary(up);
  }
  const s=consistency(m.advance(C.endTime));
  assert.deepEqual(s.phases.map(p=>p.label),['正常','断链 1','恢复 1','断链 2','恢复 2']);
  assert.deepEqual(s.phases.map(p=>p.sent),[1,7,2,6,14]);
  assert.deepEqual(s.phases.map(p=>p.received),[0,4,2,4,14]);
  assert.deepEqual(s.routes.map(r=>r.metric),[2,16,4,2,16,4,2]);
  const flash=run({auto:false},300);
  flash.setPrimary(false); flash.setPrimary(true);
  const short=consistency(flash.advance(310));
  assert.deepEqual(short.phases.map(p=>p.sent),[1,0,0]);
  assert.equal(short.phases[1].start,short.phases[1].end);
});

test('缺一片时保留待决，超时落在恢复期仍归断链发送组',()=>{
  const lab=run({loss:true,up:6900},7319);
  const p=consistency(lab).packets[12];
  assert.equal(p.status,'pending');
  assert.equal(p.fragments,3);
  assert.equal(p.lostAt,null);
  const s=consistency(lab.advance(7320));
  assert.equal(s.packets[12].status,'lost');
  assert.equal(s.packets[12].lostAt,7320);
  assert.equal(s.phases[1].lost,3);
  assert.equal(s.phases[2].lost,0);
});

test('对照场景、分片后 TTL 失效、极小 MTU、冷启动均按原报去重',()=>{
  for (const {model} of C.compareScenarios()) consistency(model);
  for (const opts of [{ttl:1},{ttl:3},{cold:true},{mtu:68},{period:4000},{down:14999,up:15000}]) {
    consistency(run(opts));
  }
  const ttl=consistency(run({ttl:3}));
  assert.equal(ttl.phases[1].lost,12);
  assert.equal(ttl.phases[1].avgDelayMs,null);
  assert.equal(consistency(run({mtu:1500})).totals.fragments,0);
  const direct=consistency(run({auto:false}));
  assert.equal(direct.phases.length,1);
  assert.equal(direct.totals.received,30);
});

test('PPP 单帧误码保留链路与重组失败原因，原报仅判失一次',()=>{
  const lab=run({bitError:true},6290);
  const inFlight=consistency(lab).packets[12];
  assert.equal(inFlight.status,'pending');
  assert.match(inFlight.reason,/PPP FCS/);
  const all=consistency(lab.advance(C.endTime));
  assert.deepEqual(all.packets.filter(p=>p.status==='lost').map(p=>p.seq),[11,12,13]);
  assert.match(all.packets[12].reason,/PPP FCS.*重组超时/);
  assert.equal(all.packets[12].lostAt,7320);
});

test('CSV 使用中文表头、BOM、CRLF 和统一列数，原报与路由时间可追溯',()=>{
  const text=csv(sample);
  assert.equal(text.charCodeAt(0),0xfeff);
  assert.ok(text.endsWith('\r\n'));
  const records=text.slice(1,-2).split('\r\n').map(line=>line.slice(1,-1).split('","'));
  const [head,...rows]=records;
  assert.equal(head[0],'记录类型');
  assert.equal(new Set(head).size,head.length);
  assert.ok(rows.every(row=>row.length===head.length));
  assert.equal(rows.filter(r=>r[0]==='阶段').length,3);
  assert.equal(rows.filter(r=>r[0]==='合计').length,1);
  assert.equal(rows.filter(r=>r[0]==='原报').length,30);
  assert.equal(rows.filter(r=>r[0]==='路由').length,4);
  const r=rows.find(r=>r[head.indexOf('原报序号')]==='13');
  assert.equal(r[head.indexOf('交付时刻_ms')],'6320');
  assert.equal(r[head.indexOf('生成片数')],'3');
  assert.equal(r[head.indexOf('交付时延_ms')],'70');
  assert.equal(r[head.indexOf('阶段')],'断链 1');
});

test('图表、序号定位、分析导出均只读，连续调用结果一致',()=>{
  const m=run({},6320),snapshot=JSON.stringify(m.result()),html=view(m);
  assert.match(html,/<svg /);
  assert.match(html,/class="ca-step"/);
  assert.match(html,/data-analysis-export/);
  assert.match(html,/data-analysis-seq="13"/);
  assert.doesNotMatch(html,/data-analysis-seq="14"/);
  assert.equal(view(m),html);
  assert.equal(csv(m),csv(m));
  assert.equal(JSON.stringify(m.result()),snapshot);
});
console.log('实验分析模块共 '+count+' 项测试全部通过。');
