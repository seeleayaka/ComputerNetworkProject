'use strict';
(() => {
  const C=globalThis.Campus,$=id=>document.getElementById(id);
  const icons={
    network:'M5 18v-5h14v5m-7-5V8 M8 2h8v6H8zM2 17h6v5H2zm14 0h6v5h-6z',
    help:'M22 12A10 10 0 1 1 2 12a10 10 0 1 1 20 0 M9 9a3 3 0 1 1 5 2.3C12.7 12.1 12 13 12 14m0 3h.01',
    book:'M12 6C9 4 5 4 2 4v15c4 0 7 0 10 2 3-2 6-2 10-2V4c-3 0-7 0-10 2v15',
    open:'M2 19V5h8l2 3h8v3M2 19l3-8h17l-3 8z',save:'M4 3h12l5 5v13H3V3zM7 3v6h9V3M7 20v-7h10v7',
    undo:'M9 5 3 11l6 6m-5-6h10c5 0 7 3 7 8',redo:'m15 5 6 6-6 6m5-6H10c-5 0-7 3-7 8',
    cursor:'M5 2v18l5-5 4 7 4-2-4-7h7z',
    host:'M2 4h20v13H2zM12 17v4m-6 0h12M5 8l3 2-3 2m5 0h4',
    switch:'M2 10l3-5h14l3 5v8H2zM2 10h20M5 14h1m3 0h1m3 0h1m3 0h1',
    router:'M2 8a10 5 0 0 1 20 0v8a10 5 0 0 1-20 0zM2 8a10 5 0 0 0 20 0M7 10l10-4M7 6l10 4',
    wire:'M2 17h5v5H2zm15-15h5v5h-5zM7 17l10-10',
    trash:'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
    cut:'M9 13H3v7h7v-4m5-5h6V4h-7v4M8 8l-4-4m4 7H3m8-4V2m5 14 4 4m-4-7h5m-8 4v5',
    mail:'M2 5h20v14H2zM3 6l9 8 9-8',
    finish:'M4 4l12 8-12 8zm16 0v16',export:'M3 14v6h18v-6M12 3v13m-5-5 5 5 5-5',
    down:'m5 9 7 7 7-7',minus:'M5 12h14',plus:'M5 12h14M12 5v14',
    leftpanel:'M2 4h20v16H2zM9 4v16M5 8h1m-1 4h1',rightpanel:'M2 4h20v16H2zM15 4v16m3-12h1m-1 4h1',
    collapse:'m12 6-6 6 6 6m6-12-6 6 6 6',expandright:'m6 6 6 6-6 6m6-12 6 6-6 6',
    fit:'M9 3H3v6M15 3h6v6M3 15v6h6m6 0h6v-6M9 9h6v6H9z',
    expand:'M5 10V5h5m4 0h5v5M5 14v5h5m4 0h5v-5',
    reset:'M4 11a8.5 8.5 0 1 1 1 6M4 5v6h6',play:'M6 3l14 9-14 9z',pause:'M6 4h4v16H6zm8 0h4v16h-4z',
    prev:'M6 4v16m12-16L8 12l10 8z',step:'M18 4v16M6 4l10 8-10 8z',
    x:'M5 5l14 14M5 19 19 5',edit:'m4 16 12-12 4 4-12 12-5 1zM14 6l4 4'
  };
  const icon=name=>'<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="'+icons[name]+'"/></svg>';
  const $$=sel=>[...document.querySelectorAll(sel)];
  $$('[data-icon]').forEach(e=>e.innerHTML=icon(e.dataset.icon));
  const esc=v=>String(v??'').replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[x]);
  const fmt=ms=>ms==null?'—':(ms/1000).toFixed(3);
  const hex=n=>'0x'+C.hex(n,4);
  const names={host:'主机',switch:'交换机',router:'路由器'};
  const edgeLabel=l=>l.a+' ↔ '+l.b;
  const online=location.protocol==='http:' && location.hostname==='127.0.0.1';
  const S={C,$,$$,esc,fmt,hex,names,edgeLabel,icon,time:0,tool:'select',selected:'R1',view:'topo',
    check:'device',log:'events',part:0,chosen:null,seq:null,playing:false,busy:false,
    router:'R1',zoom:1,calc:'ip',outlet:'R2-R3/a'};
  const history=[],future=[];
  let nextFrame,stopTime=null,lastFrame=0,noticeTimer=0,renderUntil=-1,lastRender=-1;
  const menu=$('menu'),dlg=$('dialog');
  function msg(text,error=false) {
    const target=$('toast');
    target.textContent=text;target.classList.toggle('error',error);
    target.hidden=false;clearTimeout(noticeTimer);noticeTimer=setTimeout(()=>{target.hidden=true;},error?5400:2700);
  }
  function dialog(title,content) {
    pause();$('dt').textContent=title;
    $('db').innerHTML=content;
    if (!dlg.open) dlg.showModal();
  }
  function mark(selector,attribute,value) {
    for (const button of $$(selector)) button.setAttribute('aria-selected',button.dataset[attribute]===value);
  }
  function pickOption(el,options,value) {
    el.innerHTML=options.map(([v,label])=>'<option value="'+esc(v)+'">'+esc(label)+'</option>').join('');
    el.value=value??'';
  }
  function updateFields() {
    const {spec,plan}=S.run,{settings:s}=spec;
    const nodes=Object.values(plan.nodes),links=Object.values(plan.links);
    const hosts=nodes.filter(n=>n.type==='host').map(h=>[h.id,h.id]);
    const rs=nodes.filter(n=>n.type==='router').map(r=>[r.id,r.id]);
    if (!rs.some(([id])=>id===S.router)) S.router=S.run.context.gateway||rs[0]?.[0]||null;
    pickOption($('which'),rs,S.router);
    for (const id of ['source','target']) pickOption($(id),hosts,s[id]);
    pickOption($('fault'),[['','不设置'],...links.map(l=>[l.id,edgeLabel(l)])],s.fault);
    const outs=links.filter(l=>l.medium==='p2p').flatMap(l=>[[l.id+'/a',l.a+' → '+l.b],[l.id+'/b',l.b+' → '+l.a]]);
    if (!outs.some(([id])=>id===S.outlet)) S.outlet=outs[0]?.[0]||null;
    pickOption($('bottleneck'),outs,S.outlet);
    updateMtu();
    for (const el of $$('[data-set]')) {
      const k=el.dataset.set;
      if (el.type==='checkbox') el.checked=s[k];
      else if (el.type==='number') el.value=['down','up','period'].includes(k)?s[k]/1000:s[k];
    }
    $('auto').disabled=!s.fault;
    $('down').disabled=$('up').disabled=!s.auto;
    $('period').disabled=!s.rip;
    $('hints').textContent=plan.warnings.join('。');
    $('hints').classList.toggle('warn',!!plan.warnings.length);
    const switches=S.run.events.filter(e=>e.kind==='LINK');
    $('marks').innerHTML=switches.map(e=>'<b style="left:'+(e.t/S.run.end*100)+'%"></b>').join('');
    $('seek').max=S.run.end;
    const probes=S.run.events.filter(e=>e.kind==='TX' && e.proto==='DATA');
    const first=probes.find(e=>e.link===s.fault)??probes[0];
    const down=switches.find(e=>e.node===s.fault && !e.up);
    const back=switches.find(e=>e.node===s.fault && e.up);
    const split=S.run.events.find(e=>e.kind==='SPLIT');
    const mid=e=>e?e.t+Math.floor(e.delay/2):null;
    const aft=back && probes.find(e=>e.t>back.t && e.link===s.fault);
    let showSplit=split?.t;
    if (split) {
      const emitted=probes.filter(e=>e.seq===split.seq && e.from===split.node && e.t>=split.t);
      if (emitted.length) {
        const exit=emitted[0].t+emitted[0].delay;
        showSplit=Math.floor((Math.min(exit,emitted[Math.min(2,emitted.length-1)].t)+exit)/2);
        if (showSplit>=exit) showSplit=mid(emitted[0]);
      }
    }
    S.jumps={normal:mid(first),down:down?.t,split:showSplit,up:mid(aft)??back?.t};
    for (const b of $$('[data-jump]')) {
      const t=S.jumps[b.dataset.jump];
      b.disabled=t==null;b.title=t==null?'本轮未发生该事件':'定位到 '+fmt(t)+' s';
    }
  }
  function updateMtu() {
    const [id,dir]=(S.outlet??'').split('/'),l=S.run.plan.links[id];
    $('mtu').value=l?.[dir==='b'?'backMtu':'mtu']??'';
    $('mtu').disabled=$('bottleneck').disabled=!l;
  }
  function clearFocus() {
    S.seq=null;S.part=0;S.chosen=null;S.headerEvent=null;
    S.inspect?.reset();
  }
  function activeLink() {
    const id=S.selected;
    return (id && S.run.plan.links[id]) || S.run.plan.links[S.run.spec.settings.fault];
  }
  function buttons() {
    const link=activeLink(),on=link && S.live.up[link.id];
    $('toggle').disabled=!link;
    $('toggle').title=link?edgeLabel(link)+' · '+(on?'断开':'恢复'):'请选中一条链路';
    $('toggle').querySelector('span').textContent=on || !link?'断开链路':'恢复链路';
    $('toggle').querySelector('i').innerHTML=icon(on || !link?'cut':'wire');
    for (const t of ['undo','redo','remove']) {
      const btn=document.querySelector('[data-do="'+t+'"]');
      btn.disabled=t==='undo'?!history.length:t==='redo'?!future.length:!S.selected;
    }
    $('one').disabled=!S.run.metrics.sent;
    $('prev').disabled=S.time===0;
    $('step').disabled=S.time>=S.run.end;
    $('play').querySelector('span').textContent=S.playing?'暂停':'运行';
    $('play').querySelector('i').innerHTML=icon(S.playing?'pause':'play');
    $('state').textContent=S.busy?'计算中':S.playing?'运行中':S.time>=S.run.end?'已完成':S.time===0?'就绪':'已暂停';
  }
  function render(force=true) {
    if (!S.run) return;
    S.time=Math.max(0,Math.min(S.time,S.run.end));
    const cursor=Math.floor(S.time);
    $('seek').value=cursor;
    $('clock').textContent=fmt(cursor)+' s';
    if (force || cursor<lastRender || cursor>=renderUntil || Math.abs(cursor-lastRender)>=90) {
      S.live=C.stateAt(S.run,cursor);
      const n=S.run.events.find(e=>e.t>cursor);
      renderUntil=n?.t??Infinity;
      lastRender=cursor;
      buttons();
      if (S.view==='topo') S.canvas.draw(force);
      if (S.view==='calc') S.inspect.calc(force);
      if (S.view==='plots') S.charts.plots(force);
      S.inspect.panel(force);S.inspect.logs(force);S.charts.mini();
      const m=S.live.metrics;
      const last=S.run.events.findLast(e=>e.t<=cursor && ['SEND','FORWARD','SPLIT','BUFFER','REASSEMBLED','DELIVER','DROP','LINK','ROUTE'].includes(e.kind));
      const ns=Object.values(S.run.plan.nodes);
      const count=k=>ns.filter(n=>n.type===k).length;
      $('notice').textContent=last?last.node+'　'+last.message:'选择设备查看配置，双击编辑。拖入设备或点击两端连线。';
      $('sums').textContent='主机 '+count('host')+'　交换机 '+count('switch')+'　路由器 '+count('router')+'　链路 '+Object.keys(S.run.plan.links).length+
        '　│　发送 '+m.sent+'　接收 '+m.received+'　丢失 '+m.lost+'　分片 '+m.fragments;
    }
    if (S.view==='topo') S.canvas.animate();
  }
  function pause() {
    S.playing=false;stopTime=null;cancelAnimationFrame(nextFrame);
    if (S.live) buttons();
  }
  function seek(t,reset=true) {
    pause();
    if (reset) clearFocus();
    S.time=t;
    render();
  }
  function frame(now) {
    if (!S.playing) return;
    const limit=stopTime??S.run.end;
    S.time=Math.min(limit,S.time+Math.min(100,Math.max(0,now-lastFrame))*Number($('speed').value));
    lastFrame=now;
    if (S.time>=limit) {pause();render();return;}
    render(false);
    nextFrame=requestAnimationFrame(frame);
  }
  function play(until=null) {
    if (S.busy || !S.run) return;
    if (S.playing) {pause();render();return;}
    if (S.time>=S.run.end) S.time=0;
    if (until===null) clearFocus();
    S.playing=true;stopTime=until;lastFrame=performance.now();
    render();nextFrame=requestAnimationFrame(frame);
  }
  function step(dir) {
    const t=dir>0?S.run.events.find(e=>e.t>Math.floor(S.time))?.t:S.run.events.findLast(e=>e.t<Math.floor(S.time))?.t;
    seek(t??(dir>0?S.run.end:0));
  }
  function one() {
    pause();
    const data=S.run.metrics.packets.map(p=>({...p,end:S.run.events[p.events.at(-1)].t}));
    const p=data.find(p=>p.end>S.time)??data[0];
    if (!p) return;
    if (S.time>=p.end || S.time<p.sent) S.time=p.sent;
    clearFocus();S.seq=p.seq;S.check='packet';switchView('topo');
    play(p.end);
  }
  function switchView(view) {
    S.view=view;
    mark('[data-view]','view',view);
    $('plane').hidden=$('scalers').hidden=view!=='topo';
    $('calc').hidden=view!=='calc';$('plots').hidden=view!=='plots';
    if (view!=='topo') {pause();setTool('select');}
    if (view==='calc') S.inspect.reset();
    render();
  }
  function setTool(tool) {
    S.tool=tool;
    if (!S.run) return;
    if (tool!=='select' && S.view!=='topo') switchView('topo');
    if (tool!=='select') pause();
    S.canvas.clearWire();
    for (const btn of $$('[data-tool]')) btn.setAttribute('aria-pressed',String(btn.dataset.tool===tool));
  }
  function side(name,open) {
    const work=$('work');
    const want=open??work.classList.contains('no-'+name);
    work.classList.toggle('no-'+name,!want);
    if (want && innerWidth<=990) work.classList.add('no-'+(name==='left'?'right':'left'));
  }
  function pick(id,show=false) {
    S.selected=id;S.check='device';
    if (S.run.plan.nodes[id]?.type==='router') {
      S.router=id;$('which').value=id;
    }
    if (S.run.plan.links[id]?.medium==='p2p') {
      S.outlet=id+'/a';$('bottleneck').value=S.outlet;updateMtu();
    }
    if (show || (id && innerWidth>1220)) side('right',true);
    render();
  }
  const remember=()=>({spec:S.run.spec,time:S.time,selected:S.selected,outlet:S.outlet});
  function savePrevious() {
    if (S.run) history.push(remember());
    if (history.length>50) history.shift();
    future.length=0;
  }
  async function load(spec,options={}) {
    if (S.busy) return false;
    pause();
    S.busy=true;document.body.classList.add('busy');
    try {
      let run;
      if (online) {
        const response=await fetch('/api/run',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(spec)});
        const body=await response.json();
        if (!response.ok) throw Error(body.error||'仿真服务未返回有效结果');
        run=body;
      } else {
        run=C.simulate(spec);
      }
      if (options.remember!==false) savePrevious();
      S.run=run;
      S.time=Math.max(0,Math.min(options.time??S.time,run.end));
      S.live=C.stateAt(run,S.time);
      if ('selected' in options) S.selected=options.selected;
      if (!run.plan.nodes[S.selected] && !run.plan.links[S.selected]) S.selected=null;
      if ('outlet' in options) S.outlet=options.outlet;
      if (options.fit) {
        S.router=run.context.gateway??S.selected;
        S.canvas.fit();
      }
      $('engine').textContent=online?'Node.js 本机后端':'离线仿真内核';
      S.busy=false;
      clearFocus();updateFields();setTool('select');
      render();
      if (options.note) msg(options.note);
      return true;
    } catch (e) {
      if (!(e instanceof Error) || e.name==='TypeError' || e.name==='ReferenceError') console.error(e);
      if (S.run) updateFields();
      const text=e.message==='Failed to fetch'?'无法连接本机后端，请重新启动服务，或直接打开离线版。':e.message;
      if (dlg.open && $('form-error')) $('form-error').textContent=text;
      else msg(text,true);
      if (!S.run) {$('notice').textContent=text;$('engine').textContent='仿真未就绪';}
      return false;
    } finally {
      S.busy=false;document.body.classList.remove('busy');
      if (S.live) buttons();
    }
  }
  async function undo(back) {
    const take=back?history:future, give=back?future:history;
    if (!take.length || S.busy) return;
    const previous=remember(),dest=take.at(-1);
    if (await load(dest.spec,{...dest,remember:false})) {
      take.pop();give.push(previous);buttons();
    }
  }
  function copy() {return structuredClone(S.run.spec);}
  function newId(spec,prefix) {
    const all=new Set([...spec.topology.nodes,...spec.topology.links].map(x=>x.id));
    let n=1;
    while (all.has(prefix+n)) n++;
    return prefix+n;
  }
  function reselect(spec) {
    const hosts=spec.topology.nodes.filter(n=>n.type==='host').map(n=>n.id),s=spec.settings;
    if (!hosts.includes(s.source)) s.source=hosts.find(id=>id!==s.target)??hosts[0]??null;
    if (s.source===s.target || !hosts.includes(s.target)) s.target=hosts.find(id=>id!==s.source)??null;
    if (!spec.topology.links.some(l=>l.id===s.fault)) {
      s.fault=spec.topology.links.find(l=>spec.topology.nodes.filter(n=>n.type==='router' && [l.a,l.b].includes(n.id)).length===2)?.id??null;
      s.auto=false;
    }
    spec.actions=spec.actions.filter(a=>spec.topology.links.some(l=>l.id===a.link));
  }
  function add(type,x,y) {
    const next=copy(),id=newId(next,{host:'PC-',router:'R',switch:'S'}[type]);
    x=Math.max(40,Math.min(3960,Math.round(x)));
    y=Math.max(40,Math.min(2340,Math.round(y)));
    if (next.topology.nodes.some(n=>Math.hypot(n.x-x,n.y-y)<70)) {
      msg('离现有设备太近，请在空白处放置');return;
    }
    next.topology.nodes.push({id,type,x,y});
    reselect(next);
    load(next,{selected:id,note:'已放置 '+id+'，按 L 选择连线工具'}).then(ok=>{if(ok) pick(id);});
  }
  function move({id,x,y}) {
    if (S.busy) return;
    const next=copy(),node=next.topology.nodes.find(n=>n.id===id);
    if (next.topology.nodes.some(n=>n!==node && Math.hypot(n.x-x,n.y-y)<54)) {
      S.canvas.draw(true);S.canvas.animate();msg('请给设备留出间距');return;
    }
    if (!node || (node.x===x && node.y===y)) return;
    savePrevious();
    node.x=x;node.y=y;
    // Pure geometry changes do not change the event stream or the cursor.
    S.run={...S.run,spec:next};pick(id);
  }
  async function connect(a,b) {
    const next=copy(),id=newId(next,'L');
    next.topology.links.push({id,a,b,delay:50});
    reselect(next);
    const ok=await load(next,{selected:id,note:a+' ↔ '+b+' 已接通'});
    if (ok) pick(id);
  }
  async function remove() {
    const id=S.selected;
    if (!id) return;
    const next=copy(),t=next.topology;
    t.nodes=t.nodes.filter(n=>n.id!==id);
    t.links=t.links.filter(l=>![l.id,l.a,l.b].includes(id));
    reselect(next);
    await load(next,{selected:null,note:'已删除 '+id+'，按 Ctrl+Z 可撤销'});
  }
  async function toggle() {
    const l=activeLink();
    if (!l || S.busy) return;
    const up=!S.live.up[l.id],cursor=Math.floor(Math.min(90000,S.time));
    if (cursor!==Math.floor(S.time)) {msg('请先把时间轴移回 90 s 内');return;}
    const spec=C.toggleAt(S.run.spec,l.id,cursor,up);
    const tip=(up?'已恢复 ':'已断开 ')+edgeLabel(l)+'，按空格继续';
    await load(spec,{selected:l.id,time:cursor,note:tip});
  }
  function edit(id) {
    const n=S.run.plan.nodes[id],l=S.run.plan.links[id];
    if (!n && !l) return;
    pick(id);
    const field=(title,key,val,type='text')=>'<label>'+esc(title)+'<input id="edit-'+key+'" name="'+key+'" type="'+type+'" value="'+esc(val)+'" maxlength="24"></label>';
    const node=S.run.spec.topology.nodes.find(item=>item.id===id);
    const ppp=l?.medium==='p2p';
    let inner='';
    if (n) {
      inner=field('设备编号','id',id);
      if (n.type==='host') inner+=field('IPv4 地址','ip',node.ip??'')+field('前缀长度','bits',n.bits,'number')+field('默认网关','gateway',node.gateway??'')+
        '<p class="hint">地址或网关留空时按接线自动分配。当前为 '+n.ip+' / '+n.bits+'，网关 '+n.gateway+'。把源主机前缀改为 16 可演示误判。</p>';
      inner+=field('横坐标','x',node.x,'number')+field('纵坐标','y',node.y,'number');
      if (n.type!=='host') inner+='<p class="hint">端口由接线生成。双击相连的线缆可编辑链路参数。</p>';
    } else {
      inner=field('单向传播时延 / ms','delay',l.delay,'number');
      if (ppp) inner+=field(l.a+' 出口 MTU / B','mtu',l.mtu,'number')+
        field(l.b+' 出口 MTU / B','backMtu',l.backMtu,'number')+
        field('PPP 网络基址 /30','net',l.net);
      inner+='<label class="tick"><input type="checkbox" name="up" '+(l.up?'checked':'')+'>初始接通</label>'+
        '<label class="tick"><input type="checkbox" name="fault" '+(id===S.run.spec.settings.fault?'checked':'')+'>设为故障链路</label>'+
        '<p class="hint">时延范围 10 至 100 ms。MTU 仅作用于对应出口。修改初始状态会重算本轮。</p>';
    }
    dialog(n?names[n.type]+'属性　'+id:'链路属性　'+edgeLabel(l),
      '<form id="properties-form"><div class="inner">'+inner+'</div><div id="form-error" class="danger" role="alert"></div><div class="actions"><button type="button" class="plain" id="cancel">取消</button><button class="primary">应用</button></div></form>');
    $('cancel').onclick=()=>dlg.close();
    $('properties-form').onsubmit=async e=>{
      e.preventDefault();
      const f=Object.fromEntries(new FormData(e.currentTarget)),next=copy(),s=next.settings;
      let selected=id;
      if (n) {
        const d=next.topology.nodes.find(item=>item.id===id);
        selected=f.id.trim();d.id=selected;d.x=+f.x;d.y=+f.y;
        if (n.type==='host') {
          d.bits=+f.bits;
          for (const key of ['ip','gateway']) {
            if (f[key].trim()) d[key]=f[key].trim();else delete d[key];
          }
        }
        for (const edge of next.topology.links) {
          if (edge.a===id) edge.a=selected;
          if (edge.b===id) edge.b=selected;
        }
        for (const key of ['source','target']) if (s[key]===id) s[key]=selected;
      } else {
        const edge=next.topology.links.find(item=>item.id===id);
        edge.delay=+f.delay;edge.up=!!f.up;
        if (ppp) Object.assign(edge,{net:f.net.trim(),mtu:+f.mtu,backMtu:+f.backMtu});
        if (f.fault) s.fault=id;
        else if (s.fault===id) {s.fault=null;s.auto=false;}
      }
      if (await load(next,{selected,note:'已重新计算'})) {dlg.close();pick(selected);}
    };
  }
  function exportFile(name,content,type='application/json') {
    const url=URL.createObjectURL(new Blob([content],{type:type+';charset=utf-8'}));
    const a=document.createElement('a');a.href=url;a.download=name;a.click();
    setTimeout(()=>URL.revokeObjectURL(url),30000);
  }
  function showHelp() {
    dialog('实验说明',`
      <h4>演示断链、改道和分片</h4>
      <ol>
        <li>点“主路”，在 R1 查看目的网段的下一跳。点“断链”，观察主线上红色断点，选择下方“RIP 更新”检查不可达通告。</li>
        <li>点“分片”定位本轮实际分片。在“协议计算”核对每片的长度、MF、偏移和首部校验。蓝色信封下方的数字是片偏移，单位为 8 B。</li>
        <li>按空格继续，查看末端重组。点“回切”，再“运行到底”，在“实验曲线”对照三阶段结果。</li>
      </ol>
      <h4>重新搭建校园网</h4>
      <p>单击设备工具再点画布，或从工具栏拖入。按 L 依次点击两个端点。主机使用单网卡，一个局域网可接一个网关。双击设备修改地址与编号，双击线路修改时延和两端 MTU。拖动空白处平移，用滚轮缩放。</p>
      <h4>计算方式</h4>
      <p>每次改变参数都会从初始条件重算。手动断开或恢复会接管该链路之后的计划。“导出数据”保存完整一轮，含尚未播放的部分。采样使用仿真时钟，播放倍率不影响结果。选“文件 → 保存工程”可下次复算。</p>
      <p class="hint">空格 运行或暂停　← / → 按事件步进　Home 复位　F 适应　Esc 取消　Delete 删除　Ctrl+Z 撤销</p>`);
  }
  function menuState(open) {menu.hidden=!open;$('file').setAttribute('aria-expanded',String(open));}
  const dispatch={
    open:()=>{$('upload').value='';$('upload').click();},
    save:()=>exportFile('校园网工程.json',JSON.stringify(S.run.spec,null,2)),
    csv:()=>exportFile('逐包实验记录.csv',C.packetCsv(S.run.metrics),'text/csv'),
    trace:()=>exportFile('仿真事件.json',JSON.stringify(S.run)),
    undo:()=>undo(true),redo:()=>undo(false),remove,
    minus:()=>S.canvas.zoom(1/1.2),plus:()=>S.canvas.zoom(1.2),scale:()=>S.canvas.resetZoom(),fit:()=>{S.canvas.fit();S.canvas.draw(true);},
    maximize:()=>document.querySelector('main').classList.toggle('big'),
    closeleft:()=>side('left',false),closeright:()=>side('right',false),
    clear:()=>{const next=copy();next.actions=[];load(next,{note:'手动操作已清除'});}
  };
  async function template(preset) {
    const next=C.project(preset);
    if (await load(next,{time:preset==='blank'?0:preset==='lan'?280:925,fit:true,
      selected:preset==='lan'?'S1':preset==='blank'?null:'R1',outlet:'R2-R3/a'})) {
      S.check='device';S.log='events';S.calc='ip';switchView('topo');
    }
  }
  function jump(k) {
    const t=S.jumps[k];if (t==null) return;
    pause();clearFocus();
    S.time=t;
    if (k==='split') {
      const ev=S.run.events.find(e=>e.kind==='SPLIT');
      S.seq=ev.seq;S.selected=ev.node;S.chosen=ev.n;S.check='packet';S.calc='split';S.log='packets';
    } else {
      S.check='device';S.log=k==='down'?'routes':'events';
      S.selected=S.router=S.run.context.gateway??S.run.spec.settings.source;
      if (S.router) $('which').value=S.router;
    }
    switchView('topo');
  }

  Object.assign(S,{msg,dialog,load,pick,edit,move,connect,setTool,add,render,pause,seek,play,step,switchView,
    clearFocus,buttons,mark,side,jump,activeLink,toggle,exportFile});
  S.canvas=C.mountCanvas(S);S.inspect=C.mountInspector(S);S.charts=C.mountCharts(S);
  $('file').onclick=()=>menuState(menu.hidden);
  document.addEventListener('click',e=>{
    if (!e.target.closest('#file')) menuState(false);
    const btn=e.target.closest('[data-do]');
    if (!btn || !S.run || S.busy) return;
    const k=btn.dataset.do;
    if (Object.hasOwn(dispatch,k)) dispatch[k]();else if (['blank','campus','lan','teaching','dual'].includes(k)) template(k);
  });
  $('upload').onchange=async()=>{
    const f=$('upload').files[0];
    if (!f) return;
    try {
      if (f.size>1024*1024) throw Error('工程大小不能超过 1 MiB');
      const spec=JSON.parse(await f.text());
      if (await load(spec,{time:0,fit:true,selected:null,note:'已从工程输入重建仿真'})) switchView('topo');
    } catch (err) {msg(err instanceof SyntaxError?'请选择有效的 JSON 工程文件':err.message,true);}
  };
  for (const b of $$('[data-tool]')) {
    b.onclick=()=>{if (S.run) setTool(b.dataset.tool);};
    b.ondragstart=e=>{
      if (!b.draggable || !S.run) return;
      pause();switchView('topo');e.dataTransfer.setData('application/x-campus-device',b.dataset.tool);
      e.dataTransfer.effectAllowed='copy';
    };
  }
  for (const b of $$('[data-view]')) b.onclick=()=>switchView(b.dataset.view);
  for (const b of $$('[data-jump]')) b.onclick=()=>jump(b.dataset.jump);
  for (const el of $$('[data-set]')) el.onchange=()=>{
    if (!S.run) return;
    const spec=copy(),s=spec.settings,k=el.dataset.set,prev=s[k];
    let v=el.type==='number'?el.valueAsNumber:el.type==='checkbox'?el.checked:el.value||null;
    if (['down','up','period'].includes(k)) v=Math.round(v*1000);
    if (k==='source' && v===s.target) s.target=prev;
    if (k==='target' && v===s.source) s.source=prev;
    if (k==='auto' || k==='fault') spec.actions=spec.actions.filter(a=>a.link!==(k==='fault'?v:s.fault));
    s[k]=v;
    load(spec);
  };
  $('bottleneck').onchange=()=>{
    S.outlet=$('bottleneck').value;
    updateMtu();
    S.selected=S.outlet.split('/')[0];S.check='device';render();
  };
  $('mtu').onchange=()=>{
    if (!S.outlet) return;
    const [id,dir]=S.outlet.split('/'),next=copy();
    next.topology.links.find(l=>l.id===id)[dir==='b'?'backMtu':'mtu']=$('mtu').valueAsNumber;
    load(next,{selected:id});
  };
  $('leftbtn').onclick=()=>side('left');$('rightbtn').onclick=()=>side('right');
  $('help').onclick=showHelp;$('close').onclick=()=>dlg.close();
  $('toggle').onclick=toggle;$('complete').onclick=()=>{seek(S.run.end);};
  $('control').onchange=()=>S.canvas.animate();$('one').onclick=one;
  $('reset').onclick=()=>seek(0);$('play').onclick=()=>play();
  $('prev').onclick=()=>step(-1);$('step').onclick=()=>step(1);
  $('seek').oninput=()=>seek(Number($('seek').value));
  const divider=$('divider'),main=document.querySelector('main');
  divider.onpointerdown=e=>{main.classList.remove('big');divider.setPointerCapture(e.pointerId);};
  divider.onpointermove=e=>{
    if (!divider.hasPointerCapture(e.pointerId)) return;
    const r=main.getBoundingClientRect();
    main.style.setProperty('--bottom',Math.max(75,Math.min(r.height-210,r.bottom-e.clientY))+'px');
  };
  document.addEventListener('keydown',e=>{
    if (!S.run || e.altKey || dlg.open || e.isComposing || S.busy) return;
    if (e.key==='Escape') {menuState(false);setTool('select');return;}
    if (e.target.matches('input,textarea,select,[contenteditable]')) return;
    const key=e.key.toLowerCase(),ctrl=e.ctrlKey||e.metaKey;
    const action=ctrl?({o:dispatch.open,s:dispatch.save,z:e.shiftKey?dispatch.redo:dispatch.undo,y:dispatch.redo})[key]:
      ({' ':()=>play(),arrowleft:()=>step(-1),arrowright:()=>step(1),home:()=>seek(0),
        delete:remove,l:()=>setTool('wire'),f:dispatch.fit,f1:showHelp})[key];
    if (action && typeof action==='function') {e.preventDefault();action();}
  });
  function responsive() {
    side('left',innerWidth>990);side('right',innerWidth>1220);
  }
  for (const query of ['(max-width: 990px)','(max-width:1220px)']) matchMedia(query).onchange=responsive;
  responsive();
  const tour=C.mountTour(()=>{pause();render();},()=>template('dual'));
  $('tourOpen').onclick=tour;
  const classroom=C.mountClass(()=>{pause();render();},tour);
  $('classOpen').onclick=classroom;
  template('campus').then(()=>{
    if(location.hash==='#demo') tour();
    else if(location.hash==='#lessons'||document.body.hasAttribute('data-lessons')) classroom();
  });
})();
