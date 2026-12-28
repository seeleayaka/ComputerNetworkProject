'use strict';
// Run suites in isolated processes so prototype changes never leak across modules.
const {execFileSync}=require('node:child_process');
const fs=require('node:fs');
const path=require('node:path');
const names={run:'基础网络与仿真时钟',ppp:'PPP 链路',routing:'RIP 控制面',header:'IPv4 首部',
  session:'实验复算',analysis:'阶段分析',integration:'模块集成'};
const lines=[];
let total=0;
for (const [file,description] of Object.entries(names)) {
  const output=execFileSync(process.execPath,[path.join(__dirname,file+'.cjs')],{
    encoding:'utf8',stdio:['ignore','pipe','inherit']
  }).replace(/\r\n/g,'\n').trim();
  const count=output.split('\n').filter(line=>line.startsWith('通过 ')).length;
  if (!count) throw new Error(file+' 没有执行检查');
  total+=count;
  lines.push('【'+description+'】',output,'');
  console.log(description+'　'+count+' 项通过');
}
const result=Object.keys(names).length+' 组共 '+total+' 项测试全部通过。';
console.log(result);
if (process.argv.includes('--record')) {
  const dir=path.resolve(__dirname,'../examples');
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,'verification.txt'),[...lines,result,''].join('\n'),'utf8');
}
