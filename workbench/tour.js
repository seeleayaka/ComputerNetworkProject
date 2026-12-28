'use strict';
(() => {
  const C=globalThis.Campus;
  const prefix='192.168.20.0/24';
  const colors=['#1376c9','#008875','#e38a18'];
  const sec=t=>(t/1000).toFixed(3);
  const mark=(x,y,txt,c='#163654',size=17)=>`<text x="${x}" y="${y}" text-anchor="middle" font-size="${size}" font-weight="600" fill="${c}">${txt}</text>`;
  const clamp=v=>Math.max(0,Math.min(1,v));
  const routers=['R1','R2','R3','R4','R5','R6','R7'];
  const route=(state,id)=>state.routes[id].find(r=>r.prefix===prefix);

  // Only this fixed, versioned lesson uses the annotations. Paths, packets and
  // route decisions are taken from the simulator's log, never from the captions.
  function prepare() {
    const r=C.simulate(C.project('dual'));
    const changes=r.events.filter(e=>e.kind==='ROUTE' && e.prefix===prefix);
    const split=r.events.filter(e=>e.kind==='SPLIT');
    const incoming=r.events.filter(e=>e.kind==='RIP_RX' && e.node==='R1');
    const byId=Object.fromEntries(r.spec.topology.nodes.map(n=>[n.id,n]));
    return {r,changes,split,incoming,byId};
  }
  function graph(data,state,detail) {
    const {r,byId,changes,split}=data,t=state.t;
    const path=C.visiblePath(r,state);
    let links='',nodes='',motion='';
    for(const l of r.spec.topology.links){
      const a=byId[l.a],b=byId[l.b],x=(a.x+b.x)/2,y=(a.y+b.y)/2;
      const up=state.up[l.id],from=path.get(l.id);
      const c=!up?'#cd4a40':from?'#008b77':'#a9bece';
      const dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy),dir=from===l.a?1:-1;
      const line=`M${a.x} ${a.y}L${b.x} ${b.y}`;
      links+=`<path d="${line}" fill="none" stroke="${c}" stroke-width="${from?5:3}" stroke-dasharray="${up?'none':'10 7'}"/>`;
      if(from) {
        const fx=x+dir*dx*(.5-42/len),fy=y+dir*dy*(.5-42/len);
        links+=`<path d="M-6-6L6 0L-6 6Z" fill="${c}" transform="translate(${fx} ${fy}) rotate(${Math.atan2(dir*dy,dir*dx)*180/Math.PI})"/>`;
      }
      if(!up) links+=`<g transform="translate(${x} ${y})"><circle r="14" fill="#ca433e" stroke="white" stroke-width="3"/><path d="M-5-5L5 5M-5 5L5-5" stroke="white" stroke-width="3"/></g>`;
      if(l.id==='R1-R7'||l.id==='R2-R3'||l.id==='R4-R5'){
        const label=l.id==='R1-R7'?'直连主路':l.id==='R2-R3'?'北线 · MTU 620 B':'南线';
        links+=mark(x,l.id==='R2-R3'?y+60:y-32,label+(up?'':' · 已断开'),up&& !from?'#58728a':c,17);
      }
    }
    for(const n of Object.values(byId)){
      const id=n.id,isR=n.type==='router';
      const last=changes.findLast(e=>e.t<=t&&e.node===id);
      const on=state.flying.some(e=>e.from===id&&e.proto==='DATA');
      const icon=isR?'rtIcon':n.type==='host'?'pcIcon':'swIcon';
      const top=n.y<130;
      nodes+=`<g transform="translate(${n.x} ${n.y})">`;
      if(on) nodes+='<circle r="33" fill="#cfede7"/>';
      if(detail.rip && last && t-last.t<280) {
        const q=(t-last.t)/280;
        nodes+=`<circle r="${29+26*q}" fill="none" opacity="${1-q}" stroke="${last.next.metric===16?'#cc4942':'#008b77'}" stroke-width="4"/>`;
      }
      nodes+=`<use href="#${icon}" transform="scale(1.04)"/>`+mark(0,top?-32:48,id,'#123558',19);
      if(n.type==='host') nodes+=mark(0,70,r.plan.nodes[id].ip,'#536d86',14);
      nodes+='</g>';
    }
    for(const e of state.flying){
      const rip=e.proto==='RIP',business=e.proto==='DATA';
      if(rip&&!detail.rip)continue;
      const a=byId[e.from],b=byId[e.to],q=clamp((t-e.t)/e.delay);
      const dx=b.x-a.x,dy=b.y-a.y,d=Math.hypot(dx,dy);
      const h=e.header,frag=business&&(h.mf||h.off>0);
      const parts=frag?split.find(p=>p.seq===e.seq).fragments:null;
      const index=frag?parts.findIndex(f=>f.off===h.off):0;
      const c=rip?'#7851bc':business?colors[index]:'#bf493d';
      // Separate directions and adjacent fragments, including on short LAN links.
      const lane=rip?17:frag?(index-1)*30:0;
      const point=u=>[a.x+(32+u*(d-64))*dx/d-lane*dy/d,a.y+(32+u*(d-64))*dy/d+lane*dx/d];
      const [x,y]=point(q),[px,py]=point(Math.max(0,q-.30));
      if(frag && detail.split && e.from==='R2'){
        const u=clamp((t-e.t)/22);
        motion+=`<circle cx="${a.x}" cy="${a.y}" r="${26+u*20}" fill="none" stroke="${c}" stroke-width="3" opacity="${1-u}"/>`;
      }
      const badge=rip?'RIP':frag?String(h.off):business?'#'+e.seq:e.proto;
      motion+=`<path d="M${px} ${py}L${x} ${y}" stroke="${c}" stroke-width="7" stroke-linecap="round" opacity=".32"/>
        <g transform="translate(${x} ${y})" data-moving="${e.proto}"><title>${e.from} → ${e.to} · ${e.message}</title>
        <rect x="-22" y="-13" width="44" height="26" rx="6" fill="${c}" stroke="white" stroke-width="2"/>
        ${mark(0,5,badge,'white',14)}</g>`;
    }
    if(detail.fault){
      const broken=r.events.findLast(e=>e.kind==='LINK'&&!e.up&&e.t<=t&&t-e.t<155);
      if(broken){
        const l=r.plan.links[broken.node],a=byId[l.a],b=byId[l.b],q=(t-broken.t)/155;
        const center=`translate(${(a.x+b.x)/2} ${(a.y+b.y)/2})`;
        motion+=`<g transform="${center}" stroke="#ca433e" opacity="${1-q}" fill="none">
          <circle r="${17+q*42}" stroke-width="3"/>${Array.from({length:8},(_,i)=>`<path transform="rotate(${45*i})" d="M${20+q*43} 0h9" stroke-width="3"/>`).join('')}</g>`;
      }
    }
    const lost=state.recent.findLast(e=>e.kind==='DROP');
    if(lost && t-lost.t<270 && detail.fault) {
      const a=byId[lost.node];
      const q=(t-lost.t)/270;
      motion+=`<g transform="translate(${a.x} ${a.y+64+q*30})" opacity="${Math.min(1,2-2*q)}"><rect x="-61" y="-15" width="122" height="30" fill="#fff0eb" rx="8"/>${mark(0,6,'× #'+lost.seq+' 丢弃','#af382f')}</g>`;
    }
    return links+nodes+motion;
  }

  function processView(data,state,focus,detail){
    const {r,split,changes,incoming}=data,t=state.t,m=state.metrics;
    const box=(title,body,note)=>`<div class="du-title">${title}</div>${body}<div class="du-note">${note}</div>`;
    const flow=(values,index)=>'<div class="du-flow">'+values.map((v,i)=>`<span class="${i===index?'now':i<index?'done':''}">${v}</span>`).join('<i>→</i>')+'</div>';
    if(detail[focus.category] && focus.category==='ip'){
      const tx=r.events.filter(e=>e.kind==='TX'&&e.seq===1&&e.t<=t);
      const h=tx.at(-1)?.header;
      return box('原报 #1　·　逐跳更新首部',flow(['PC-A','S1','R1','R7','S2','PC-B'],m.received?5:tx.length-1),
        h?`TTL　${h.ttl}　　 首部校验和　0x${C.hex(h.sum)}　　 ${tx.at(-1).from} 发出 · 交换机不减 TTL`:'源地址与目的地址分属两个 /24 网段，首帧交给网关。');
    }
    if(detail.fault && focus.category==='fault' && !focus.seq){
      const fail=r.events.find(e=>e.kind==='DROP'&&e.seq===7);
      const tx=r.events.filter(e=>e.kind==='TX'&&e.proto==='DATA'&&e.seq===7&&e.t<=t);
      return box('R1　·　主路端口检测',flow(['端口断开','度量 16','原报 #7','丢弃'],t<3000?-1:t>=fail.t?3:tx.length?2:1),
        t<3000?'主路正常。':t<fail.t?'R1 还没有学到替代路径。':'原报 #7 到达 R1 时无可用路由。');
    }
    if(detail[focus.category] && (focus.category==='split'||focus.category==='fault'&&focus.seq===14)){
      const e=split.find(e=>e.seq===focus.seq&&e.t<=t);
      if(!e)return box('原报 #'+focus.seq+'　·　前往北线出口',flow(['PC-A','S1','R1','R2'],Math.max(0,(m.packets.find(p=>p.seq===focus.seq)?.path.length||1)-1)),'原报长 1500 B，R2 出口最多容纳 620 B。');
      const events=r.events.filter(v=>v.seq===e.seq && v.t<=t);
      const buf=events.filter(v=>v.kind==='BUFFER');
      const cut=!state.up['R2-R3'];
      const expand=clamp((t-e.t)/25);
      const cells=e.fragments.map((f,i)=>{
        const sent=events.some(v=>v.kind==='TX'&&v.node==='R2'&&v.header.off===f.off);
        const arrived=buf.some(v=>v.header.off===f.off);
        const status=arrived?'已收':cut?'中断':sent?'在途':'排队';
        const c=cut?'#c8463b':colors[i];
        return `<div style="flex:${f.len-20};transform:translateY(${(1-expand)*5}px);border-color:${c};color:${arrived?'white':c};background:${arrived?c:'#fff'}">${f.len-20} B · ${status}</div>`;
      }).join('');
      return box('原报 #'+e.seq+'　·　'+(cut?'链路中断':buf.length===3?'PC-B 重组完成':'PC-B 已收 '+buf.length+' / 3 片'),
        '<div class="du-parts" style="gap:'+(expand*9)+'px">'+cells+'</div>',cut?'前两片已发出，第三片还在排队。三片都无法抵达 R3。':'载荷按 8 B 对齐　·　片偏移 '+e.fragments.map(f=>f.off).join(' / ')+'　·　首部不计入偏移');
    }
    if(detail[focus.category] && (focus.category==='rip'||focus.category==='repair')){
      const v=changes.findLast(e=>e.node==='R1'&&e.t<=t);
      const pending=state.flying.find(e=>e.proto==='RIP'&&e.to==='R1'&&e.from===focus.peer);
      const rx=incoming.findLast(e=>e.peer===focus.peer&&e.t<=t&&e.t>=focus.start);
      const d=rx?.decisions.find(d=>d.prefix===prefix);
      const label=focus.peer+' → R1　·　距离向量更新';
      if(d) return box(label,flow(['通告 '+d.reported,'链路代价 +1','候选 '+d.candidate,'本地 '+d.next.metric],Math.min(3,Math.floor((t-rx.t)/42))),
        d.candidate===16?'度量 16 表示不可达，候选值以 16 为上限。':sec(rx.t)+' s　'+d.reason);
      return box(label,flow(['邻居通告','接收','计算度量','更新表项'],pending?0:-1),
        pending?'报文在途，R1 仍保留上一次的路由状态。':'等待邻居通告。当前度量 '+(v?.next.metric??2)+'，直连目的网段计为 1。');
    }
    const v=changes.findLast(e=>e.t<=t&&e.node==='R1');
    return box('R1　·　到目的网段的度量变化',flow([String(route({routes:r.initial.routes},'R1').metric),...changes.filter(e=>e.node==='R1'&&e.t<=t).map(e=>String(e.next.metric))],changes.filter(e=>e.node==='R1'&&e.t<=t).length),
      v?sec(v.t)+' s　'+v.message:'直连网段度量为 1，每经一个邻居加 1，16 表示不可达。');
  }
  C.dualLesson={prepare,graph,processView,route,routers,sec,prefix};
})();

'use strict';
(() => {
  const C=globalThis.Campus;
  const {prepare,graph,processView,routers,route,sec,prefix}=C.dualLesson;
  const options={ip:'逐跳首部',rip:'RIP 选路',split:'分片重组',fault:'断链丢包',repair:'恢复回切'};
  // Each pair maps a simulation-time interval to a presentation duration.
  // The clock never skips an event when a detail layer is disabled.
  const chapters=[
    [0,'ip','主路转发','PC-A 将原报交给 R1，经过 R7 到达目的网段。',[[250,700],[600,3800],[850,950]]],
    [850,'','直连主路','R1 的下一跳是 R7。交换机转发帧，路由器转发 IP 报文。',[[2950,1800]]],
    [2950,'fault','第一次断链','R1 直接连接故障端口，可以立即撤销原路由。',[[3000,450],[3260,1350],[3376,1080],[3600,1200],[3880,500]]],
    [3880,'rip','第一次改道','R1 等待可达的邻居通告，比较到达目的 LAN 的代价。',[[4000,600],[4053,2000],[4250,1850]],'R2'],
    [4250,'split','北线分片','报文经过 R2 的小 MTU 出口，观察三片依次发送和重组。',[[4474,1550],[4514,1750],[4544,1200],[4726,2400],[4746,780],[4750,650],[5060,1480]],9],
    [5060,'','北线转发','备用路径经 R2、R3 到达 R7，原报在 R2 才分成三片。',[[6750,1550]]],
    [6750,'fault','第二次断链','注意 R2 出口。此时 R1 与 R2 的链路仍然正常。',[[6974,1100],[7000,1330],[7052,2200],[7064,500],[7400,1150]],14],
    [7400,'rip','第二次改道','R1 改从南线学习路径。比较 R4 通告的距离和 R1 的本地度量。',[[8000,1100],[8053,1900],[8250,1800],[8820,3100]],'R4'],
    [8820,'','南线转发','R1 经 R4、R5、R6 到达 R7。路径更长，沿途无需分片。',[[10950,1900]]],
    [10950,'repair','北线恢复','R2 与 R3 重新连通，R1 收到更短的路径后切回北线。',[[11000,400],[11105,1750],[11250,1450],[11760,1800]],'R2'],
    [11760,'','等待主路','北线已恢复，R1 继续使用 R2，直到主路给出更低的度量。',[[13950,1350]]],
    [13950,'repair','主路回切','R7 重新通告直连目的网段，R1 恢复经 R7 转发。',[[14000,420],[14053,1500],[14250,1450],[14600,1400]],'R7'],
    [14600,'','结果核对','检查交付数与丢失数；每份原报只统计一次。',[[16100,1500],[19000,2300]]]
  ].map(([start,category,name,note,points,arg])=>({start,category,name,note,points,peer:typeof arg==='string'?arg:null,seq:typeof arg==='number'?arg:null}));
  function timeline(detail){
    let elapsed=0;
    const rows=[{t:0,at:0}];
    for(const chapter of chapters){
      let t0=chapter.start;
      for(const [t,ms] of chapter.points){
        elapsed+=!chapter.category||detail[chapter.category]?ms:Math.min(ms,(t-t0)*1.25);
        rows.push({t,at:elapsed});t0=t;
      }
    }
    function lerp(v,a,b){
      const j=rows.findIndex(k=>k[a]>=v);
      if(j<0)return rows.at(-1)[b];
      if(!j)return 0;
      const l=rows[j-1],h=rows[j];
      return l[b]+(v-l[a])*(h[b]-l[b])/(h[a]-l[a]);
    }
    return {duration:elapsed,toTime:v=>lerp(v,'at','t'),toPlay:t=>lerp(t,'t','at')};
  }
  C.dualLesson.timeline=timeline;
  C.mountTour=(pauseEditor,edit)=>{
    const dlg=document.createElement('dialog');
    dlg.id='dualTour';
    dlg.setAttribute('aria-label','校园网双故障演示');
    const stops=[['主路',250],['断主路',3000],['选北线',4000],['分片',4474],['再断链',6994],['选南线',8000],['恢复',11000],['回切',14000],['结果',19000]];
    dlg.innerHTML=`<div class="du-shell">
      <div class="du-head"><b>校园网实验台</b><strong>七路由器双故障演示</strong>
        <span class="flex"></span><button id="duEdit">在工作台编辑</button><button id="duClose">退出演示　×</button></div>
      <div class="du-options"><b>详细动画</b>${Object.entries(options).map(([k,v])=>'<label><input type="checkbox" checked data-layer="'+k+'">'+v+'</label>').join('')}
        <span class="flex"></span><button id="duAll">全选</button><button id="duNone">全简略</button></div>
      <div class="du-grid">
        <div class="du-left">
          <div class="du-map">
            <div class="du-legend"><span>● 当前路径</span><span>● RIP 通告</span><span>× 链路中断</span><span>蓝色为原报，分片标注偏移量</span></div>
            <svg viewBox="0 -6 1120 478" role="img" aria-label="七台路由器、三条路径与实时传输" id="duMap"></svg>
          </div>
          <div id="duProcess"></div>
        </div>
        <div class="du-info">
          <div class="du-story"><small id="duMode"></small><h2 id="duTitle"></h2><p id="duCaption"></p></div>
          <div class="du-table"><b>目的网段　${prefix}</b>
            <div class="du-row"><span>设备</span><span>下一跳</span><span>度量</span></div><div id="duRoutes"></div></div>
          <div id="duStats"></div>
        </div>
      </div>
      <div class="du-rail"><div class="du-steps">${stops.map(([name,t])=>`<button data-time="${t}">${name}</button>`).join('')}</div>
        <div class="du-controls"><button id="duPlay"></button><button id="duPrev" title="上一事件">◀</button>
        <button id="duNext" title="下一事件">▶</button><output id="duTime"></output>
        <input id="duSeek" aria-label="仿真时刻（毫秒）" type="range" min="0" max="19000" step="1">
        <span>19.000 s</span><select id="duRate" aria-label="播放倍率"><option value=".5">0.5×</option><option value="1" selected>1×</option><option value="2">2×</option><option value="4">4×</option></select></div>
      </div></div>`;
    document.body.append(dlg);
    const $=id=>dlg.querySelector('#du'+id);
    const inputs=[...dlg.querySelectorAll('[data-layer]')];
    let data,detail,scale,at=0,cursor=0,playing=false,frame,last,steps;
    function render(t){
      cursor=Math.round(t);
      const s=C.stateAt(data.r,cursor),m=s.metrics;
      const focus=chapters.findLast(c=>c.start<=cursor);
      const detailed=detail[focus.category];
      $('Map').innerHTML=graph(data,s,{...detail,rip:focus.category==='repair'?detail.repair:detail.rip});
      $('Process').innerHTML=processView(data,s,focus,detail);
      $('Time').textContent=sec(cursor)+' s';
      $('Seek').value=cursor;
      $('Mode').textContent='RIPv2　/　'+(cursor===data.r.end?'全程统计':detailed?'详细慢放':focus.category?'简略播放':'路径观察');
      $('Title').textContent=cursor===data.r.end?'仿真完成':focus.name;
      let note=focus.note;
      if(cursor>=4053&&cursor<4250)note='R2 通告 3，R1 加 1 得到 4。报文改走北线。';
      if(cursor>=8053&&cursor<8820)note='R4 通告 4，R1 加 1 得到 5。南线接管，原报无需分片。';
      if(cursor>=7000&&cursor<7052)note='R2 已发现北线中断。失效通告正在去往 R1，R1 仍指向 R2。';
      if(cursor>=7052&&cursor<8000)note='R1 收到 R2 通告的 16，撤销北线路由。南线尚未接管。';
      if(cursor>=11000&&cursor<11105)note='北线已经接通，R1 还在使用南线。';
      if(cursor>=14000&&cursor<14053)note='主路已经接通，R1 还在使用北线。';
      if(cursor>=16100)note='丢失原报 '+m.packets.filter(p=>p.reason).map(p=>'#'+p.seq).join('、')+'。其中 #14 在传输途中遭遇断链。';
      $('Caption').textContent=note;
      $('Routes').innerHTML=routers.map(id=>{
        const a=route(s,id),hot=data.changes.some(e=>e.node===id&&e.t<=cursor&&cursor-e.t<380);
        return `<div class="du-row ${!a?.active?'bad':hot?'flash':id==='R1'?'main':''}"><b>${id}</b><span>${a?.active?a.peer||'直连':'不可达'}</span><b>${a?.metric??'—'}</b></div>`;
      }).join('');
      $('Stats').innerHTML=[['发出',m.sent],['交付',m.received],['丢失',m.lost],['分片',m.fragments]].map(([k,v])=>`<span>${k}<b>${v}</b></span>`).join('');
      for(const b of dlg.querySelectorAll('[data-time]'))b.classList.toggle('current',+b.dataset.time===(stops.findLast(p=>p[1]<=cursor)||stops[0])[1]);
      $('Prev').disabled=cursor===0;$('Next').disabled=cursor>=data.r.end;
    }
    function halt(){
      playing=false;cancelAnimationFrame(frame);
      $('Play').textContent=cursor>=data.r.end?'↻ 重播':'▶ 播放';
    }
    function go(t){at=scale.toPlay(t);render(t);halt();}
    function tick(now){
      if(!playing)return;
      at=Math.min(scale.duration,at+Math.max(0,now-last)*Number($('Rate').value));last=now;
      render(scale.toTime(at));
      if(at>=scale.duration)halt();else frame=requestAnimationFrame(tick);
    }
    function play(){
      if(playing)return halt();
      if(cursor>=data.r.end)go(0);
      playing=true;last=performance.now();$('Play').textContent='Ⅱ 暂停';frame=requestAnimationFrame(tick);
    }
    function config(){
      detail=Object.fromEntries(inputs.map(el=>[el.dataset.layer,el.checked]));
      scale=timeline(detail);at=scale.toPlay(cursor);last=performance.now();render(cursor);
    }
    function step(n){go(n>0?steps.find(t=>t>cursor)??data.r.end:steps.findLast(t=>t<cursor)??0);}
    $('Next').onclick=()=>step(1);$('Prev').onclick=()=>step(-1);
    $('Play').onclick=play;$('Seek').oninput=()=>go(+$('Seek').value);
    for(const b of dlg.querySelectorAll('[data-time]'))b.onclick=()=>go(+b.dataset.time);
    for(const el of inputs)el.onchange=config;
    for(const id of ['All','None'])$(id).onclick=()=>{for(const el of inputs)el.checked=id==='All';config();};
    $('Close').onclick=()=>dlg.close();
    $('Edit').onclick=()=>{
      dlg.close();
      const classroom=document.getElementById('classroom');
      if(classroom?.open)classroom.close();
      edit();
    };
    dlg.onclose=halt;
    dlg.addEventListener('keydown',e=>{
      e.stopPropagation();
      if(e.target.matches('input,select')||e.altKey||e.ctrlKey)return;
      if(e.key===' '){e.preventDefault();play();}
      if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();step(e.key==='ArrowLeft'?-1:1);}
    });
    return ()=>{
      pauseEditor();data=prepare();
      steps=[...new Set(data.r.events.map(e=>e.t))];
      cursor=0;config();dlg.showModal();play();
    };
  };
})();
