'use strict';
// Optional integration checks for the offline evidence viewer, never for the native simulator.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const root=path.resolve(process.env.PT_LAB_ROOT || path.join(__dirname,'..'));
const entry=pathToFileURL(path.join(root,'companion','index.html')).href;
const shots=process.env.PT_SCREENSHOTS;
if (shots) fs.mkdirSync(shots,{recursive:true});
const widths=[[1366,768],[1920,1080],[1024,768],[768,960],[390,844],[320,630]];

async function check(browser,width,height) {
  const page=await browser.newPage({viewport:{width,height},offline:true,acceptDownloads:true});
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  page.on('request',r=>{ if (/^https?:/i.test(r.url())) errors.push(r.url()); });
  page.setDefaultTimeout(5500);
  const q=s=>page.locator(s);
  const click=s=>q(s).first().click();
  const text=s=>q(s).textContent();
  const fill=(s,t)=>q(s).fill(t);
  const snap=async name=>{
    const layout=await page.evaluate(()=>{
      const dlg=document.querySelector('dialog[open]');
      return {w:document.documentElement.scrollWidth,d:dlg?dlg.scrollWidth-dlg.clientWidth:0};
    });
    if (shots&&[1366,390].includes(width)) {
      await page.screenshot({path:path.join(shots,width+'-'+name+'.png'),animations:'disabled',fullPage:true});
    }
    assert.ok(layout.w<=width&&layout.d<=2,width+' '+name+' '+JSON.stringify(layout));
    assert.deepEqual(errors,[]);
  };
  async function file(s) {
    const next=page.waitForEvent('download');
    await click(s);
    const download=await next;
    return fs.readFileSync(await download.path());
  }
  try {
    await page.goto(entry);
    assert.deepEqual(errors,[]);
    assert.equal(await q('#matrix button').count(),24);
    assert.equal(await text('#result-rtt'),'16 ms');
    assert.match(await text('#path-desc'),/R1.*R2.*R3.*R4/);
    await snap('monitor');
    if (width===1366) {
      const data=await file('a[href$="probes.csv"]');
      assert.deepEqual(data,fs.readFileSync(path.join(root,'evidence','probes.csv')));
      if (shots) await page.pdf({path:path.join(shots,'monitor.pdf'),preferCSSPageSize:true,printBackground:true});
    }
    await click('nav a[href="#routes"]');
    assert.match(await text('#route-clock'),/21\.643/);
    assert.match(await text('#route-snapshot'),/无条目.*10\.0\.34\.1/);
    await snap('routes');
    await click('#route-next');
    await click('#route-next');
    assert.match(await text('#route-snapshot'),/10\.0\.12\.2.*10\.0\.34\.1/);
    await click('[data-op="up"]');
    assert.match(await text('#route-clock'),/0\.003/);
    assert.match(await text('#route-snapshot'),/10\.0\.14\.2.*10\.0\.14\.1/);
    await click('#route-bars button:first-child');
    assert.match(await text('#route-clock'),/0\.002/);
    await click('nav a[href="#monitor"]');
    await click('[data-at="1-0"]');
    assert.match(await text('#result-title'),/丢弃/);
    assert.ok(await q('[data-side="back"]').isDisabled());
    await click('[data-at="2-0"]');
    assert.equal(await text('#result-rtt'),'14 ms');
    await click('[data-side="back"]');
    assert.doesNotMatch(await text('#path-desc'),/R2|R3/);
    assert.match(await text('#path-desc'),/PC-B.*R4.*R1.*PC-A/);
    await click('summary');
    assert.equal(await q('#event-rows tr').count(),56);
    await click('summary');
    await click('#explore');
    await q('#trace').waitFor({state:'visible'});
    assert.match(await text('#route-info'),/120\/3.*10\.0\.12\.2/);
    assert.equal(await q('#steps button').count(),17);
    await click('[data-ms="5"]');
    assert.match(await text('#step-tip'),/0x258.*75/);
    await snap('trace');
    await click('#next');
    assert.match(await text('#step-tip'),/300 B/);
    await click('#prev');
    await click('#calc');
    await q('#fragments').waitFor({state:'visible'});
    assert.equal(await q('#pieces tbody tr').count(),3);
    assert.match(await text('#explain'),/75.*600/);
    await snap('fragments');
    if (width===1366) {
      const pcap=await file('#pcap');
      assert.equal(pcap.readUInt32LE(20),101);
      assert.equal(pcap.length,24+3*16+1540);
      assert.equal(pcap.readUInt16BE(24+16+620+16+6),0x204b);
    }
    assert.match(await text('#sum-results'),/0xDAD9.*通过/);
    await click('#subtract-ttl');
    assert.match(await text('#sum-results'),/29.*0xDBD9.*失效/);
    await click('#sum-next');
    assert.match(await text('#sum-values'),/校验和置零/);
    await click('#sum-reset');
    assert.equal(await q('#sum-rows tr').count(),10);
    await click('#omit');
    assert.match(await text('#verify'),/600～1199/);
    if (width===1366) assert.equal((await file('#pcap')).length,24+2*16+920);
    await click('#parts button:last-child');
    assert.match(await text('#verify'),/1200～1479/);
    await click('#df');
    assert.ok(await q('#pcap').isDisabled());
    assert.ok(await q('#fragment-detail').isHidden());
    await click('#big-mtu');
    assert.equal(await q('#pieces tbody tr').count(),1);
    await fill('#mtu','67');
    assert.ok(await q('#pcap').isDisabled());
    await fill('#mtu','619');
    assert.equal(await q('#pieces tbody tr').count(),3);
    assert.match(await text('#notice'),/592 B/);
    await click('#small-mtu');
    await click('nav a[href="#trace"]');
    await click('#route-options button:first-child');
    assert.equal(await q('#steps button').count(),11);
    await click('[data-ms="10"]');
    assert.match(await text('#step-tip'),/10 仿真毫秒/);
    if (width===1366) {
      await click('#play');
      await q('#steps [data-ms="1"].chosen').waitFor();
      await click('#play');
    }
    await click('nav a[href="#protocols"]');
    assert.match(await text('#arp'),/网关 192\.168\.10\.1/);
    await snap('protocols');
    await click('#subnet-presets button:nth-child(2)');
    assert.match(await text('#arp'),/直接查询目标 192\.168\.10\.100/);
    await click('#subnet-presets button:last-child');
    assert.match(await text('#arp'),/掩码过宽/);
    await fill('#subnet-form input[name=src]','bad');
    assert.equal(await q('#decisions tr').count(),0);
    await click('#rip-options button:first-child');
    assert.match(await text('#rip-detail'),/不可达/);
    await click('#rip-options button:nth-child(3)');
    assert.match(await text('#rip-detail'),/请求完整路由表/);
    assert.equal(await q('#rip-items tr').count(),1);
    await click('#rip-options button:last-child');
    assert.equal(await q('#rip-items tr').count(),5);
    await click('nav a[href="#record"]');
    await click('#fill-backup');
    assert.match(await text('#cli-result'),/备用.*10\.0\.12\.2.*3 跳/);
    await fill('#m-0-sent','4');
    await fill('#m-0-received','5');
    assert.ok(await q('#save-record').isDisabled());
    await fill('#m-0-received','3');
    await click('#fill-record');
    assert.match(await text('#derived'),/50\.00%.*20\.016/);
    await snap('record');
    if (width===1366) assert.match((await file('#save-record')).toString('utf8'),/20\.016/);
    await click('#fill-record');
    assert.equal(await q('#m-0-sent').inputValue(),'4');
    await click('#help');
    await snap('guide');
    assert.equal(await q('#labs a').count(),5);
    if (width===1366) {
      // Local PDF viewers can ignore download attributes. Preserve the unsaved measurement form.
      for (const name of ['handbook.html','handbook.pdf']) {
        const [tab]=await Promise.all([
          page.waitForEvent('popup'),
          click('#guide a[href$="'+name+'"]')
        ]);
        await tab.waitForLoadState('load');
        assert.equal(tab.url(),pathToFileURL(path.join(root,name)).href);
        if (name.endsWith('.html')) {
          assert.equal(await tab.locator('.sheet').count(),6);
          assert.ok(await tab.locator('img').evaluate(img=>img.complete && img.naturalWidth>0));
        }
        await tab.close();
        assert.equal(await q('#m-0-sent').inputValue(),'4');
        assert.equal(await q('#m-0-received').inputValue(),'3');
      }
      for (const name of await q('#labs a').evaluateAll(links=>links.map(a=>a.download||a.getAttribute('href').split('/').pop()))) {
        const bytes=await file('#labs a[href$="/'+name+'"]');
        assert.deepEqual(bytes,fs.readFileSync(path.join(root,name)));
      }
    }
    await page.keyboard.press('Escape');
    assert.deepEqual(errors,[]);
    console.log(width+' × '+height+' 离线检查通过');
  } finally { await page.close(); }
}
(async()=>{
  const channel=process.env.CAMPUS_CHANNEL||'msedge';
  const browser=await chromium.launch({channel:channel==='bundled'?undefined:channel,headless:true});
  try { for (const size of widths) await check(browser,...size); }
  finally { await browser.close(); }
})().catch(err=>{ console.error(err); process.exitCode=1; });
