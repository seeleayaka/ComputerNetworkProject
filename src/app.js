'use strict';
(() => {
  const C=globalThis.Campus, V=C.UI, $=id=>document.getElementById(id);
  let lab=new C.Lab().advance(350), playing=false, tab='packet', pin=null, device='R1', selectedRip=null;
  let filter='关键事件', frame=null, startWall=0, startAt=0, messageTimer=null;
  let mapKey='', detailKey='', samples=null;
  let stopReplay=null;
  function clearReplay() {
    if (stopReplay) stopReplay();
    stopReplay=null;
  }
  $('reader').addEventListener('close',clearReplay);
  const set=(id,html)=>{ if ($(id).innerHTML!==html) $(id).innerHTML=html; };
  const message=s=>{
    clearTimeout(messageTimer); $('message').textContent=s; $('message').hidden=false;
    messageTimer=setTimeout(()=>$('message').hidden=true,3800);
  };
  const activeRow=()=>pin===null?lab.packets().at(-1):lab.packets().find(r=>r.seq===pin);
  function showReader(title,html) {
    clearReplay();
    pause();
    $('readTitle').textContent=title;
    $('readBody').innerHTML=html;
    if (!$('reader').open) $('reader').showModal();
    $('reader').scrollTop=0;
  }
  function renderDetail(row,force=false) {
    const key=[tab,device,filter,selectedRip,pin,lab.log.length,row?.seq].join(':');
    if (!force && detailKey===key) return;
    detailKey=key;
    const top=$('detail').scrollTop;
    const focus=document.activeElement?.id;
    const body=tab==='packet'?V.packetView(row,pin!==null):tab==='device'?V.deviceView(lab,device):
      tab==='rip'?V.ripView(lab,selectedRip):V.logView(lab,filter);
    set('detail',body);
    $('detail').scrollTop=force?0:top;
    if (focus && ['filter','deviceChoice','ripChoice'].includes(focus)) $(focus)?.focus({preventScroll:true});
  }
  function render(force=false) {
    const cfg=lab.config, r=V.activeRoute(lab), via=r?.peer==='R2', done=lab.done;
    const rows=lab.packets(), row=pin===null?rows.at(-1):rows.find(r=>r.seq===pin);
    $('time').textContent=V.fmt(lab.now);
    set('play',V.icon(playing?'pause':'play')+(playing?'暂停':done?'重跑':lab.now===0?'开始':'继续'));
    $('progress').style.width=(lab.now/C.endTime*100)+'%';
    $('link').className=lab.primary.up?'danger':'primary';
    $('link').textContent=lab.primary.up?'切断主链路':'恢复主链路';
    $('scenario').textContent=lab.auto?'定时　'+cfg.down/1000+' s 断开，'+cfg.up/1000+' s 恢复':'手动控制　定时操作已关闭';
    $('link').disabled=lab.now>=C.endTime;
    for (const id of ['step','finish']) $(id).disabled=done;
    for (const b of document.querySelectorAll('[data-go]')) {
      b.disabled=!lab.auto && b.dataset.go!=='first';
      b.title=b.disabled?'手动模式请直接操作主链路':'按当前配置重新计算并定位';
    }
    const mk=[r?.peer,lab.primary.up,cfg.mtu].join(':');
    if (mk!==mapKey) { mapKey=mk; set('map',V.mapView(lab)); }
    set('flight',V.markerView(lab));
    $('status').className='pill'+(!r?' bad':via?' alt':'');
    $('status').textContent=!r?'R1 无可用路由':via?'备用路径生效':'主路径生效';
    set('route',V.routerStrip(lab));
    for (const btn of document.querySelectorAll('[data-tab]')) btn.setAttribute('aria-pressed',String(tab===btn.dataset.tab));
    renderDetail(row,force);
    for (const b of $('packets').children) {
      const id=+b.dataset.seq, p=rows[id-1], status=V.state(p);
      b.disabled=!p;
      b.className=status;
      b.title='#'+id+'　'+V.stateText[status]+(p?'　发送 '+V.fmt(p.sent):'');
      b.setAttribute('aria-label',b.title);
      b.setAttribute('aria-pressed',String(id===row?.seq));
    }
    set('stats',V.statView(lab.stats()));
    $('sample').textContent='每 500 ms 发一包　原报 '+cfg.size+' B'+(cfg.df?'　DF 开启':'')+(cfg.cold?'　冷启动':'')+(cfg.loss?'　丢第二片':'');
    const last=lab.log.at(-1);
    $('last').textContent=(done?'已结束':playing?'运行中':'已暂停')+'　'+(last?V.fmt(last.t)+'　'+last.node+'　'+last.message:'');
  }
  function pause() {
    playing=false;
    if (frame!==null) cancelAnimationFrame(frame);
    frame=null; render();
  }
  function replace(l,seq=null,which='packet') {
    playing=false;
    if (frame!==null) cancelAnimationFrame(frame);
    frame=null; lab=l; pin=seq; tab=which; selectedRip=null; detailKey=''; mapKey='';
    $('message').hidden=true; render(true);
  }
  function tick(timestamp) {
    if (!playing) return;
    const next=Math.max(lab.now,startAt+Math.floor((timestamp-startWall)*Number($('speed').value)));
    lab.advance(next);
    if (lab.done) { pause(); return; }
    render(); frame=requestAnimationFrame(tick);
  }
  function play() {
    if (playing) { pause(); return; }
    if (lab.done) replace(new C.Lab(lab.config));
    pin=null; startWall=performance.now(); startAt=lab.now; playing=true;
    render(); frame=requestAnimationFrame(tick);
  }
  function jump(where) {
    pause();
    if (where==='first') { replace(new C.Lab(lab.config).advance(450)); return; }
    // Search the computed trace; never assume that a specific sequence uses a given path.
    const probe=new C.Lab(lab.config).advance(C.endTime), stats=probe.stats();
    const rows=probe.packets();
    const p=where==='fault'?rows.find(x=>x.events.some(e=>e.kind==='DROP' && e.message==='无可用路由')):
      where==='bypass'?rows.find(x=>x.hops.some(e=>e.link==='R1-R2')):
      rows.find(x=>x.sent>=stats.up && x.hops.some(e=>e.link==='R1-R4'));
    let t=p?(p.delivered ?? p.events.at(-1).t):null;
    if (t===null && where==='fault') t=stats.down;
    if (t===null && where==='back' && stats.revertMs!==null) t=stats.up+stats.revertMs;
    if (t===null) { message('当前条件没有对应的传输记录，请检查故障窗口、TTL 或路由周期。'); return; }
    replace(new C.Lab(lab.config).advance(t),p?.seq??null,p?'packet':'rip');
  }
  function openConfig() {
    pause();
    fillConfig(lab.config); $('config').showModal();
  }
  function fillConfig(cfg) {
    const form=$('params');
    for (const [key,value] of Object.entries(cfg)) {
      const input=form.elements.namedItem(key);
      if (typeof value==='boolean') input.checked=value; else input.value=value;
      input.setCustomValidity('');
    }
  }
  function compare() {
    pause();
    samples=C.compareScenarios();
    showReader('控制变量实验',V.compareView(samples));
  }
  function inspectHeader(key) {
    const row=activeRow();
    if (!row) return;
    const h=key==='source'?row.events[0].header:key.startsWith('hop')?lab.log[+key.slice(3)].fragments[0]:
      row.events.find(e=>e.kind==='SPLIT').fragments[+key];
    showReader('原报 #'+row.seq+'　'+(h.mf || h.off?'分片首部':'IPv4 首部'),V.headerView(h));
  }
  function changeTab(name) { tab=name; render(true); }
  document.querySelectorAll('[data-icon]').forEach(e=>e.innerHTML=V.icon(e.dataset.icon));
  $('packets').innerHTML=Array.from({length:30},(_,i)=>'<button data-seq="'+(i+1)+'">'+(i+1)+'</button>').join('');
  $('play').onclick=play;
  $('reset').onclick=()=>replace(new C.Lab(lab.config));
  $('finish').onclick=()=>{pause(); pin=null; lab.advance(C.endTime); render(true);};
  $('step').onclick=()=>{
    pause(); const job=lab.step(); render();
    if (job) $('last').textContent='已执行单步　'+V.fmt(job.t)+'　'+job.kind+'　队列编号 '+job.order;
  };
  $('speed').onchange=()=>{startWall=performance.now();startAt=lab.now;};
  $('link').onclick=()=>{
    const wasRunning=playing;
    pause(); lab.setPrimary(!lab.primary.up); pin=null; selectedRip=null;
    render(true); message('已手动接管本轮链路，后续定时操作已取消。');
    if (wasRunning) play();
  };
  $('settings').onclick=openConfig;
  $('default').onclick=()=>fillConfig(C.defaults);
  $('params').addEventListener('input',()=>{$('params').elements.namedItem('up').setCustomValidity('');});
  $('params').onsubmit=e=>{
    e.preventDefault();
    const form=$('params'), cfg={};
    for (const k of Object.keys(C.defaults)) {
      const field=form.elements.namedItem(k);
      cfg[k]=field.type==='checkbox'?field.checked:field.valueAsNumber;
    }
    if (cfg.up<=cfg.down) {
      const field=form.elements.namedItem('up');
      field.setCustomValidity('恢复时刻必须晚于断开时刻。'); field.reportValidity(); return;
    }
    $('config').close(); replace(new C.Lab(cfg));
  };
  $('download').onclick=()=>{
    pause();
    const url=URL.createObjectURL(new Blob([JSON.stringify(lab.result(),null,2)],{type:'application/json'}));
    const a=document.createElement('a');
    a.href=url; a.download='campus-mtu-'+lab.config.mtu+'-'+lab.now+'ms.json';
    a.click(); setTimeout(()=>URL.revokeObjectURL(url),3000);
  };
  $('compare').onclick=compare;
  document.addEventListener('change',e=>{
    if (e.target.id==='filter') filter=e.target.value;
    else if (e.target.id==='deviceChoice') device=e.target.value;
    else if (e.target.id==='ripChoice') selectedRip=Number(e.target.value);
    else return;
    render(true);
  });
  document.addEventListener('keydown',e=>{
    const node=e.target.closest('[data-device]');
    if (node && ['Enter',' '].includes(e.key)) {
      e.preventDefault(); device=node.dataset.device; changeTab('device');
    }
  });
  document.addEventListener('click',e=>{
    const t=e.target.closest('button,[data-device]');
    if (!t || t.disabled) return;
    const x=t.dataset;
    if ('close' in x) t.closest('dialog').close();
    else if (x.tab) changeTab(x.tab);
    else if (x.device) {device=x.device;changeTab('device');}
    else if (x.go) jump(x.go);
    else if (x.seq) {pause();pin=Number(x.seq);changeTab('packet');}
    else if ('follow' in x) {pin=null;changeTab('packet');}
    else if (x.header) inspectHeader(x.header);
    else if ('trace' in x) {
      const row=activeRow();
      if (row) {
        showReader('原报 #'+row.seq+'　逐跳记录',V.replayView(row)+V.traceView(row));
        stopReplay=V.attachReplay(row,$('readBody'));
      }
    } else if (x.ripdetail) {
      const r=lab.log[Number(x.ripdetail)];
      showReader('RIP 响应报文','<p>'+V.fmt(r.t)+'　'+r.src+' → '+r.dst+'　UDP 520</p>'+
        V.code(r.hex)+V.note('前 4 B 为命令、版本和保留位。每个表项 20 B，按地址族、路由标记、前缀地址、掩码、下一跳、度量的顺序编码。下一跳字段为零时采用发送方地址。'));
    } else if ('event' in x) {
      const r=lab.log[Number(x.event)],back=$('reader').open;
      showReader('事件 #'+r.n+'　'+r.kind, (back?'<button data-trace>← 逐跳记录</button>':'')+
        V.code(JSON.stringify(r,null,2)));
    } else if ('sample' in x) {
      const l=samples[Number(x.sample)].model;
      const row=l.packets().find(r=>r.hops.some(h=>h.link==='R1-R2'));
      $('reader').close(); replace(l,row?.seq??null);
    }
  });
  render(true);
})();
