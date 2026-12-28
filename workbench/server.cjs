'use strict';
const http=require('node:http');
const fs=require('node:fs/promises');
const path=require('node:path');
const {spawn}=require('node:child_process');

const HOST='127.0.0.1', PORT=8791, LIMIT=1024*1024;
const HOME='http://'+HOST+':'+PORT+'/';
const base=['wire','ipv4','ppp','kernel','lan','rip'];
const engine=['network','metrics','model'];
const files=new Map();
for (const name of base) files.set('/src/'+name+'.js',path.resolve(__dirname,'../src',name+'.js'));
for (const name of ['index.html','ui.css','ui.js','classroom.css','lessons.js','classroom.js','tour.js','canvas.js','inspect.js','charts.js','design.html',
  ...engine.map(n=>n+'.js')]) files.set('/workbench/'+name,path.resolve(__dirname,name));
const types={'.js':'text/javascript','.css':'text/css','.html':'text/html'};

function loadCore() {
  for (const name of base) require('../src/'+name+'.js');
  for (const name of engine) require('./'+name+'.js');
  return globalThis.Campus;
}
function simulator() {
  const core=loadCore();
  if (typeof core.simulate!=='function') throw Error('未找到仿真入口，请检查工作台文件是否完整');
  return spec=>core.simulate(spec);
}
function tooLarge() {
  return Object.assign(Error('工程 JSON 不能超过 1 MiB'),{code:'INPUT_TOO_LARGE'});
}
async function run(bytes,simulate) {
  if (bytes.length>LIMIT) throw tooLarge();
  let spec;
  try {
    const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
    spec=JSON.parse(text,(key,value)=>{
      if (key==='__proto__' || key==='constructor' || key==='prototype') throw Error();
      return value;
    });
  } catch {
    throw Error('请提供有效的 UTF-8 JSON 工程');
  }
  if (!spec || typeof spec!=='object' || Array.isArray(spec)) throw Error('工程必须是 JSON 对象');
  const result=await simulate(spec);
  if (!result || typeof result!=='object') throw Error('仿真未返回结果');
  return JSON.stringify(result);
}
async function runFile(filename,simulate) {
  if (path.extname(filename).toLowerCase()!=='.json') throw Error('请指定 .json 工程文件');
  const stat=await fs.stat(filename);
  if (!stat.isFile()) throw Error('需要普通 JSON 文件');
  if (stat.size>LIMIT) throw tooLarge();
  return run(await fs.readFile(filename),simulate);
}

// Compare the literal request authority with the socket. Do not trust proxy headers.
function allowed(req) {
  const {localAddress,remoteAddress,localPort}=req.socket;
  const authority=HOST+':'+localPort;
  const {host,origin}=req.headersDistinct;
  return localAddress===HOST && remoteAddress===HOST && host?.length===1 && host[0]===authority &&
    (!origin || (origin.length===1 && origin[0]==='http://'+authority));
}
async function readBody(req) {
  const chunks=[];
  let size=0,oversized=Number(req.headers['content-length'])>LIMIT;
  // Drain the upload without retaining excess bytes. Closing a Windows socket while
  // the peer is still writing can reset the connection before the 413 is received.
  for await (const chunk of req) {
    size+=chunk.length;
    if (size>LIMIT) oversized=true;
    if (!oversized) chunks.push(chunk);
  }
  if (oversized) throw tooLarge();
  return Buffer.concat(chunks,size);
}
function reason(err) {
  return err instanceof Error && /[\u4e00-\u9fff]/.test(err.message) && !err.syscall ?
    err.message.slice(0,300) : '无法完成仿真，请检查工程参数';
}
function createServer(simulate=simulator()) {
  return http.createServer({headersTimeout:10000,requestTimeout:15000},async(req,res)=>{
    function send(status,body,type='application/json',extra={}) {
      res.writeHead(status,{'Content-Type':type+'; charset=utf-8','Cache-Control':'no-store',
        'X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin',
        'X-Frame-Options':'DENY','Referrer-Policy':'no-referrer',...extra});
      res.end(body);
    }
    function reject(status,error,extra={}) {
      if (!req.complete) {
        res.setHeader('Connection','close');
        req.resume();
      }
      send(status,JSON.stringify({error}),'application/json',extra);
    }
    if (!allowed(req)) return reject(403,'仅允许从本机工作台访问');
    const url=req.url.split('?',1)[0];
    if (url==='/api/run') {
      if (req.method!=='POST') return reject(405,'仿真接口仅接受 POST',{Allow:'POST'});
      if (!/^application\/json(?:\s*;\s*charset\s*=\s*"?utf-8"?)?$/i.test(req.headers['content-type']||'')) {
        return reject(415,'请使用 application/json 提交工程');
      }
      try {
        send(200,await run(await readBody(req),simulate));
      } catch (err) {
        if (!res.destroyed) reject(err?.code==='INPUT_TOO_LARGE'?413:400,reason(err));
      }
      return;
    }
    if (req.method!=='GET') return reject(405,'此地址仅接受 GET',{Allow:'GET'});
    if (url==='/api/health') return send(200,'{"ok":true}');
    if (url==='/' || url==='/workbench') return send(302,'','text/plain',{Location:'/workbench/'});
    // Resolve only fixed names from the table, never a path supplied by the caller.
    const file=files.get(url==='/workbench/'?'/workbench/index.html':url);
    if (!file) return reject(404,'未找到资源');
    try {
      const folder=await fs.lstat(path.dirname(file));
      if (!folder.isDirectory() || !(await fs.lstat(file)).isFile()) return reject(404,'未找到资源');
      send(200,await fs.readFile(file),types[path.extname(file)]);
    } catch {
      reject(404,'工作台文件缺失，请检查解压目录');
    }
  });
}

function openBrowser() {
  const exe=process.platform==='win32'?path.join(process.env.SystemRoot||'C:\\Windows','explorer.exe'):
    process.platform==='darwin'?'/usr/bin/open':'/usr/bin/xdg-open';
  const browser=spawn(exe,[HOME],{stdio:'ignore',windowsHide:true,shell:false});
  browser.once('error',()=>console.error('无法自动打开浏览器，请访问 '+HOME));
  browser.unref();
}
async function main(args) {
  if (args.length===2 && args[0]==='--run') {
    process.stdout.write(await runFile(args[1],simulator())+'\n');
    return;
  }
  if (args.length && !(args.length===1 && args[0]==='--open')) {
    throw Error('用法为 node server.cjs [--open] 或 node server.cjs --run 工程.json');
  }
  const server=createServer();
  server.on('error',err=>{
    console.error(err.code==='EADDRINUSE'?'本机 8791 端口已占用，请先关闭已有服务':'无法启动本机仿真服务');
    process.exitCode=1;
  });
  server.listen(PORT,HOST,()=>{
    console.log('仿真后端已启动，浏览器访问 '+HOME+'，按 Ctrl+C 停止。');
    if (args[0]==='--open') openBrowser();
  });
}
module.exports={loadCore,createServer,runFile};
if (require.main===module) main(process.argv.slice(2)).catch(err=>{
  console.error(err?.code==='MODULE_NOT_FOUND'?'缺少仿真模块，请完整解压工程':
    err?.syscall?'无法读取工程，请检查文件位置和访问权限':reason(err));
  process.exitCode=1;
});
