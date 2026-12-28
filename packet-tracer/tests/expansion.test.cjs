'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');

// Read each IOS configuration block independently, ignoring order and spacing.
function read(file) {
  const text=fs.readFileSync(path.join(__dirname,'..',file+'.txt'),'utf8');
  const groups=new Map([['global',[]]]);
  let block='global', ended=false;
  for (const raw of text.split(/\r?\n/)) {
    const line=raw.trim().replace(/\s+/g,' ');
    if (!line || line.startsWith('!')) continue;
    assert.ok(!ended,file+' 的 end 后存在额外命令');
    if (line==='end') { ended=true; continue; }
    if (!/^\s/.test(raw)) {
      block='global';
      if (/^(interface |router |ip dhcp pool )/.test(line)) {
        block=line;
        if (!groups.has(block)) groups.set(block,[]);
        continue;
      }
    }
    groups.get(block).push(line);
  }
  assert.ok(ended,file+' 缺少 end');
  return groups;
}

function value(lines,key) {
  const matches=lines.filter(line=>line.startsWith(key+' '));
  assert.equal(matches.length,1,'要求唯一的 '+key+' 配置');
  return matches[0].slice(key.length+1);
}
const port=n=>'interface GigabitEthernet0/'+n;
function address(config,n) {
  const lines=config.get(port(n));
  assert.ok(lines.includes('no shutdown') && !lines.includes('shutdown'));
  return value(lines,'ip address').split(' ');
}
const base=read('config/R2'), extra=read('expansion/R2-extend');
const r5=read('expansion/R5'), s3=read('expansion/S3');

test('R2 增量仅使用空闲 G0/2，保留主实验出口 MTU 和原 RIP 进程',()=>{
  assert.ok(!base.has(port(2)));
  assert.equal(extra.get('global').length,0);
  assert.deepEqual([...extra.keys()].filter(k=>k!=='global'),[port(2)]);
  assert.equal(value(base.get(port(1)),'ip mtu'),'620');
  assert.deepEqual(address(extra,2),['10.0.25.1','255.255.255.252']);
  assert.deepEqual(address(r5,1),['10.0.25.2','255.255.255.252']);
});

test('R2 与 R5 均通过 RIPv2 交换路由，仅教学楼 LAN 接口静默',()=>{
  for (const [device,uplink] of [[base,2],[r5,1]]) {
    const rip=device.get('router rip');
    assert.equal(value(rip,'version'),'2');
    assert.ok(rip.includes('no auto-summary') && rip.includes('network 10.0.0.0'));
    assert.ok(!rip.includes('passive-interface default'));
    assert.ok(!rip.includes('passive-interface GigabitEthernet0/'+uplink));
  }
  const rip=r5.get('router rip');
  assert.ok(rip.includes('network 192.168.30.0'));
  assert.equal(value(rip,'passive-interface'),'GigabitEthernet0/0');
});

test('教学楼 DHCP 网段、默认网关及保留区与 R5 接口一致，首个候选地址为 .100',()=>{
  const [gateway,mask]=address(r5,0);
  assert.deepEqual([gateway,mask],['192.168.30.1','255.255.255.0']);
  const pool=r5.get('ip dhcp pool CAMPUS-30');
  assert.equal(value(pool,'network'),'192.168.30.0 '+mask);
  assert.equal(value(pool,'default-router'),gateway);
  const [first,last]=value(r5.get('global'),'ip dhcp excluded-address').split(' ');
  assert.equal(first,gateway);
  assert.equal(last,'192.168.30.99');
});

test('新增设备名称独立，S3 沿用默认二层端口配置',()=>{
  assert.equal(value(r5.get('global'),'hostname'),'R5');
  assert.equal(value(s3.get('global'),'hostname'),'S3');
  for (const lines of s3.values()) {
    assert.ok(!lines.some(line=>/^(shutdown$|switchport |vlan |ip address )/.test(line)));
  }
});
