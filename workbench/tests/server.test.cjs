'use strict';
const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const fs=require('node:fs/promises');
const path=require('node:path');
const {createServer,runFile}=require('../server.cjs');

// Exercise HTTP and CLI boundaries independently of the simulation implementation.
function simulate(spec) {
  if (spec.bad) throw Error('请检查链路参数');
  if (spec.internal) throw Error('internal path /local/private');
  spec.steps=(spec.steps||0)+1;
  return {name:spec.name,steps:spec.steps};
}
const server=createServer(simulate);
const host='127.0.0.1';
let port,origin;
before(async()=>{
  await new Promise((resolve,reject)=>{
    server.once('error',reject);
    server.listen(0,host,resolve);
  });
  port=server.address().port;
  origin='http://'+host+':'+port;
});
after(async()=>{
  if (server.listening) await new Promise(resolve=>server.close(resolve));
});

function request(url,method='GET',body,headers={}) {
  return new Promise((resolve,reject)=>{
    const req=http.request({host,port,path:url,method,headers,agent:false},res=>{
      const chunks=[];
      res.on('data',c=>chunks.push(c));
      res.on('error',reject);
      res.on('end',()=>resolve({code:res.statusCode,headers:res.headers,body:Buffer.concat(chunks).toString()}));
    });
    req.on('error',reject);
    req.end(body);
  });
}
const post=(body,headers={})=>request('/api/run','POST',body,{'Content-Type':'application/json',...headers});
function error(response,code) {
  assert.equal(response.code,code);
  const data=JSON.parse(response.body);
  assert.deepEqual(Object.keys(data),['error']);
  assert.match(data.error,/[\u4e00-\u9fff]/);
  return data.error;
}

test('仅监听本机，首页跳转到工作台，健康检查返回 JSON',async()=>{
  assert.equal(server.address().address,host);
  const root=await request('/');
  assert.equal(root.code,302);
  assert.equal(root.headers.location,'/workbench/');
  const resp=await request('/api/health');
  assert.equal(resp.code,200);
  assert.equal(resp.headers['cache-control'],'no-store');
  assert.match(resp.headers['content-type'],/application\/json/);
  assert.deepEqual(JSON.parse(resp.body),{ok:true});
});
test('六个内核文件可读，不能访问目录、工具、仓库文件或非白名单脚本',async()=>{
  for (const name of ['wire','ipv4','ppp','kernel','lan','rip']) {
    const resp=await request('/src/'+name+'.js?v=1');
    assert.equal(resp.code,200);
    assert.match(resp.headers['content-type'],/javascript/);
    assert.equal(resp.body,await fs.readFile(path.resolve(__dirname,'../../src',name+'.js'),'utf8'));
  }
  for (const url of ['/src/','/src/app.js','/package.json','/workbench/server.cjs',
    '/workbench/tests/server.test.cjs','/workbench/../src/wire.js','/workbench/%2e%2e/src/wire.js']) {
    error(await request(url),404);
  }
});
test('拒绝非本机 Host、错误端口和跨源请求，代理头不能修改信任范围',async()=>{
  error(await request('/api/health','GET',null,{Host:'untrusted.invalid:'+port}),403);
  error(await request('/api/health','GET',null,{Host:host+':1','X-Forwarded-Host':host+':'+port}),403);
  for (const Origin of ['null','https://'+host+':'+port,'http://untrusted.invalid',origin+'/']) {
    error(await post('{}',{Origin}),403);
  }
});
test('每次运行均解析新工程，中文响应保留模拟结果的原始结构',async()=>{
  for (let i=0;i<2;i++) {
    const resp=await post('{"name":"校园网","steps":2}',{Origin:origin,'Content-Type':'application/json; charset=UTF-8'});
    assert.equal(resp.code,200);
    assert.deepEqual(JSON.parse(resp.body),{name:'校园网',steps:3});
  }
  assert.equal((await post('{}')).code,200);
});
test('方法与内容类型受限，拒绝错误或危险的 JSON 结构',async()=>{
  error(await request('/api/run'),405);
  error(await request('/api/health','POST','{}'),405);
  error(await request('/workbench/index.html','PUT'),405);
  error(await post('{}',{'Content-Type':'text/plain'}),415);
  for (const body of ['', '[', '[]','null','123','{"outer":{"__proto__":{}}}',Buffer.of(0xff,0xfe)]) {
    error(await post(body),400);
  }
});
test('有长度声明及分块传输均受 1 MiB 限制，超限后仍可再次运行',async()=>{
  const body='{}'+' '.repeat(1024*1024);
  error(await post(body,{'Content-Length':Buffer.byteLength(body)}),413);
  error(await post(body,{'Transfer-Encoding':'chunked'}),413);
  assert.equal((await post(body.slice(0,-2))).code,200);
});
test('重复交替提交超长分块和定长工程，客户端始终收到可读的 413',async()=>{
  const payload=Buffer.alloc(1024*1024+65537,32);
  for (let i=0;i<10;i++) {
    const headers=i%2?{'Content-Length':payload.length}:{'Transfer-Encoding':'chunked'};
    assert.match(error(await post(payload,headers),413),/1 MiB/);
  }
  assert.equal((await post('{}')).code,200);
});
test('参数错误返回可读提示，内部异常不输出堆栈和路径',async()=>{
  assert.equal(error(await post('{"bad":true}'),400),'请检查链路参数');
  assert.doesNotMatch(error(await post('{"internal":true}'),400),/private|stack|server\.cjs/);
});
test('命令行文件和 HTTP 共用计算逻辑，支持带 BOM 的相对或绝对路径工程',async t=>{
  const data=Buffer.from('\ufeff{"name":"断链"}');
  const read=[];
  t.mock.method(fs,'stat',async()=>({size:data.length,isFile:()=>true}));
  t.mock.method(fs,'readFile',async file=>{read.push(file);return data;});
  const names=['工程.json',path.resolve('工程.json')];
  for (const filename of names) {
    assert.deepEqual(JSON.parse(await runFile(filename,simulate)),{name:'断链',steps:1});
  }
  await assert.rejects(runFile('server.cjs',simulate),/json/);
  assert.deepEqual(read,names);
});
