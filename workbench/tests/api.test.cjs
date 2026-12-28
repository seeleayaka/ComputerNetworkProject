'use strict';
const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {once}=require('node:events');
const {spawnSync}=require('node:child_process');
const {loadCore,createServer}=require('../server.cjs');
const C=loadCore(), server=createServer();
const entry=path.resolve(__dirname,'../server.cjs');
const host='127.0.0.1';
let port;

before(async()=>{
  server.listen(0,host);
  await once(server,'listening');
  port=server.address().port;
});
after(async()=>{
  if (server.listening) await new Promise(resolve=>server.close(resolve));
});

function post(text) {
  return new Promise((resolve,reject)=>{
    const req=http.request({host,port,path:'/api/run',method:'POST',agent:false,
      headers:{Origin:'http://'+host+':'+port,'Content-Type':'application/json; charset=utf-8'}},res=>{
      let body='';
      res.setEncoding('utf8');
      res.on('data',s=>{body+=s;});
      res.on('error',reject);
      res.on('end',()=>resolve({status:res.statusCode,body}));
    });
    req.on('error',reject);
    req.end(text);
  });
}

// Use the actual CLI in a fresh process, with an explicit argument vector and no shell.
function cli(text,absolute=false) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'校园网 验收-'));
  const name='主备链路 实验.json',file=path.join(dir,name);
  try {
    fs.writeFileSync(file,text,{encoding:'utf8',flag:'wx'});
    const result=spawnSync(process.execPath,[entry,'--run',absolute?file:name],{
      cwd:dir,encoding:'utf8',windowsHide:true,shell:false,timeout:15000,maxBuffer:16*1024*1024
    });
    if (result.error) throw result.error;
    return result;
  } finally {
    if (fs.existsSync(file)) fs.unlinkSync(file);
    fs.rmdirSync(dir);
  }
}

async function compare(spec,absolute=false) {
  const input=JSON.stringify(spec);
  const direct=C.simulate(spec);
  assert.equal(JSON.stringify(spec),input);
  // Compare every serialized field, including the complete event stream and snapshots.
  const expected=JSON.stringify(direct);
  const httpResult=await post(input);
  const command=cli(absolute?'\ufeff'+input:input,absolute);
  assert.equal(httpResult.status,200);
  assert.equal(command.status,0,command.stderr);
  assert.equal(command.stderr,'');
  assert.ok(httpResult.body===expected,'HTTP 和同进程结果不一致');
  assert.ok(command.stdout===expected+'\n','独立 CLI 和同进程结果不一致');
  return direct;
}

test('标准校园网的 HTTP、中文相对路径 CLI 和同进程仿真逐字节一致',async()=>{
  const run=await compare(C.project());
  const m=run.metrics;
  assert.deepEqual([m.sent,m.received,m.lost,m.pending,m.fragments],[30,28,2,0,30]);
  const first=run.events.find(e=>e.kind==='SPLIT');
  assert.equal(first.node,'R2');
  assert.deepEqual(first.fragments.map(f=>[f.len,f.off,+f.mf]),[[620,0,1],[620,75,1],[300,150,0]]);
});

test('主链路 MTU 调至 900，中文绝对路径含 BOM，三端均从 R1 分片',async()=>{
  const spec=C.project();
  spec.settings.auto=false;
  spec.topology.links.find(l=>l.id==='R1-R4').mtu=900;
  const run=await compare(spec,true);
  assert.equal(run.metrics.received,30);
  assert.equal(run.metrics.fragments,60);
  assert.deepEqual([...new Set(run.events.filter(e=>e.kind==='SPLIT').map(e=>e.node))],['R1']);
  assert.deepEqual(run.metrics.packets[0].path,['PC-A','S1','R1','R4','S2','PC-B']);
});

test('移除主线，在备用段新增 R6 及两条 /30 链路，三端均按新拓扑转发',async()=>{
  const spec=C.project();
  spec.settings.auto=false;
  spec.settings.fault=null;
  spec.topology.nodes.push({id:'R6',type:'router',x:550,y:400});
  spec.topology.links=spec.topology.links.filter(l=>!['R1-R4','R2-R3'].includes(l.id));
  spec.topology.links.push({id:'R2-R6',a:'R2',b:'R6',net:'10.0.26.0',delay:30},
    {id:'R6-R3',a:'R6',b:'R3',net:'10.0.36.0',mtu:800,delay:50});
  const run=await compare(spec,true);
  assert.equal(run.metrics.received,30);
  assert.deepEqual(run.metrics.packets[0].path,['PC-A','S1','R1','R2','R6','R3','R4','S2','PC-B']);
  assert.equal(run.events.find(e=>e.kind==='SPLIT').node,'R6');
});

test('手动断开与恢复按操作时刻执行，回切主路后续报文正常交付',async()=>{
  const spec=C.project();
  spec.settings.auto=false;
  spec.actions=[{t:1300,link:'R1-R4',up:false},{t:7800,link:'R1-R4',up:true}];
  const run=await compare(spec);
  assert.deepEqual(run.events.filter(e=>e.kind==='LINK').map(e=>[e.t,e.node,e.up]),
    [[1300,'R1-R4',false],[7800,'R1-R4',true]]);
  assert.ok(run.metrics.lost>0);
  assert.ok(run.metrics.packets.some(p=>p.path.includes('R2') && p.delivered!==null));
  const last=run.metrics.packets.at(-1);
  assert.ok(last.delivered>7800);
  assert.deepEqual(last.path,['PC-A','S1','R1','R4','S2','PC-B']);
});

test('非法 TTL、MTU、发送次数及断链时间顺序的三端错误提示一致',async()=>{
  for (const change of [s=>{s.settings.ttl=0;},s=>{s.topology.links[2].mtu=67;},
    s=>{s.settings.count=2.5;},s=>{s.settings.up=s.settings.down;}]) {
    const spec=C.project();
    change(spec);
    let error;
    assert.throws(()=>C.simulate(spec),err=>{error=err.message;return /[\u4e00-\u9fff]/.test(error);});
    const input=JSON.stringify(spec),resp=await post(input),command=cli(input);
    assert.equal(resp.status,400);
    assert.deepEqual(JSON.parse(resp.body),{error});
    assert.equal(command.status,1);
    assert.equal(command.stdout,'');
    assert.equal(command.stderr.trim(),error);
  }
  const valid=C.project('lan');
  valid.settings.count=1;
  assert.equal((await compare(valid)).metrics.received,1);
});
