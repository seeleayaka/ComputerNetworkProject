'use strict';
const fs=require('node:fs');
const path=require('node:path');
const C=require('./load.cjs');
require('../src/view.js');
require('../src/analysis.js');
const dir=path.resolve(__dirname,'../examples');
fs.mkdirSync(dir,{recursive:true});
function write(name,data) {fs.writeFileSync(path.join(dir,name),data,'utf8');}
function csv(rows) {
  return '\ufeff'+rows.map(r=>r.map(v=>'"'+String(v??'').replaceAll('"','""')+'"').join(',')).join('\r\n')+'\r\n';
}
const scenes=C.compareScenarios();
const base=scenes[1].model;
write('default-log.json',JSON.stringify(base.result()));
write('analysis.csv',C.Analysis.csv(base));
const route=r=>r?(r.metric===16?'不可达':r.peer||r.source)+' / '+r.metric:'无表项';
write('decisions.csv',csv([
  ['事件编号','发送事件','时刻_ms','接收方','发送方','前缀','原路由','通告度量','候选度量','处理后','有效变化','原因'],
  ...base.log.filter(e=>e.kind==='RIP_RX').flatMap(e=>e.decisions.map(d=>[
    e.n,e.tx,e.t,e.node,e.peer,d.prefix,route(d.prev),d.reported,d.candidate,route(d.next),d.changed?'是':'否',d.reason
  ]))
]));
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
  ['事件编号','仿真时刻_ms','设备','类别','事件','IP总长_B','TTL','片偏移','MF','IPv4首部_十六进制',
    '链路协议','链路帧长_B','PPP转义数','FCS_十六进制'],
  ...base.packets()[12].events.map(e=>[e.n,e.t,e.node,e.kind,e.message,e.header?.len,e.header?.ttl,e.header?.off,
    e.header?Number(e.header.mf):null,e.header?.hex,e.medium==='p2p'?'PPP':e.medium==='lan'?'Ethernet II':null,
    e.frameBytes??e.bytes,e.frameEscapes,e.frameFcs||e.fcs])
]));
for (const {name,s} of scenes) console.log([name,s.sent,s.received,s.lost,s.fragments,s.routeMs,s.recoveryMs].join('  '));
