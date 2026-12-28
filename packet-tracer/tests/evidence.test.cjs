'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const frames=require('../companion/frames.js');

const read=name=>fs.readFileSync(path.join(__dirname,'..',name),'utf8')
  .replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n');
function csv(name,header) {
  const [first,...lines]=read('evidence/'+name+'.csv').trim().split('\n');
  assert.equal(first,header,name+' 表头');
  return lines.map(line=>{
    const values=line.split(',');
    assert.equal(values.length,header.split(',').length,line);
    return values;
  });
}
function ms(seconds) {
  assert.match(seconds,/^\d+(?:\.\d{1,3}0*)?$/);
  const [whole,fraction='']=seconds.split('.');
  return Number(whole)*1000+Number(fraction.padEnd(3,'0').slice(0,3));
}
const events=csv('events','stage,time_s,last_device,at_device')
  .map(([stage,t,from,to])=>[stage,ms(t),from,to]);
const routes=csv('routes','stage,router,type,network,port,next_hop,metric');
const sandbox={window:{}};
vm.runInNewContext(read('companion/traces.js'),sandbox,{timeout:1000});
const traces=structuredClone(sandbox.window.PTTraces);
const stages=['normal','backup','recovered'];
const direct=['PC-A','S1','R1','R4','S2','PC-B'];
const detour=['PC-A','S1','R1','R2','R3','R4','S2','PC-B'];
const probe=stage=>events.filter(e=>e[0]===stage).map(e=>e.slice(1));

test('三段回放逐行对应事件与路由 CSV，保留同毫秒的多条事件',()=>{
  assert.deepEqual(traces.map(t=>t.stage),stages);
  assert.deepEqual(traces.flatMap(t=>t.events.map(e=>[t.stage,...e])),events);
  assert.deepEqual(traces.map(t=>[t.stage,'R1',...t.route]),routes);
  for (const stage of stages) {
    const route=routes.find(r=>r[0]===stage);
    const via=stage==='backup';
    assert.deepEqual(route,[stage,'R1','R','192.168.20.0/24',
      via?'GigabitEthernet0/2':'GigabitEthernet0/1',via?'10.0.12.2':'10.0.14.2',via?'120/3':'120/1']);
  }
});

test('每次探测独立从零计时，RIP 下一跳与实际逐跳路径、回程和相对时刻对应',()=>{
  for (const stage of stages) {
    const rows=probe(stage),backup=stage==='backup',nodes=backup?detour:direct;
    const local=rows.filter(e=>e[1]==='--');
    // Local R2 events are not independent packets arriving from a neighbor.
    assert.deepEqual(local,[[0,'--','PC-A'],...(backup?[3,3,4,5].map(t=>[t,'--','R2']):[])]);
    assert.ok(rows.every(([t],i)=>i===0 || t>=rows[i-1][0]));
    const hops=nodes.indexOf('R4')-nodes.indexOf('R1');
    assert.equal(routes.find(r=>r[0]===stage)[6],'120/'+hops);
    const expected=[];
    const edges=nodes.length-1;
    for (let i=0;i<edges;i++) {
      const copies=backup && i>=nodes.indexOf('R2')?3:1;
      for (let f=0;f<copies;f++) expected.push([i+1+f,nodes[i],nodes[i+1]]);
    }
    const complete=edges+(backup?2:0);
    for (let i=edges;i>0;i--) expected.push([complete+edges-i+1,nodes[i],nodes[i-1]]);
    assert.deepEqual(rows.filter(e=>e[1]!=='--'),expected.sort((a,b)=>a[0]-b[0]),stage);
    assert.deepEqual(rows.at(-1),[backup?16:10,'S1','PC-A']);
  }
});

// Extract the protocol blocks by device and clock, ignoring prose and ICMP's second ID.
const md=read('evidence/pdu.md');
const pdus=[];
for (const block of md.matchAll(/^\s*\x60{3}[^\n]*\n([\s\S]*?)^\s*\x60{3}\s*$/gm)) {
  const text=block[1];
  if (!/^\s*VER\s*:/im.test(text)) continue;
  const heading=md.slice(0,block.index).split('\n').findLast(line=>/^#{1,6}\s/.test(line));
  assert.ok(heading,'PDU 缺少设备标题');
  const node=heading.match(/\b(PC-A|R2|R3)\b/i)?.[1];
  const stamp=heading.match(/(\d+(?:\.\d+)?)\s*s\b/i)?.[1];
  const pairs=[...text.matchAll(/^[ \t]*([A-Z][A-Z ]*?)\s*:\s*(\S+)/gmi)]
    .map(([,key,value])=>[key.toUpperCase(),value]);
  const start=pairs.findIndex(([k])=>k==='VER');
  const end=pairs.findIndex(([k])=>k==='DST IP')+1;
  assert.ok(start>0 && end>start,heading);
  const eth=Object.fromEntries(pairs.slice(0,start));
  const ip=Object.fromEntries(pairs.slice(start,end));
  const icmp=Object.fromEntries(pairs.slice(end));
  assert.equal(Number(eth.TYPE),0x0800);
  pdus.push({node,t:stamp?ms(stamp):null,icmp,src:ip['SRC IP'],dst:ip['DST IP'],
    version:Number(ip.VER),ihl:Number(ip.IHL),total:Number(ip.TL),id:Number(ip.ID),
    flags:Number(ip.FLAGS),offsetBytes:Number(ip['FRAG OFFSET']),ttl:Number(ip.TTL),proto:Number(ip.PRO)});
}
const outgoing=pdus.find(p=>p.node==='PC-A');
const ingress=pdus.find(p=>p.node==='R2');
const pieces=pdus.filter(p=>p.node==='R3').sort((a,b)=>a.t-b.t);

test('独立主链与备用探测的 IPv4 标识和 ICMP 标识分别取值，入站时间对应真实设备',()=>{
  assert.deepEqual(pdus.map(p=>p.node).sort(),['PC-A','R2','R3','R3','R3']);
  for (const p of pdus) {
    assert.deepEqual([p.version,p.ihl,p.proto,p.src,p.dst],[4,5,1,'192.168.10.10','192.168.20.10']);
  }
  for (const [p,id,ttl,echoId,seq] of [[outgoing,4,32,5,4],[ingress,8,31,9,8]]) {
    assert.deepEqual([p.total,p.id,p.flags,p.offsetBytes,p.ttl],[1500,id,0,0,ttl]);
    assert.deepEqual([+p.icmp.TYPE,+p.icmp.CODE,+p.icmp.ID,+p.icmp['SEQ NUMBER']],[8,0,echoId,seq]);
  }
  const arrivals=(from,to)=>probe('backup').filter(e=>e[1]===from && e[2]===to).map(e=>e[0]);
  assert.deepEqual(arrivals('R1','R2'),[ingress.t]);
  assert.deepEqual(arrivals('R2','R3'),pieces.map(p=>p.t));
  assert.deepEqual(pieces.map(p=>p.t),[4,5,6]);
});

test('R3 三片保持 ID，TTL 仅递减一次，偏移字节换算为 8 字节单位，MF 锁定末片',()=>{
  assert.deepEqual(pieces.map(p=>p.total),[620,620,300]);
  assert.deepEqual(pieces.map(p=>p.flags),[1,1,0]);
  assert.deepEqual(pieces.map(p=>p.offsetBytes),[0,600,1200]);
  assert.deepEqual(pieces.map(p=>p.offsetBytes/8),[0,75,150]);
  let covered=0;
  for (const [i,p] of pieces.entries()) {
    assert.equal(p.id,ingress.id);
    assert.equal(p.ttl,ingress.ttl-1);
    assert.equal(p.flags&6,0);
    assert.equal(Boolean(p.flags&1),i<pieces.length-1);
    assert.equal(p.offsetBytes,covered);
    const payload=p.total-p.ihl*4;
    if (p.flags&1) assert.equal(payload%8,0);
    covered+=payload;
  }
  assert.equal(covered,ingress.total-ingress.ihl*4);
});

test('合成器按 R2 出口参数生成的 IPv4 字节与 R3 入站字段逐一相符',()=>{
  // Compare only observed IP fields. Neither the synthetic ICMP payload nor checksum is a capture.
  const {original,fragments,blocked}=frames.create({src:ingress.src,dst:ingress.dst,
    total:ingress.total,mtu:620,ttl:ingress.ttl-1,id:ingress.id,df:Boolean(ingress.flags&2)});
  assert.equal(blocked,false);
  assert.equal(fragments.length,pieces.length);
  for (const [i,f] of fragments.entries()) {
    const p=pieces[i],b=Buffer.from(f.bytes);
    const word=b.readUInt16BE(6);
    assert.deepEqual([b[0]>>>4,b[0]&15,b.readUInt16BE(2),b.readUInt16BE(4),b[8],b[9]],
      [p.version,p.ihl,p.total,p.id,p.ttl,p.proto]);
    assert.equal(b.subarray(12,16).join('.'),p.src);
    assert.equal(b.subarray(16,20).join('.'),p.dst);
    assert.equal(word>>>13,p.flags);
    assert.equal((word&0x1fff)*8,p.offsetBytes);
    assert.deepEqual([f.total,f.offset,f.mf],[p.total,p.offsetBytes/8,Boolean(p.flags&1)]);
  }
  assert.ok(frames.verify(fragments,original));
  assert.equal(frames.verify(fragments.slice(1),original),false);
});
