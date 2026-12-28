'use strict';
// Optional offline browser integration checks. No web server is required.
const {chromium}=require('playwright');
const path=require('node:path');
const fs=require('node:fs');
const {pathToFileURL}=require('node:url');
const assert=require('node:assert/strict');

const html=process.env.CAMPUS_HTML?path.resolve(process.env.CAMPUS_HTML):path.join(__dirname,'..','index.html');
const out=process.env.CAMPUS_SCREENSHOTS;
const channel=process.env.CAMPUS_CHANNEL||'msedge';
const widths=[[1366,768],[1280,720],[1920,1080],[1024,768],[390,844],[320,630]];
if (out) fs.mkdirSync(out,{recursive:true});

async function verify(browser,width,height) {
  const page=await browser.newPage({viewport:{width,height},offline:true,acceptDownloads:true});
  page.setDefaultTimeout(5500);
  const errors=[];
  page.on('pageerror',err=>errors.push(String(err)));
  page.on('request',r=>{ if (/^https?:/i.test(r.url())) errors.push(r.url()); });
  const q=selector=>page.locator(selector);
  const click=selector=>q(selector).first().click();
  const text=selector=>q(selector).textContent();
  const close=()=>click('#reader [data-close]');
  async function snap(name) {
    const size=await page.evaluate(()=>{
      const panel=document.querySelector('dialog[open]');
      return {width:document.documentElement.scrollWidth,
        overflow:panel?panel.scrollWidth-panel.clientWidth:0};
    });
    if (out && (width===1366 || width===390 || ['split','analysis'].includes(name))) {
      await page.screenshot({path:path.join(out,width+'-'+name+'.png'),animations:'disabled',fullPage:size.width>width});
    }
    assert.ok(size.width<=width && size.overflow<=2,name+' '+width+' '+JSON.stringify(size));
  }
  async function download(selector) {
    const pending=page.waitForEvent('download');
    await click(selector);
    return fs.readFileSync(await (await pending).path());
  }
  async function upload(bytes) {
    await q('#sessionFile').setInputFiles({name:'lab.json',mimeType:'application/json',buffer:bytes});
  }
  try {
    await page.goto(pathToFileURL(html).href);
    assert.deepEqual(errors,[]);
    if (await q('#design').count()) {
      const pdf=await page.evaluate(async()=>{
        const response=await fetch(document.getElementById('design').href);
        return (await response.blob()).slice(0,5).text();
      });
      assert.equal(pdf,'%PDF-');
    }
    assert.equal(await text('#time'),'0.350 s');
    await snap('normal');
    await click('[data-go=fault]');
    assert.match(await text('#route'),/不可达/);
    await click('[data-go=bypass]');
    assert.equal(await text('#time'),'6.320 s');
    assert.match(await text('#detail'),/0xBB0F/);
    await snap('split');
    await click('[data-header="1"]');
    await click('[data-ip-byte="6"]');
    assert.match(await text('.ip-explain'),/600 B/);
    await click('[data-ip-act="ttl"]');
    assert.match(await text('.ip-result'),/校验失败.*0xBBC4/);
    await snap('header');
    await click('[data-ip-act="sum"]');
    assert.match(await text('.ip-result'),/校验通过.*0xBBC4/);
    await click('.ip-trace summary');
    assert.equal(await q('.ip-trace tbody tr').count(),10);
    await close();
    assert.match(await text('#detail'),/0xBAC4/);

    await click('#detail [data-frame]');
    assert.match(await text('.frame-equation'),/620 \+ 8 \+ 5 = 633 B/);
    await snap('ppp');
    await click('.frame-selector button:has-text("下一帧")');
    assert.match(await text('#readBody'),/0x8E0F/);
    await q('#frameChoice').selectOption({index:0});
    assert.match(await text('#readBody'),/Ethernet II/);
    await snap('ethernet');
    await click('#reader [data-trace]');
    await click('[data-stage="3"]');
    assert.match(await text('#stageContent'),/0xBAC4/);
    assert.match(await text('#stageContent'),/1575 B/);
    await snap('trace');
    await click('[data-stage="7"]');
    assert.match(await text('#stageContent'),/1480 \/ 1480 B/);
    await close();

    await click('[data-tab=rip]');
    assert.match(await text('#detail'),/6.010/);
    await snap('routing');
    await click('[data-ripdetail]');
    assert.match(await text('#readBody'),/02 02 00 00/);
    assert.match(await text('#readBody'),/原路由.*不可达/);
    assert.match(await text('#readBody'),/R2 · 4/);
    await snap('update');
    await close();
    await q('#ripRouter').selectOption('R3');
    await q('#ripPrefix').selectOption('192.168.10.0/24');
    await q('#ripChoice').selectOption({index:0});
    await click('[data-ripdetail]');
    assert.match(await text('.message-brief'),/→ R3/);
    await close();
    await click('[data-device=S1]');
    assert.match(await text('#detail'),/MAC 转发表/);
    await q('#deviceChoice').selectOption('R1');
    assert.match(await text('#detail'),/10.0.12.2/);
    await click('[data-tab=log]');
    await q('#filter').selectOption('地址解析');
    assert.match(await text('#detail'),/广播请求/);
    await click('[data-go=back]');
    assert.match(await text('#route'),/R4/);
    await click('#analysis');
    await click('[data-analyze-finish]');
    assert.match(await text('.ca-analysis'),/本轮结束/);
    assert.equal(await q('[data-analysis-seq]').count(),30);
    await snap('analysis');
    const csv=await download('[data-analysis-export]');
    assert.equal(csv[0],0xef);
    assert.match(csv.toString(),/阶段开始_ms/);
    await click('[data-analysis-seq="13"]');
    assert.match(await text('#detail'),/0xBAC4/);
    await click('#compare');
    assert.equal(await q('[data-sample]').count(),8);
    await snap('compare');
    await click('[data-sample="7"]');
    assert.match(await text('#detail'),/PPP FCS 错误/);
    await click('#detail [data-frame]');
    assert.match(await text('#readBody'),/45 变为 44/);
    await snap('error');
    await close();
    await click('#compare');
    await click('[data-sample="6"]');
    assert.match(await text('#stats'),/3\.01/);
    await click('#compare');
    await click('[data-sample="3"]');
    assert.match(await text('#detail'),/3\/4/);

    await click('#settings'); await click('#default');
    await q('[name=cold]').check();
    await q('[name=mtu]').fill('1500');
    await click('#params button[type=submit]');
    await click('[data-go=first]');
    assert.match(await text('#detail'),/0.380/);
    await click('#link');
    await click('#step');
    const before=await text('#time');
    const json=await download('#download');
    const raw=JSON.parse(json.toString());
    assert.equal(raw.config.mtu,1500);
    assert.equal(raw.commands.length,1);
    await click('#reset');
    await upload(json);
    await q('#message:has-text("已按参数")').waitFor();
    assert.equal(await text('#time'),before);
    assert.deepEqual(JSON.parse((await download('#download')).toString()),raw);
    await upload(Buffer.from('{"version":1}'));
    await q('#message:has-text("未导入")').waitFor();
    assert.equal(await text('#time'),before);
    await click('#finish');
    assert.equal(await text('#time'),'16.000 s');
    await click('#play');
    await page.waitForFunction(()=>Number.parseFloat(document.querySelector('#time').textContent)>0.05);
    await click('#play');
    assert.notEqual(await text('#time'),'0.000 s');
    assert.deepEqual(errors,[]);
    console.log('通过离线浏览器检查',width+' × '+height);
  } finally {
    await page.close();
  }
}

(async()=>{
  const opts={headless:true,args:['--disable-background-networking']};
  if (channel!=='chromium') opts.channel=channel;
  const browser=await chromium.launch(opts);
  try {
    for (const [width,height] of widths) await verify(browser,width,height);
  } finally {
    await browser.close();
  }
})().catch(err=>{console.error(err);process.exitCode=1;});
