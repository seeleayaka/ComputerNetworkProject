'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {compareScenarios}=require('./load.cjs');
const dir=path.resolve(__dirname,'../examples');
fs.mkdirSync(dir,{recursive:true});
function write(name,data) {fs.writeFileSync(path.join(dir,name),data,'utf8');}
function csv(rows) {
  return '\ufeff'+rows.map(r=>r.map(v=>'"'+String(v??'').replaceAll('"','""')+'"').join(',')).join('\r\n')+'\r\n';
}
const scenes=compareScenarios();
const base=scenes[1].model;
write('default-log.json',JSON.stringify(base.result()));
write('comparison.csv',csv([
  ['实验','发送原报','交付原报','丢失原报','丢失序号','待决','经备用原报','发生分片的原报','生成分片','R1选路耗时_ms','恢复首包耗时_ms','备用首包序号','最长漏收估算_ms','主路回切_ms','稳定性已确认'],
  ...scenes.map(({name,s})=>[name,s.sent,s.received,s.lost,s.lossIds.join(' '),s.pending,s.viaBackup,
    s.fragmented,s.fragments,s.routeMs,s.recoveryMs,s.backupSeq,s.slotMs,s.revertMs,s.stable?'是':s.down===null?'不适用':'否'])
]));
write('packets.csv',csv([
  ['原报序号','发送_ms','完整交付_ms','时延_ms','最后TTL','创建分片数','逐跳发送记录_按首片','丢弃原因','ICMP类型与代码'],
  ...base.packets().map(p=>[p.seq,p.sent,p.delivered,p.delivered===null?null:p.delivered-p.sent,
    p.ttl,p.parts,p.path.join(' → '),p.reason,p.icmp?'ICMP '+p.icmp:''])
]));
write('packet-13.csv',csv([
  ['事件编号','仿真时刻_ms','设备','类别','事件','IP总长_B','TTL','片偏移','MF','IPv4首部_十六进制'],
  ...base.packets()[12].events.map(e=>[e.n,e.t,e.node,e.kind,e.message,e.header?.len,e.header?.ttl,e.header?.off,
    e.header?Number(e.header.mf):null,e.header?.hex])
]));
for (const {name,s} of scenes) console.log([name,s.sent,s.received,s.lost,s.fragments,s.routeMs,s.recoveryMs].join('  '));
