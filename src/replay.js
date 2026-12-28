'use strict';
(() => {
  const C=globalThis.Campus;
  const {fmt,escape,code,note,table}=C.UI;
  // Keep the exact event order. A stage is one timestamp in the packet trace.
  function stages(row) {
    const result=[];
    for (const event of row.events) {
      let group=result.at(-1);
      if (!group || event.t!==group.t) {
        group={t:event.t,node:event.node,events:[]};
        result.push(group);
      }
      group.events.push(event);
    }
    return result;
  }
  function stageContent(row,g) {
    const first=k=>g.events.find(e=>e.kind===k);
    const all=k=>g.events.filter(e=>e.kind===k);
    const source=first('SEND'), split=first('SPLIT'), forward=first('FORWARD');
    const frames=all('TX'), buffers=all('BUFFER'), received=first('DELIVER');
    const tx=frames[0], err=first('DROP'), loss=first('WIRE_DROP'), control=first('ICMP_RX');
    const forwardCount=all('FORWARD').length;
    const orig=row.events[0].header;
    let html='';
    if (source) {
      const net=source.local===source.remote;
      html+=code(orig.src+' AND '+source.mask+' = '+source.local+'\n'+
        orig.dst+' AND '+source.mask+' = '+source.remote);
      html+='<p>'+(net?'同一子网，直接解析目的地址。':'网络号不同，解析默认网关。')+
        '下一跳 '+source.target+'，IP 目的地址仍为 '+orig.dst+'。</p>';
      if (!tx) html+=note('数据报已构造，等候地址解析完成。');
    }
    if (forward || split) {
      const f=split||forward, r=f.route;
      html+='<p>匹配 '+r.prefix+'，从 '+f.inPort+' 转至 '+f.out+'，下一跳 '+(r.via||f.header.dst)+
        '。本地度量 '+r.metric+'，出口 MTU '+f.mtu+' B。</p>';
      if (split) {
        const block=Math.floor((f.mtu-20)/8)*8;
        html+='<p>非末片最多携带 ⌊('+f.mtu+' − 20) / 8⌋ × 8 = '+block+
          ' B。输入 '+f.header.len+' B，输出 '+f.fragments.length+' 片。</p>';
      }
      if (forwardCount>1) html+='<p>本时刻处理 '+forwardCount+' 份独立分片，每份 TTL 只减 1。</p>';
      const output=split?split.fragments:all('FORWARD').map(e=>e.fragments[0]);
      html+='<div class="fragmentList">'+table(['总长 B','偏移','MF','TTL 变化','出口校验和'],
        output.map(p=>[p.len,p.off,+p.mf,f.header.ttl+' → '+p.ttl,'0x'+C.hex(p.sum)]))+'</div>';
    }
    if (err) html+=note(escape(err.message)+(err.mtu?'，下一跳 MTU '+err.mtu+' B':'')+'。','bad');
    if (loss) html+=note(loss.link+'　'+escape(loss.message)+'，偏移 '+loss.header.off+'。','bad');
    if (first('ICMP_TX')) html+='<p>'+escape(first('ICMP_TX').message)+'。差错报文按回程路由转发。</p>';
    if (control) html+=note('A 收到 ICMP '+control.type+'/'+control.code+'，引用原报 #'+control.seq+
      (control.mtu?'，下一跳 MTU '+control.mtu+' B':'')+'。');
    if (tx) {
      if (tx.smac) {
        html+='<p>以太网 '+tx.smac+' → '+tx.dmac+'。'+
          (g.node.startsWith('S')?'交换机保持原帧，IP 的 TTL 不变。':'')+'</p>';
      }
      html+='<p class="outgoing">'+tx.from+' → '+tx.to+'　'+(tx.proto==='ICMP'?'ICMP':'业务数据')+
        '　'+frames.length+(tx.smac?' 帧':' 个数据报')+'　'+frames.reduce((n,f)=>n+f.bytes,0)+' B'+
        (tx.smac?'（含帧头和 FCS）':'（含 IPv4 首部）')+'</p>';
      if (tx.proto==='DATA') {
        const size=frames.reduce((n,f)=>n+(f.frameBytes??f.bytes),0);
        html+='<button class="compact" data-frame="'+tx.n+'">查看 '+(tx.medium==='p2p'?'PPP':'以太网')+
          ' 帧　共 '+size+' B ↗</button>';
      }
    }
    if (buffers.length) {
      const b=buffers.at(-1), total=orig.len-20;
      const ranges=b.ranges.map(([lo,hi])=>'<i style="left:'+100*lo/total+'%;width:'+100*(hi-lo)/total+
        '%" title="'+lo+'–'+(hi-1)+'"></i>').join('');
      html+='<p>重组缓存覆盖 '+b.ranges.reduce((n,[lo,hi])=>n+hi-lo,0)+' / '+total+
        ' B。绿色表示已经收到的载荷范围，浅橙色表示缺口。</p><div class="coverage">'+ranges+'</div>';
      if (b.status!=='complete') html+=note('当前仍有缺口，目的主机不能交付。','bad');
    }
    if (received) html+=note((first('REASSEMBLED')?'重组完成，':'')+'UDP 校验通过，应用层收到 '+
      received.payload+' B。交付 TTL 为 '+received.header.ttl+'，端到端耗时 '+(received.t-row.sent)+' ms。');
    return html || g.events.map(e=>'<p>'+escape(e.message)+'</p>').join('');
  }
  function replayView(row) {
    const list=stages(row);
    return '<section class="replay"><div class="between"><div class="group">'+
      '<button id="replayPlay" class="primary compact">逐跳播放</button>'+
      '<button id="replayPrev" class="compact">上一步</button>'+
      '<button id="replayNext" class="compact">下一步</button></div><b id="replayTime"></b></div>'+
      '<div id="stageButtons">'+list.map((g,i)=>'<button class="stage" data-stage="'+i+
        '" title="'+fmt(g.t)+'">'+g.node+'</button>').join('')+'</div>'+
      '<div id="stageContent" aria-live="polite"></div></section>';
  }
  function attachReplay(row,root) {
    const list=stages(row);
    const q=id=>root.querySelector('#'+id);
    const play=q('replayPlay'), prev=q('replayPrev'), next=q('replayNext');
    const buttons=[...q('stageButtons').children];
    let i=0,timer=null;
    const stop=()=>{
      if (timer!==null) clearInterval(timer);
      timer=null;
      play.textContent=i===list.length-1?'从头播放':'逐跳播放';
    };
    function draw() {
      prev.disabled=i===0;
      next.disabled=i===list.length-1;
      play.disabled=list.length===1;
      buttons.forEach((b,n)=>b.setAttribute('aria-pressed',String(n===i)));
      q('replayTime').textContent=fmt(list[i].t)+'　'+(i+1)+' / '+list.length;
      q('stageContent').innerHTML=stageContent(row,list[i]);
      if (next.disabled) stop();
    }
    const go=n=>{ i=n; stop(); draw(); };
    buttons.forEach((b,n)=>b.onclick=()=>go(n));
    prev.onclick=()=>go(i-1);
    next.onclick=()=>go(i+1);
    play.onclick=()=>{
      if (timer!==null) { stop(); return; }
      if (i===list.length-1) i=0;
      play.textContent='暂停回放';
      draw();
      timer=setInterval(()=>{ i++; draw(); },1500);
    };
    draw();
    return stop;
  }
  Object.assign(C.UI,{stages,stageContent,replayView,attachReplay});
})();
