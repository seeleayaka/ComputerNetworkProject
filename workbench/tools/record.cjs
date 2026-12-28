'use strict';
// Record our offline HTML in a disposable browser. Labels are outside the app viewport.
const fs=require('node:fs');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {pathToFileURL}=require('node:url');
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fps=25;
const root=path.resolve(__dirname,'..');
async function record(target) {
  if (!target || !/\.mp4$/i.test(target) || fs.existsSync(target)) throw Error('请提供一个尚不存在的 MP4 输出文件名');
  const browser=await chromium.launch({channel:'msedge',headless:true});
  let ff,frames=0;
  try {
    const page=await browser.newPage({offline:true,viewport:{width:1600,height:900},deviceScaleFactor:1});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.setDefaultTimeout(6000);
    await page.goto(pathToFileURL(path.join(root,'index.html')).href);
    const q=s=>page.locator(s), click=s=>q(s).first().click();
    await q('#devices .node').first().waitFor();
    await page.evaluate(async()=>{
      await document.fonts.ready;
      const bar=document.createElement('div');
      bar.id='caption';
      bar.innerHTML='<b></b><span></span><small></small>';
      document.body.appendChild(bar);
    });
    await page.addStyleTag({content:`
      html,body{height:816px!important}
      #caption{position:fixed;bottom:0;height:84px;left:0;right:0;display:flex;align-items:center;gap:28px;color:#fff;background:#20384f;font-size:23px;letter-spacing:.25px;padding:0 37px}
      #caption b{font-size:20px;letter-spacing:1px;border-right:1px solid #7190ac;padding-right:25px}
      #caption small{margin-left:auto;font:17px Consolas;color:#bed3e8}
      .shown{outline:2px solid #3771ac!important;outline-offset:-2px}
      .node,.edge,button{transition:none!important} #toast{display:none}
    `});
    ff=spawn('ffmpeg',['-loglevel','error','-n','-f','image2pipe','-framerate',String(fps),'-vcodec','png',
      '-i','pipe:0','-an','-c:v','libx264','-preset','veryfast','-crf','15','-pix_fmt','yuv420p',
      '-movflags','+faststart','-threads','4',target],{stdio:['pipe','ignore','inherit'],windowsHide:true});
    const done=once(ff,'close');
    ff.stdin.on('error',err=>errors.push(err.message));
    async function title(label,message,selector) {
      console.log((frames/fps).toFixed(1),label,message);
      await page.evaluate(([label,message,selector])=>{
        for (const el of document.querySelectorAll('.shown')) el.classList.remove('shown');
        const [a,b,c]=document.getElementById('caption').children;
        a.textContent=label;b.textContent=message;c.textContent='RIPv2  /  IPv4';
        if (selector) document.querySelector(selector)?.classList.add('shown');
      },[label,message,selector]);
    }
    const seek=t=>page.evaluate(ms=>{
      const bar=document.getElementById('seek');
      bar.value=String(ms);bar.dispatchEvent(new Event('input',{bubbles:true}));
    },t);
    async function image(n=1) {
      assert.deepEqual(errors,[]);
      const frame=await page.screenshot({type:'png',animations:'disabled'});
      for (let i=0;i<n;i++) {
        if (!ff.stdin.write(frame)) await once(ff.stdin,'drain');
        frames++;
      }
    }
    const hold=s=>image(Math.round(s*fps));
    async function play(a,b,seconds) {
      const count=Math.round(seconds*fps);
      for (let i=1;i<=count;i++) {await seek(Math.round(a+(b-a)*i/count));await image();}
    }
    const point=async(x,y)=>q('#scene').evaluate((svg,p)=>{
      const pt=new DOMPoint(...p).matrixTransform(svg.getScreenCTM());
      return {x:pt.x,y:pt.y};
    },[x,y]);
    const tap=async(x,y)=>{const p=await point(x,y);await page.mouse.click(p.x,p.y);};
    await click('[data-tool="host"]');
    await title('搭建实验台','设备可以任意增删和移动。先在空白处放一台新主机。','[data-tool="host"]');
    await hold(1.5);await tap(76,304);await hold(1.1);
    const start=await point(76,304),end=await point(148,326);
    await page.mouse.move(start.x,start.y);await page.mouse.down();
    for (let i=1;i<=16;i++) {
      await page.mouse.move(start.x+(end.x-start.x)*i/16,start.y+(end.y-start.y)*i/16);await image();
    }
    await page.mouse.up();await click('[data-tool="wire"]');await tap(148,326);
    await title('搭建实验台','依次点新主机和 S1 接线，地址随广播域重新分配。再回到标准校园网。','[data-tool="wire"]');
    await hold(.7);await tap(192,135);
    assert.equal(await q('#devices .node').count(),9);
    assert.equal(await q('#wires .edge').count(),9);
    await hold(2.3);await click('#file');await click('#menu [data-do="campus"]');
    await seek(250);
    await title('01　主路转发','PC-A 发送一个 1500 B 的 IPv4 数据报。R1 从路由表选中 R4。','#properties');
    await hold(1.2);await play(250,600,3.1);await hold(1.0);
    await click('[data-log="routes"]');await seek(4975);
    await title('02　主链路断开','第 5 秒关闭 R1 与 R4 之间的链路。R1 撤销原有下一跳，度量变为 16。','#bottom');
    await hold(1.5);await seek(5000);await hold(2.2);
    await click('[data-log="events"]');
    await title('02　主链路断开','新路由尚未建立。第 11、12 号报文无路可走，R1 向源主机返回 ICMP 差错。');
    await play(5250,5515,1.7);await seek(5985);await hold(1.6);
    await click('#control');await click('[data-log="rip"]');
    await title('03　RIP 更新','第 6 秒邻居发出周期通告。6.053 s，R1 收到 R2 的新通告。');
    await play(6000,6053,1.6);await hold(.9);
    await click('[data-view="calc"]');await click('#calc [data-focus="rip"]');
    assert.match(await q('#calc').innerText(),/min\(16, 3 \+ 1\) = 4/);
    await title('03　RIP 更新','到图书馆的通告度量为 3。加上本地接口成本 1，度量 4 的路由重新可用。','#calc tr.selected');
    await hold(3.8);
    await click('[data-view="topo"]');await click('#control');await click('[data-log="packets"]');
    await title('04　备用路径','第 13 号原报走 R1 → R2 → R3 → R4。R2 的出口 MTU 只有 620 B。','#mtu');
    await play(6250,6474,2.4);await play(6474,6529,1.2);
    await click('[data-jump="split"]');
    await title('04　备用路径','三片按实际帧长依次进入线路。信封下方标出片偏移，单位为 8 字节。','#properties');
    await hold(2.6);
    await q('[data-flight]').nth(1).click();
    assert.match(await q('#calc').innerText(),/600 ÷ 8 = 75/);
    await title('05　分片计算','每片有 20 B 首部。载荷依次为 600、600、280 B，第二片偏移为 600 ÷ 8 = 75。','#calc tr.selected');
    await hold(3.4);await click('#calc [data-focus="ip"]');await click('[data-math="layout"]');
    await title('06　首部校验','按 32 位一行查看第二片首部。标识为 13，片偏移为 75，MF 为 1。');
    await hold(2.4);await click('[data-math="layout"]');
    await title('06　首部校验','校验和字段置零。按 16 位反码相加并回卷进位，最后取反。');
    for (let i=0;i<10;i++) {await click('[data-word="'+i+'"]');await hold(.34);}
    await click('[data-math="trial"]');
    assert.match(await q('#calc').innerText(),/0xBBC4/);
    await title('06　首部校验','在首部副本上将 TTL 从 62 减到 61。旧值 0xBAC4 失效，新值为 0xBBC4。','#calc .note');
    await hold(3.4);
    await click('#calc [data-focus="frames"]');
    await title('06　逐跳封装','同一片的 IP 总长为 620 B，PPP 封装后为 632 B，在本次发送前排队 20 ms。','#calc tr.selected');
    assert.match(await q('#calc').innerText(),/632 B/);
    await hold(3.6);
    await click('[data-jump="split"]');
    await title('07　目的端重组','中间路由器逐片转发。只有 PC-B 按标识和偏移重新拼接原报。');
    await play(6529,6750,3.1);
    await click('#logbox tr[data-seq="13"]');
    await click('#calc [data-receive]');
    await title('07　目的端重组','三次入站后，字节区间完整覆盖 0～1479。PC-B 重组并交付 1500 B 的 IP 数据报。');
    for (let i=0;i<3;i++) {await click('#calc [data-receive]');await hold(i===2?2:1.2);}
    assert.match(await q('#calc').innerText(),/已完成重组/);
    await click('[data-jump="up"]');
    await title('08　主路恢复','第 11 秒重新接通。R1 在 11.053 s 切回 R4，1500 B 的原报不再分片。','#properties');
    await hold(2.2);await play(11425,11600,1.6);
    await click('#complete');await click('[data-view="plots"]');
    await title('09　实验结果','横轴为仿真时刻。蓝点表示已交付，红叉表示丢失。备用路径的时延较高。');
    await hold(3.2);await q('#plots').evaluate(el=>{el.scrollTop=el.scrollHeight;});
    await title('09　实验结果','30 发、28 收、2 丢失。选路耗时 1053 ms，采样中断 1500 ms，两者口径不同。');
    await hold(4);
    await title('10　改变 MTU','将 R2 出口的 MTU 改为 1500 B，使用相同的断链计划重新计算。','#mtu');
    await hold(1.6);await q('#mtu').fill('1500');await q('#mtu').press('Enter');await q('#mtu').blur();
    await click('[data-view="topo"]');await seek(6529);
    assert.match(await q('#sums').innerText(),/分片 0/);
    await title('10　改变 MTU','流量仍经备用路由，分片数降为 0。RIP 负责选路，出口 MTU 决定是否需要分片。','#mtu');
    await hold(3.5);
    assert.deepEqual(errors,[]);
    ff.stdin.end();
    const [code]=await done;
    if (code!==0) throw Error('视频编码失败');
    console.log(frames+' frames / '+(frames/fps).toFixed(2)+' s');
  } finally {
    if (ff && ff.exitCode===null) ff.stdin.end();
    await browser.close();
  }
}
record(process.argv[2]).catch(e=>{console.error(e);process.exitCode=1;});
