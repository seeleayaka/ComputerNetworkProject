'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');

// Static checks only. No Packet Tracer runtime, cable state or RIP convergence is observed.
const names=['R1','R2','R3','R4'];
const lans={R1:10,R4:20};
const links={14:['R1/1','R4/1'],12:['R1/2','R2/0'],23:['R2/1','R3/1'],34:['R3/0','R4/2']};
const routers=names.map(name=>{
  const text=fs.readFileSync(path.join(__dirname,'../config',name+'.txt'),'utf8');
  const lines=text.split(/\r?\n/).map(s=>s.trim().replace(/\s+/g,' ')).filter(s=>s && !s.startsWith('!'));
  function block(key) {
    const start=lines.indexOf(key);
    assert.notEqual(start,-1,name+' 缺少 '+key);
    const result=[];
    for (const cmd of lines.slice(start+1)) {
      if (/^(interface |router |ip dhcp pool |end$)/.test(cmd)) break;
      result.push(cmd);
    }
    return result;
  }
  return {name,lines,block};
});
const ports=routers.flatMap(({name,lines,block})=>lines.filter(s=>s.startsWith('interface ')).map(key=>{
  const commands=block(key);
  return {label:key.replace('interface GigabitEthernet0',name),commands,
    address:commands.find(s=>s.startsWith('ip address '))?.slice(11)};
}));

test('静态配置 · 四条 /30 互联及两端 /24 网关的端口与布线表相符',()=>{
  const expected={'R1/0':'192.168.10.1 255.255.255.0','R4/0':'192.168.20.1 255.255.255.0'};
  for (const [net,pair] of Object.entries(links)) pair.forEach((p,i)=>{expected[p]='10.0.'+net+'.'+(i+1)+' 255.255.255.252';});
  assert.equal(ports.length,Object.keys(expected).length);
  for (const {label,commands} of ports) {
    assert.ok(commands.includes('no shutdown') && !commands.includes('shutdown'),label);
    assert.deepEqual(commands.filter(s=>s.startsWith('ip address ')),['ip address '+expected[label]],label);
  }
  assert.deepEqual(ports.map(p=>p.label).sort(),Object.keys(expected).sort());
});

test('静态配置 · 四台均启用 RIPv2、关闭自动汇总，仅 LAN 被动，无静态路由捷径',()=>{
  for (const {name,lines,block} of routers) {
    assert.equal(lines[0],'hostname '+name);
    assert.equal(lines.at(-1),'end');
    assert.deepEqual(lines.filter(s=>/^(router |ip route |ip default-network )/.test(s)),['router rip'],name);
    const expected=['version 2','no auto-summary','network 10.0.0.0'];
    if (lans[name]) expected.push('network 192.168.'+lans[name]+'.0','passive-interface GigabitEthernet0/0');
    assert.deepEqual(block('router rip').sort(),expected.sort(),name);
  }
});

test('静态配置 · 根据接口网段推算最短路径，移除主链后只能经 R2、R3',()=>{
  const edges=[];
  for (const a of ports) for (const b of ports) {
    if (a===b || !a.address.startsWith('10.0.')) continue;
    const net=a.address.split('.')[2];
    if (b.address.startsWith('10.0.'+net+'.')) edges.push([a.label.slice(0,2),b.label.slice(0,2),net]);
  }
  function shortest(skip) {
    const queue=[['R1']];
    while (queue.length) {
      const route=queue.shift();
      if (route.at(-1)==='R4') return route;
      for (const [a,b,net] of edges) {
        if (net!==skip && a===route.at(-1) && !route.includes(b)) queue.push([...route,b]);
      }
    }
  }
  assert.deepEqual(shortest(),['R1','R4']);
  assert.deepEqual(shortest('14'),['R1','R2','R3','R4']);
});

test('静态配置 · 仅 R2 发往 R3 的出口修改 IP MTU 为 620',()=>{
  const overrides=ports.flatMap(p=>p.commands.filter(s=>/^(ip )?mtu /.test(s)).map(s=>[p.label,s]));
  assert.deepEqual(overrides,[['R2/1','ip mtu 620']]);
});

test('静态配置 · 两端 DHCP 地址池均排除网关和手动配置的 .10',()=>{
  for (const {name,lines,block} of routers.filter(r=>lans[r.name])) {
    const net='192.168.'+lans[name]+'.';
    const pool=block('ip dhcp pool CAMPUS-'+lans[name]);
    assert.ok(pool.includes('network '+net+'0 255.255.255.0') && pool.includes('default-router '+net+'1'));
    assert.ok(lines.includes('ip dhcp excluded-address '+net+'1 '+net+'99'),name+' 需要保留 .1 至 .99');
  }
});
