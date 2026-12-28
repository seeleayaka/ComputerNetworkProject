'use strict';
(() => {
  const C=globalThis.Campus;
  // Walk next hops already installed by RIP. LAN tracing is only a drawing aid.
  function visiblePath(run,state) {
    const {plan,spec}=run, {source,target}=spec.settings, ids=new Map();
    const src=plan.nodes[source],dst=plan.nodes[target];
    if (!src || !dst) return ids;
    function lan(a,b,first=null) {
      if (!a || !b) return false;
      const q=[[a,[]]],seen=new Set([a]);
      for (const [current,path] of q) {
        if (current===b) {
          for (const [link,id] of path) ids.set(link,id);
          return true;
        }
        for (const p of plan.nodes[current].ports) {
          if (!state.up[p.link] || (current===a && first && p.name!==first)) continue;
          if (seen.has(p.peer) || (p.peer!==b && plan.nodes[p.peer].type!=='switch')) continue;
          seen.add(p.peer);
          q.push([p.peer,[...path,[p.link,current]]]);
        }
      }
      return false;
    }
    if (C.sameNet(src.ip,dst.ip,src.bits)) { lan(src.id,dst.id); return ids; }
    if (!C.sameNet(src.ip,src.gateway,src.bits)) return ids;
    let current=run.context.gateway;
    if (!lan(src.id,current)) return ids;
    const seen=new Set();
    while (current && !seen.has(current)) {
      seen.add(current);
      const best=state.routes[current]?.filter(r=>{
        const [net,bits]=r.prefix.split('/');
        return r.active && C.network(dst.ip,+bits)===net;
      }).sort((a,b)=>+b.prefix.split('/')[1]- +a.prefix.split('/')[1] || a.metric-b.metric)[0];
      if (!best) break;
      if (!best.peer) {lan(current,dst.id,best.port);break;}
      const out=plan.nodes[current].ports.find(p=>p.name===best.port);
      if (!out || !state.up[out.link]) break;
      ids.set(out.link,current);
      current=best.peer;
    }
    return ids;
  }
  C.visiblePath=visiblePath;
  const symbols=`
    <linearGradient id="case" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#fff"/><stop offset="1" stop-color="#e0e7ef"/></linearGradient>
    <linearGradient id="body" x1="0" y1="0" x2="1" y2=".15"><stop stop-color="#e1e9f1"/><stop offset=".48" stop-color="#f9fbfe"/><stop offset="1" stop-color="#c8d5e3"/></linearGradient>
    <g id="pcIcon" stroke="#324f6e" stroke-width="1.85" stroke-linejoin="round">
      <rect x="-24" y="-21" width="48" height="33" rx="3" fill="url(#case)"/>
      <path d="M-20-17H20V6H-20Z" fill="#dce9f8" stroke-width="1.25"/>
      <path d="M-5 12v5l-9 3h28l-9-3v-5" fill="#e9eef4"/>
      <path d="M-14-10l6 5-6 5M-5 0h10" fill="none" stroke-linecap="round"/>
      <circle cy="9" r="1" fill="#384f64" stroke="none"/>
    </g>
    <g id="swIcon" stroke="#324f6e" stroke-width="1.85" stroke-linejoin="round">
      <path d="M-29-5l9-12h41l8 12v19h-58z" fill="url(#case)"/>
      <rect x="-29" y="-5" width="58" height="19" rx="1.4" fill="url(#body)"/>
      <path d="M-14-13H3l-3-2m14 6H-3l3 2" fill="none" stroke-width="1.5"/>
      <path d="M-23 1h6v6h-6zM-13 1h6v6h-6zM-3 1h6v6h-6zM7 1h6v6H7zM17 1h6v6h-6z" stroke-width="1" fill="#425c76"/>
    </g>
    <g id="rtIcon" fill="url(#body)" stroke="#314f70" stroke-width="1.9" stroke-linejoin="round">
      <path d="M-26-8v15a26 12 0 0 0 52 0V-8Z"/>
      <ellipse cy="-8" rx="26" ry="12" fill="url(#case)"/>
      <path d="M-16-2l10-4h-6m6 0-2 3M16-14 6-10h6m-6 0 2-3M5-6l11 4h-6m6 0-2-4M-5-10l-11-4h6m-6 0 2 4" stroke="#205587" stroke-width="1.9" fill="none" stroke-linecap="round"/>
      <path d="M-14 9l3 1m3 1 3 .5" stroke-linecap="round" stroke-width="2"/>
    </g>
    <g id="envelope" stroke-linejoin="round" stroke-width="1.65" stroke="white" fill="#1d5a98">
      <rect x="-13" y="-9" width="26" height="18" rx="2.6"/><path d="m-12-7 12 9L12-7" fill="none"/>
    </g>`;
  C.mountCanvas=S=>{
    const {$,esc}=S,svg=$('scene'),wires=$('wires'),devices=$('devices');
    $('symbols').innerHTML=symbols;
    let camera={x:500,y:220,w:1000,h:440,z:1}, drag=null, clicked=null, ghost=null;
    let nodeMap={},lastKey='',wireStart=null,sceneRun=null;
    function setView() {
      const {x,y,w,h,z}=camera;
      svg.setAttribute('viewBox',[x-w/z/2,y-h/z/2,w/z,h/z].join(' '));
      $('scale').textContent=Math.round(z*100)+'%';
    }
    function fit() {
      const ns=S.run.spec.topology.nodes;
      const xs=ns.map(n=>n.x),ys=ns.map(n=>n.y);
      const minX=Math.min(65,...xs), maxX=Math.max(935,...xs);
      const minY=Math.min(115,...ys), maxY=Math.max(315,...ys);
      camera={x:(maxX+minX)/2,y:(maxY+minY)/2+7,w:maxX-minX+155,h:maxY-minY+197,z:1};
      setView();
    }
    function zoom(k,anchor) {
      const z=Math.min(3.2,Math.max(.38,camera.z*k));
      if (anchor) {
        camera.x=anchor.x-(anchor.x-camera.x)*camera.z/z;
        camera.y=anchor.y-(anchor.y-camera.y)*camera.z/z;
      }
      camera.z=z;
      setView();
    }
    function position(event) {
      return new DOMPoint(event.clientX,event.clientY).matrixTransform(svg.getScreenCTM().inverse());
    }
    const pos=id=>ghost?.id===id?ghost:nodeMap[id];
    const line=(a,b)=>'M'+a.x+' '+a.y+'L'+b.x+' '+b.y;
    function objectId(e) {return e.target.closest?.('[data-object]')?.dataset.object;}
    function hints() {
      const h=$('canvas-guide'), tool=S.tool;
      svg.classList.toggle('placing',tool!=='select');
      const text=tool==='select'?(S.run.spec.topology.nodes.length?'':'从工具栏拖入设备，或先选设备再点击画布'):
        tool==='wire'?(wireStart?'已选 '+wireStart+'，点击另一台设备完成连线':'点击连线的第一台设备')+'　·　Esc 退出':
        '点击画布放置'+S.names[tool]+'　·　Esc 退出';
      h.textContent=text;
      h.hidden=!text;
    }
    function edge(l,from) {
      const a=pos(l.a),b=pos(l.b),chosen=S.selected===l.id;
      const x=(a.x+b.x)/2,y=(a.y+b.y)/2,dx=b.x-a.x,dy=b.y-a.y,d=Math.hypot(dx,dy)||1;
      const up=S.live.up[l.id],main=S.run.spec.topology.links.some(item=>item.id===l.id && item.warmLast);
      const small=l.mtu<1500 || l.backMtu<1500;
      const color=from?'#245e98':'#8696a8',straight=Math.abs(dx)>Math.abs(dy)*1.25;
      let labels='',arrow='';
      const css=!up?'down':from?'path':'';
      if (l.medium==='p2p' && d>135) {
        const tx=straight?x:x+(x<camera.x?-19:19),anchor=straight?'middle':x<camera.x?'end':'start';
        const dir=l.mtu===l.backMtu?'':l.mtu<l.backMtu?l.a+' → '+l.b+' · ':l.b+' → '+l.a+' · ';
        const text=small?dir+'MTU '+Math.min(l.mtu,l.backMtu)+' B':'';
        const caption=!up?'链路已断开':main?'主链路 · MTU '+l.mtu+' B':text;
        const base=straight?y-16:y+5;
        labels='<g text-anchor="'+anchor+'">'+(caption?'<text x="'+tx+'" y="'+(base-20)+'" class="edgelabel mainlabel">'+caption+'</text>':'')+
          '<text class="edgelabel" x="'+tx+'" y="'+base+'">'+l.net+'/30</text></g>';
      }
      if (!up) arrow='<g transform="translate('+x+' '+y+')" fill="white" stroke="#a7392b" stroke-width="2.2"><circle r="10"/><path d="M-4-4 4 4M-4 4 4-4"/></g>';
      else if (from && d>85) {
        const direction=from===l.a?1:-1, rad=Math.atan2(direction*dy,direction*dx);
        const fx=x+(d/2-44)*Math.cos(rad),fy=y+(d/2-44)*Math.sin(rad);
        arrow='<path d="M-5-5 6 0-5 5z" fill="'+color+'" transform="translate('+fx+' '+fy+') rotate('+rad*180/Math.PI+')"/>';
      }
      return '<g class="edge '+css+'" tabindex="0" role="button" data-object="'+l.id+'" aria-label="链路 '+l.a+' 到 '+l.b+'">'+
        '<title>'+esc(l.a+' '+l.aPort+' ↔ '+l.b+' '+l.bPort+' · '+l.delay+' ms')+'</title>'+
        (chosen?'<path stroke="#cbddf0" stroke-width="10" d="'+line(a,b)+'"/>':'')+
        '<path class="wire" d="'+line(a,b)+'"/>'+labels+arrow+'<path stroke="transparent" stroke-width="25" d="'+line(a,b)+'"/></g>';
    }
    function device(node) {
      const {id,type}=node,n=pos(id),info=S.run.plan.nodes[id];
      const above=type==='router' && info.ports.some(p=>p.peer && pos(p.peer).y>n.y+75 && Math.abs(pos(p.peer).x-n.x)<80);
      const chosen=S.selected===id || wireStart===id;
      const closed=info.ports.length && info.ports.every(p=>!p.link || !S.live.up[p.link]);
      const img={host:'pcIcon',router:'rtIcon',switch:'swIcon'}[type];
      const ip=type==='host'?'<text class="address" y="60">'+info.ip+'</text>':'';
      const text=id.length>13?id.slice(0,12)+'…':id;
      return '<g role="button" tabindex="0" data-object="'+id+'" class="node'+(chosen?' chosen':'')+'" text-anchor="middle" transform="translate('+n.x+' '+n.y+')" aria-label="'+S.names[type]+' '+id+'">'+
        '<title>'+id+' · 双击配置</title><rect class="halo" x="-35" y="-27" width="70" height="54" rx="5"/>'+
        '<use href="#'+img+'"/><text class="name" y="'+(above?-36:43)+'">'+text+'</text>'+ip+
        (closed?'<path d="M22-21l10 10m0-10L22-11" stroke="#ab3f35" stroke-width="3"/>':'')+'</g>';
    }
    function draw(force=false) {
      if (sceneRun!==S.run) {
        sceneRun=S.run;
        nodeMap=Object.fromEntries(S.run.spec.topology.nodes.map(n=>[n.id,n]));
        lastKey='';
      }
      const active=visiblePath(S.run,S.live);
      const key=[S.selected,wireStart,...Object.entries(active),...Object.values(S.live.up)].join('|');
      if (!force && key===lastKey) return;
      lastKey=key;
      wires.innerHTML=Object.values(S.run.plan.links).map(l=>edge(l,active.get(l.id))).join('');
      devices.innerHTML=Object.values(nodeMap).map(device).join('');
      hints();
    }
    function animate() {
      const enabled=$('control').checked;
      const active=S.live.flying.filter(e=>e.proto!=='RIP' || enabled);
      $('traffic').innerHTML=active.map(e=>{
        const ratio=Math.max(0,Math.min(1,(S.time-e.t)/e.delay)),a=pos(e.from),b=pos(e.to);
        if (!a || !b) return '';
        const dx=b.x-a.x,dy=b.y-a.y,d=Math.hypot(dx,dy)||1;
        const inset=Math.min(.32,27/d),q=inset+ratio*(1-inset*2);
        const shift=e.proto==='RIP'?13:e.proto==='ARP'?-11:0;
        const x=a.x+q*dx-shift*dy/d,y=a.y+q*dy+shift*dx/d;
        let shape;
        if (e.proto==='DATA') {
          const split=e.header.off || e.header.mf;
          shape='<use href="#envelope"/>';
          if (split) shape+='<g transform="translate(0 17)"><rect x="-14" y="-8" width="28" height="14" rx="2" fill="#fff" stroke="#9cb2cb"/><text text-anchor="middle" font-size="11" font-weight="600" fill="#174776" y="3">'+e.header.off+'</text></g>';
        } else {
          const fail=e.proto==='ICMP',c=fail?'#a43c32':'#52657d';
          shape='<rect x="-19" y="-9" width="38" height="18" rx="3" fill="white" stroke="'+c+'" stroke-width="1.4"/><text font-size="11" font-weight="600" text-anchor="middle" fill="'+c+'" y="4">'+e.proto+'</text>';
        }
        return '<g data-proto="'+e.proto+'" data-flight="'+e.n+'" transform="translate('+x.toFixed(2)+' '+y.toFixed(2)+')"><title>'+
          esc(e.proto==='DATA'?'原报 #'+e.seq+' · 偏移 '+e.header.off+' · 点击检查':e.proto+' · '+e.from+' → '+e.to)+'</title>'+shape+'</g>';
      }).join('');
    }
    function clearWire() {
      wireStart=null;
      $('preview').innerHTML='';
      hints();
      draw(true);
    }
    function connect(id) {
      if (!nodeMap[id]) {S.msg('请点击设备选择端点');return;}
      if (!wireStart) {wireStart=id;draw(true);return;}
      if (wireStart!==id) S.connect(wireStart,id);
      clearWire();
    }
    function act(id,event) {
      if (S.tool==='wire') {connect(id);return;}
      if (S.tool!=='select') {
        if (id) {S.msg('请在空白处放置设备');return;}
        const {x,y}=position(event);S.add(S.tool,x,y);return;
      }
      if (id && clicked?.id===id && performance.now()-clicked.time<400) {
        clicked=null;S.edit(id);return;
      }
      clicked=id?{id,time:performance.now()}:null;
      S.pick(id||null);
    }
    svg.addEventListener('pointerdown',event=>{
      if (event.button!==0 || S.busy || drag) return;
      const flight=event.target.closest('[data-flight]');
      if (flight && S.tool==='select') {
        event.preventDefault();S.inspect.flight(Number(flight.dataset.flight));return;
      }
      const id=objectId(event);
      if (S.tool!=='select') {act(id,event);return;}
      const pt=position(event);
      drag={id,pt,sx:event.clientX,sy:event.clientY,x:camera.x,y:camera.y,pointer:event.pointerId,moved:false};
      svg.setPointerCapture(event.pointerId);
    });
    svg.addEventListener('pointermove',e=>{
      if (wireStart && pos(wireStart)) {
        $('preview').innerHTML='<path d="'+line(pos(wireStart),position(e))+'" stroke="#6689ae" stroke-dasharray="6 4" stroke-width="2"/>';
      }
      if (!drag || drag.pointer!==e.pointerId) return;
      if (!drag.moved && Math.hypot(e.clientX-drag.sx,e.clientY-drag.sy)<4) return;
      drag.moved=true;
      svg.classList.add('dragging');
      const p=position(e),q=drag.pt,o=nodeMap[drag.id];
      if (o) {
        ghost={id:o.id,x:Math.min(3970,Math.max(30,Math.round(o.x+p.x-q.x))),
          y:Math.min(2340,Math.max(32,Math.round(o.y+p.y-q.y)))};
        draw(true);animate();
      } else if (!drag.id) {
        camera.x-=p.x-q.x;camera.y-=p.y-q.y;setView();
      }
    });
    function release(e) {
      if (!drag || e.pointerId!==drag.pointer) return;
      const d=drag,g=ghost;
      drag=null;ghost=null;
      svg.classList.remove('dragging');
      if (svg.hasPointerCapture(e.pointerId)) svg.releasePointerCapture(e.pointerId);
      if (e.type==='pointercancel') {draw(true);animate();return;}
      if (!d.moved) act(d.id,e);
      else if (g) S.move(g);
    }
    svg.addEventListener('pointerup',release);
    svg.addEventListener('pointercancel',release);
    svg.addEventListener('keydown',e=>{
      if (e.key==='Enter' && objectId(e)) {
        e.preventDefault();
        if (S.tool==='wire') connect(objectId(e));else S.edit(objectId(e));
      }
    });
    svg.addEventListener('wheel',e=>{
      e.preventDefault();
      zoom(e.deltaY<0?1.12:1/1.12,position(e));
    },{passive:false});
    svg.addEventListener('dragover',e=>{e.preventDefault();e.dataTransfer.dropEffect='copy';});
    svg.addEventListener('drop',e=>{
      e.preventDefault();
      const ty=e.dataTransfer.getData('application/x-campus-device');
      if (Object.hasOwn(S.names,ty)) {
        const p=position(e);S.add(ty,p.x,p.y);
      }
    });
    return {draw,animate,clearWire,fit,zoom,hints,resetZoom:()=>zoom(1/camera.z)};
  };
})();
