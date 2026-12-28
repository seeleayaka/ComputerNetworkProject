'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {derive,generate}=require('../tools/measure.cjs');
const data=require('../companion/measures.js');
const read=name=>fs.readFileSync(path.join(__dirname,'..',name),'utf8');
const lf=text=>text.replace(/\r\n/g,'\n');
const raw=lf(read('evidence/periodic-events.csv')).replace(/^\uFEFF/,'');
const script=lf(read('companion/measures.js'));
const csv=lf(read('evidence/probes.csv'));
const main=['PC-A','S1','R1','R4','S2','PC-B'];
const spare=['PC-A','S1','R1','R2','R3','R4','S2','PC-B'];
const [normal,down,up]=data;

test('三阶段原始 437 行逐条保留，重复时间和后台协议事件均未丢失',()=>{
  assert.deepEqual(data.map(p=>p.stage),['normal','down','up']);
  assert.deepEqual(data.map(p=>p.events.length),[120,168,149]);
  const normalized=data.flatMap(g=>g.events.map(([t,from,to])=>{
    assert.ok(Number.isSafeInteger(t) && t>=0);
    return [g.stage,(t/1000).toFixed(3),from,to].join(',');
  }));
  assert.deepEqual(normalized,raw.trimEnd().split('\n').slice(1));
});

test('24 条探测逐行核对发送、完整到达、回显、时延、分片和双向路径',()=>{
  for (const group of data) {
    assert.equal(group.samples.length,8);
    for (const [i,sample] of group.samples.entries()) {
      const sent=i*5000;
      const failed=group===down && i<4;
      const bypass=group===down && i>=4;
      const mixed=group===up && i===0;
      const split=bypass||mixed;
      const rtt=failed?null:bypass?16:mixed?14:10;
      assert.deepEqual(sample,{
        sent,arrival:failed?null:sent+(split?9:5),reply:failed?null:sent+rtt,rtt,
        fragments:split?3:0,path:failed?main.slice(0,3):split?spare:main,
        back:failed?[]:[...(bypass?spare:main)].reverse()
      },group.stage+' 第 '+(i+1)+' 次');
    }
  }
  assert.deepEqual(data.map(g=>g.samples.filter(p=>p.reply!==null).length),[8,4,8]);
  assert.deepEqual(data.map(g=>g.samples.reduce((n,p)=>n+p.fragments,0)),[0,12,3]);
  assert.deepEqual(normal.samples.map(p=>p.rtt),Array(8).fill(10));
});

test('前四次断链探测有 R1 差错返回但没有 PC-B 回显，不能作为成功样本',()=>{
  for (const sample of down.samples.slice(0,4)) {
    const window=down.events.filter(([t])=>t>=sample.sent && t<sample.sent+5000);
    assert.ok(window.some(([,a,b])=>a==='R1' && b==='S1'));
    assert.ok(window.some(([,a,b])=>a==='S1' && b==='PC-A'));
    assert.ok(!window.some(([,a])=>a==='PC-B'));
    assert.deepEqual([sample.arrival,sample.reply,sample.rtt],[null,null,null]);
    assert.deepEqual(sample.back,[]);
  }
  assert.equal(down.samples.find(s=>s.reply!==null).reply,20016);
});

test('恢复首包按完整链路匹配三片，控制面混入的同向事件不计片，回程另行判定',()=>{
  const times=(a,b)=>up.events.filter(([t,u,v])=>t<5000 && a===u && b===v).map(e=>e[0]);
  assert.deepEqual(times('R2','R3'),[2,4,5,6,7]);
  assert.deepEqual(times('S2','PC-B'),[7,8,9]);
  assert.deepEqual(times('PC-B','S2'),[10]);
  assert.deepEqual(times('R4','R1').filter(t=>t>10),[12]);
  assert.equal(up.samples[0].fragments,3);
  const fewer=raw.replace('up,0.002,R2,R3\n','').replace('up,0.007,R2,R3\n','');
  assert.deepEqual(derive(fewer)[2].samples,up.samples);
  assert.throws(()=>derive(raw.replace('up,0.005,R2,R3\n','')),/R2 到 R3/);
  assert.throws(()=>derive(raw.replace('up,0.008,S2,PC-B\n','')),/PC-B/);
  assert.throws(()=>derive(raw.replace('up,0.010,PC-B,S2\n','')),/PC-B/);
  assert.throws(()=>derive(raw.replace('up,0.012,R4,R1\n','')),/路径/);
});

test('时间来自实际探测窗口，移动同一探测的时刻后不会套用原序号的定值',()=>{
  const changed=raw.replace(/^normal,5\.0(\d{2}),/gm,'normal,5.1$1,')
    .replace(/^up,0\.01([0-4]),/gm,'up,0.02$1,');
  const [a,b,c]=derive(changed);
  assert.deepEqual(a.samples[1],{...normal.samples[1],sent:5100,arrival:5105,reply:5110});
  assert.deepEqual(b.samples,down.samples);
  assert.deepEqual(c.samples[0],{...up.samples[0],reply:24,rtt:24});
  assert.deepEqual(c.samples.slice(1),up.samples.slice(1));
});

test('中文 CSV 带 BOM，逐行比对 24 个样本，失败时刻留空，未分片记零',()=>{
  assert.equal(csv.charCodeAt(0),0xfeff);
  const [head,...rows]=csv.slice(1).trimEnd().split('\n');
  assert.equal(head,'阶段,阶段内序号,发送时刻_ms,完整到达PC-B_ms,回到PC-A_ms,往返时延_ms,生成分片数,回显结果,去程路径,回程路径');
  assert.equal(rows.length,24);
  let index=0;
  for (const [j,group] of data.entries()) {
    for (const [i,p] of group.samples.entries()) {
      assert.deepEqual(rows[index++].split(','),[
        ['正常','断链','恢复'][j],i+1,p.sent,p.arrival,p.reply,p.rtt,p.fragments,
        p.reply===null?'未收到回显':'成功',p.path.join(' → '),p.back.join(' → ')
      ].map(v=>String(v??'')));
    }
  }
});

test('离线浏览器和 Node 数据相同，生成可重复且原始 CSV 的换行与 BOM 不影响结果',()=>{
  const sandbox={window:{}};
  vm.runInNewContext(script,sandbox,{timeout:1000});
  assert.deepEqual(structuredClone(sandbox.window.PTMeasures),data);
  assert.deepEqual(derive(raw),data);
  const built=generate(raw);
  assert.equal(lf(built.script),script);
  assert.equal(lf(built.csv),csv);
  assert.deepEqual(generate('\ufeff'+raw.replace(/\n/g,'\r\n')),built);
});

test('拒绝异常时刻、非预期设备、缺失阶段、重复发送和顺序损坏',()=>{
  for (const invalid of [
    raw.replace('time_s','time_ms'),raw.replace('0.001','0.0001'),raw.replace('0.002','0.000'),
    raw.replace('PC-A,S1','PC-A,S9'),raw.replace('normal,0.001','up,0.001'),
    raw.replace('normal,0.001,PC-A,S1','normal,0.000,--,PC-A'),
    raw.split('up,0.000')[0]
  ]) assert.throws(()=>derive(invalid));
});

test('记录截断时，不能只因没有 PC-B 事件就判定路由故障',()=>{
  const incomplete=raw.replace(/^normal,0\.(00[3-9]|010),.*\n/gm,'');
  assert.throws(()=>derive(incomplete),/无法判定/);
  assert.throws(()=>derive(raw.replace('down,0.003,R1,S1\n','')),/差错返回/);
});
