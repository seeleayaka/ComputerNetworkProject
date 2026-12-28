'use strict';
// End-to-end checks use the visible controls and exported files, not private UI objects.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {once}=require('node:events');
const {chromium}=require('playwright');
const {createServer,loadCore}=require('../server.cjs');
const C=loadCore();
const root=path.resolve(__dirname,'../..');
const file=path.resolve(process.env.WB_ENTRY||path.join(root,'workbench/index.html'));
require('../charts.js');
const base=C.simulate(C.project());
const normalize=v=>JSON.parse(JSON.stringify(v));
const short=s=>s.replace(/\s+/g,' ').trim();
const expected=(sent,received,lost,parts)=>'发送 '+sent+' 接收 '+received+' 丢失 '+lost+' 分片 '+parts;

async function check(browser,url,deep=false) {
  const viaHttp=url.startsWith('http:');
  const ctx=await browser.newContext({viewport:{width:1366,height:768},offline:!viaHttp,acceptDownloads:true});
  const p=await ctx.newPage();
  const q=s=>p.locator(s);
  const click=async s=>q(s).first().click();
  const value=async (s,v)=>{await q(s).fill(String(v));await q(s).press('Tab');await ready();};
  const ready=()=>p.waitForFunction(()=>!document.body.classList.contains('busy') &&
    ['离线仿真内核','Node.js 本机后端'].includes(document.getElementById('engine').textContent));
  const contains=async(s,v)=>assert.ok(short(await q(s).first().innerText()).includes(v),s+' 缺少 '+v+'。实际为 '+short(await q(s).first().innerText()).slice(0,500));
  const verify=async(...values)=>{await ready();await click('#complete');await contains('#sums',expected(...values));};
  const template=async name=>{await click('#file');await click('#menu [data-do="'+name+'"]');await ready();};
  const download=async name=>{
    if (name==='trace') await click('#file');
    const [d]=await Promise.all([p.waitForEvent('download'),click(name==='figure'?'#figure':'[data-do="'+name+'"]')]);
    const data=await fs.readFile(await d.path(),'utf8');await d.delete();return data;
  };
  const upload=async obj=>{
    await q('#upload').setInputFiles({name:'experiment.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(obj))});
  };
  const center=async id=>q('#devices [data-object="'+id+'"]').evaluate(el=>{
    const {x,y}=new DOMPoint(0,0).matrixTransform(el.getScreenCTM());return {x,y};
  });
  const pick=async id=>{const {x,y}=await center(id);await p.mouse.click(x,y);};
  const place=async(type,x,y,drag=false)=>{
    const loc=q('[data-tool="'+type+'"]'),scene=q('#scene'),pt=await scene.evaluate((el,[x,y])=>{
      const p=new DOMPoint(x,y).matrixTransform(el.getScreenCTM());
      const r=el.getBoundingClientRect();return {x:p.x-r.left,y:p.y-r.top};
    },[x,y]);
    if (drag) await loc.dragTo(scene,{targetPosition:pt});
    else {await loc.click();await scene.click({position:pt});}
    await ready();
  };
  const link=async(a,b)=>{
    await click('[data-tool=wire]');await pick(a);await pick(b);await ready();
  };
  const errors=[],blocked=[],requests=[];
  ctx.on('page',pg=>pg.on('pageerror',e=>errors.push(e.message)));
  p.on('pageerror',e=>errors.push(e.message));
  await ctx.route('**/*',route=>{
    const req=route.request(),u=new URL(req.url());
    if (u.protocol==='file:'||u.protocol==='blob:'||u.protocol==='data:'||viaHttp && u.origin===new URL(url).origin) {
      if (req.method()==='POST') requests.push(u.pathname);
      return route.continue();
    }
    blocked.push(u.href.slice(0,120));return route.abort();
  });
  p.setDefaultTimeout(5500);
  try {
    await p.goto(url);await ready();
    await contains('#engine',viaHttp?'Node.js 本机后端':'离线仿真内核');
    assert.equal(await q('#devices .node').count(),8);
    await contains('#sums',expected(2,1,0,0));
    await contains('#properties','10.0.14.2');
    assert.equal(await q('#mtu').inputValue(),'620');
    await click('[data-jump=down]');
    await contains('#clock','5.000 s');
    await contains('#logbox','16 失效');
    assert.equal(await q('#wires .down').count(),1);
    await click('[data-jump=split]');
    await contains('#clock','6.529 s');
    assert.equal(await q('[data-flight]').count(),3);
    await q('[data-flight]').nth(1).click();
    await contains('#calc','600 ÷ 8 = 75');
    assert.equal(await q('#calc tbody tr').count(),3);
    await click('#calc [data-focus=frames]');await contains('#calc','632 B × 8 / 256 kb/s');
    await contains('#calc','FCS 0x8E0F');
    await click('#calc [data-frame="238"]');await contains('#calc','源 MAC');
    await click('#calc [data-frame="245"]');await contains('#calc','实际发送前排队 20 ms');
    await click('#calc [data-frameip]');await contains('#calc','0xBAC4');
    await click('[data-math=layout]');
    await contains('.ipbits','片偏移 75');
    await click('[data-math=trial]');await contains('#calc','0xBBC4');
    await contains('#calc','原校验值已失效');
    await click('[data-math=trial]');await click('[data-math=layout]');
    await click('[data-math=next]');await contains('#calc','6 / 10');
    await click('#calc [data-focus=split]');
    for (const t of ['6.726','6.746','6.750']) {
      await click('#calc [data-receive]');await contains('#clock',t);
    }
    await contains('#calc','已完成重组');await contains('#calc','恢复为 1500 B');
    await click('#calc [data-focus=rip]');await contains('#calc','min(16, 3 + 1) = 4');
    await contains('#calc','UDP 520 → 520');
    await click('[data-log=rip]');await contains('#logbox','6.053');
    await click('#calc [data-focus=subnet]');await contains('#calc','192.168.10.0 ≠ 192.168.20.0');
    await click('[data-jump=up]');await contains('#properties','10.0.14.2');
    await verify(30,28,2,30);
    await click('[data-view=plots]');await contains('#plots','1053 ms');await contains('#plots','1500 ms');
    const svg=await download('figure');
    assert.equal(svg,C.plotFigure(base));
    assert.equal(await q('#plots .graph').count(),3);
    assert.equal(await q('#plots .graph').last().locator('[data-seq]').count(),30);
    const trace=JSON.parse(await download('trace'));
    assert.deepEqual(trace,normalize(base));
    assert.equal(await download('csv'),C.packetCsv(base.metrics));
    const saved=JSON.parse(await download('save'));
    assert.deepEqual(saved,normalize(base.spec));assert.equal(saved.events,undefined);
    const [guide]=await Promise.all([p.waitForEvent('popup'),click('#design')]);
    await guide.waitForLoadState('domcontentloaded');
    assert.equal(await guide.locator('section').count(),10);
    assert.ok(await guide.locator('details').count()>=25);
    await guide.locator('nav a[href="#rip"]').click();
    await guide.locator('#rip summary').first().click();
    assert.match(await guide.locator('#rip details[open] pre').first().innerText(),/function rip\(/);
    await guide.locator('#all').click();
    assert.equal(await guide.locator('details:not([open])').count(),0);
    await guide.close();
    await click('[data-view=topo]');await value('#mtu',1500);await verify(30,28,2,0);
    assert.ok(await q('[data-jump=split]').isDisabled());
    await click('#ribbon [data-do=undo]');await verify(30,28,2,30);
    await q('#df').check();await verify(30,18,12,0);
    await click('[data-log=packets]');await click('#logbox tr[data-seq="13"]');
    await click('#calc [data-focus=split]');await contains('#calc','ICMP 3/4');
    await q('#df').uncheck();await ready();
    await q('#left summary').last().click();
    await q('#rip').uncheck();await verify(30,0,30,0);
    await q('#rip').check();await ready();
    await q('#lose').check();await verify(30,27,3,30);
    await q('#lose').uncheck();await ready();
    await template('lan');await verify(30,30,0,0);
    await q('#filter').selectOption('lan');await contains('#logbox','ARP');
    await template('teaching');assert.equal(await q('#devices .node').count(),11);
    await q('#source').selectOption('PC-C');await ready();
    assert.equal(await q('#source').inputValue(),'PC-C');
    await upload({...saved,metrics:{sent:9999},events:[{kind:'DROP'}]});
    await p.waitForFunction(()=>document.getElementById('toast').textContent.includes('已从工程输入'));
    await verify(30,28,2,30);
    await upload({version:-1});await p.waitForFunction(()=>document.getElementById('toast').textContent.includes('版本 1'));
    await contains('#sums',expected(30,28,2,30));
    if (deep) {
      await template('campus');
      await click('#reset');await contains('#sums',expected(0,0,0,0));
      await click('#step');assert.notEqual(await q('#clock').innerText(),'0.000 s');
      await click('#prev');await contains('#clock','0.000 s');
      await q('#speed').selectOption('2');await click('#one');
      await p.waitForFunction(()=>document.getElementById('state').textContent==='已暂停');
      await contains('#clock','0.600 s');await contains('#sums',expected(1,1,0,0));
      await click('[data-jump=normal]');await click('#toggle');await ready();
      await contains('#toggle','恢复链路');assert.equal(await q('#auto').isChecked(),false);
      await click('#step');await click('#toggle');await ready();await contains('#toggle','断开链路');
      const manual=JSON.parse(await download('save'));
      assert.deepEqual(manual.actions.map(a=>a.up),[false,true]);assert.ok(manual.actions[0].t<manual.actions[1].t);
      await template('campus');
      const old=await center('S1');
      await p.mouse.move(old.x,old.y);await p.mouse.down();
      await p.mouse.move(old.x+15,old.y+75,{steps:8});await p.mouse.up();
      assert.ok((await center('S1')).y-old.y>60);
      assert.deepEqual(JSON.parse(await download('trace')).events,normalize(base.events));
      await p.keyboard.press('Control+z');await ready();
      assert.ok(Math.abs((await center('S1')).y-old.y)<1);
      const host=await center('PC-A');
      await p.mouse.dblclick(host.x,host.y);await q('#edit-bits').fill('16');
      await click('#properties-form .primary');await ready();await verify(30,0,30,0);
      await contains('#logbox','ARP');
      await template('blank');assert.equal(await q('#devices .node').count(),0);
      await place('host',95,180,true);await place('switch',252,180);await place('router',412,180);
      await place('router',585,180);await place('switch',740,180);await place('host',905,180);
      assert.equal(await q('#devices .node').count(),6);
      await link('PC-1','S1');await link('S1','R1');await link('R1','R2');
      await link('R2','S2');await link('S2','PC-2');await verify(30,30,0,0);
      await value('#mtu',620);await verify(30,30,0,90);
      const dynamic=JSON.parse(await download('trace'));
      assert.deepEqual(dynamic.metrics.packets[0].path,['PC-1','S1','R1','R2','S2','PC-2']);
      assert.ok(dynamic.events.some(e=>e.kind==='SPLIT' && e.node==='R1'));
      for (const id of ['R2','S2','PC-2']) {
        await pick(id);await click('[data-do=remove]');await ready();
        assert.equal(await q('#devices [data-object="'+id+'"]').count(),0);
        await click('#ribbon [data-do=undo]');await ready();
        assert.equal(await q('#devices .node').count(),6);
      }
      await verify(30,30,0,90);
      const refragment=C.project();
      refragment.topology.links[2].up=false;
      refragment.settings.auto=false;
      refragment.topology.links[4].mtu=820;refragment.topology.links[5].mtu=300;
      await upload(refragment);await p.waitForFunction(()=>document.getElementById('toast').textContent.includes('已从工程输入'));
      await click('#complete');await click('[data-log=packets]');await click('#logbox tr[data-seq="1"]');
      assert.equal(await q('#cut option').count(),3);
      await q('#cut').selectOption({index:2});
      await contains('#calc','输入偏移 100');await contains('#calc','已缓存');
      await template('campus');await click('#reset');await click('#control');
      assert.ok(await q('[data-proto=RIP]').count()>0);
      await click('#control');
      await p.setViewportSize({width:1024,height:720});
      await click('[data-jump=split]');assert.equal(await q('[data-flight]').count(),3);
      await p.setViewportSize({width:390,height:820});
      await click('#leftbtn');await q('#source').waitFor({state:'visible'});
      assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      await click('#rightbtn');await q('#properties').waitFor({state:'visible'});
      assert.ok(await q('#left').isHidden());
    }
    await p.setViewportSize({width:1366,height:768});
    await click('#classOpen');await contains('#clTitle','RIP 路由学习');
    await contains('#clPicture','尚未学习');
    await click('[data-stage="6"]');await contains('#clPicture','3 + 1 = 4');
    await click('[data-slow="6"]');
    assert.ok(await q('#clDetail').evaluate(el=>el.indeterminate));
    await click('#clDetail');
    await click('[data-stage="13"]');await contains('#clPicture','PC-B');
    await q('[data-param=reverse]').selectOption('1');
    await click('[data-stage="13"]');await contains('#clDesc','PC-A 收到');
    await click('[data-lab="7"]');await q('[data-param=lose]').selectOption('1');
    await click('#clList .cl-item:last-child button');await contains('#clStep','重组超时');
    await click('[data-lab="8"]');await q('[data-param=rate]').selectOption({label:'4'});
    await click('#clList .cl-item:last-child button');await contains('#clPicture','丢弃 0');
    await click('[data-lab="9"]');await click('[data-time="6994"]');
    await click('#duClose');await click('#clExit');
    assert.deepEqual(blocked,[]);assert.deepEqual(errors,[]);
    if (viaHttp) assert.ok(requests.length>=10 && requests.every(u=>u==='/api/run'));
    else assert.equal(requests.length,0);
    console.log((viaHttp?'独立后端':'离线 '+path.basename(file))+' 通过，核对完整事件、导出与导读'+(deep?'，空白建网与拖放通过。':'。'));
  } catch (err) {
    console.error('浏览器反馈',errors,blocked,await q('#toast').textContent().catch(()=>''));throw err;
  } finally {await ctx.close();}
}
async function main() {
  await fs.access(file);
  const browser=await chromium.launch({channel:process.env.WB_BROWSER||'msedge',headless:true});
  try {
    await check(browser,pathToFileURL(file).href,true);
    const server=createServer();
    try {
      server.listen(0,'127.0.0.1');await once(server,'listening');
      await check(browser,'http://127.0.0.1:'+server.address().port+'/workbench/');
    } finally {server.closeAllConnections();server.close();}
  } finally {await browser.close();}
}
main().catch(e=>{console.error((e.stack||e.message).slice(0,1500));process.exitCode=1;});
