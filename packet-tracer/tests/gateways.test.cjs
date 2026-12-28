'use strict';
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const test=require('node:test');
const assert=require('node:assert/strict');
const read=file=>fs.readFileSync(path.join(__dirname,'..',file),'utf8');
const snapshots=read('evidence/gateways.csv').trim().split(/\r?\n/).slice(1).map(l=>l.split(','));
const sandbox={window:{}};
vm.runInNewContext(read('companion/gateways.js'),sandbox,{timeout:1000});
const data=structuredClone(sandbox.window.PTGateways);

test('37 个时刻各含 2 条网关记录，目标与出口均与原生观测表一致',()=>{
  assert.equal(data.length,37);
  assert.equal(snapshots.length,74);
  data.forEach(([phase,time,a,b],i)=>{
    for (const [j,via] of [a,b].entries()) {
      const direct=via?.startsWith('10.0.14.');
      const expected=[phase,(time/1000).toFixed(3),j?'R4':'R1',j?'192.168.10.0/24':'192.168.20.0/24'];
      if (!via) expected.push('','','','');
      else expected.push('R','GigabitEthernet0/'+(direct?1:2),via,direct?'120/1':'120/3');
      assert.deepEqual(snapshots[2*i+j],expected);
    }
  });
});

test('两方向稳定前后的读数由同一轮路由表实验给出，后续更新不改变下一跳',()=>{
  for (const [stage,cut,later] of [['down',[22262,21643],67843],['up',[3,3],56074]]) {
    const sub=data.filter(row=>row[0]===stage);
    assert.equal(sub.at(-1)[1],later);
    assert.ok(sub.every((r,i)=>!i||r[1]>sub[i-1][1]));
    for (const [i,t] of cut.entries()) {
      const spare=['10.0.12.2','10.0.34.1'][i];
      const primary=['10.0.14.2','10.0.14.1'][i];
      assert.ok(sub.some(r=>r[1]===t-1));
      assert.ok(sub.some(r=>r[1]===t));
      for (const row of sub) {
        const expected=stage==='down'?(row[1]<t?null:spare):(row[1]<t?spare:primary);
        assert.equal(row[i+2],expected);
      }
    }
  }
});
