'use strict';
(() => {
  const C=globalThis.Campus;
  const fmt=ms=>ms==null?'—':(ms/1000).toFixed(3);
  const esc=v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  const ms=t=>t==null?'—':t+' ms';
  const phase={normal:'正常',down:'断链',up:'恢复'};
  function graphics(S) {
    const line=(x,y,a,b,stroke='#d8dfe7',dash='')=>'<path d="M'+x+' '+y+'L'+a+' '+b+'" fill="none" stroke="'+stroke+'" stroke-dasharray="'+dash+'"/>';
    const text=(x,y,v,anchor='start')=>'<text x="'+x+'" y="'+y+'" text-anchor="'+anchor+'">'+esc(v)+'</text>';
    function graph(compact,latency=false) {
      const {end}=S.run,m=S.live.metrics;
      const w=compact?235:736,h=compact?90:148;
      const left=compact?21:58,right=w-(compact?9:20),top=compact?10:13,bottom=h-(compact?18:23);
      const x=t=>left+(right-left)*t/end;
      const max=latency?Math.max(100,...m.packets.map(p=>p.delivered==null?0:Math.ceil((p.delivered-p.sent)/100)*100)):16;
      const y=v=>bottom-(bottom-top)*v/max;
      let html='<svg class="graph" viewBox="0 0 '+w+' '+h+'" role="img" aria-label="'+(latency?'原报端到端时延':'网关选路度量')+'">';
      for (const n of [0,max/2,max]) {
        html+=line(left,y(n),right,y(n))+text(left-5,y(n)+4,n,'end');
      }
      const ticks=compact?2:6;
      for (let i=0;i<=ticks;i++) {
        const t=end*i/ticks;
        html+=line(x(t),top,x(t),bottom,'#e2e6ec');
        html+=text(x(t),bottom+15,(+(t/1000).toFixed(1))+(i===ticks?' s':''),i===ticks?'end':i===0?'start':'middle');
      }
      const cursor=x(S.time);
      for (const e of m.intervals) {
        if (!e.up) html+='<rect x="'+x(e.t)+'" y="'+top+'" width="'+(x(e.until)-x(e.t))+'" height="'+(bottom-top)+'" fill="#657b92" opacity=".08"/>';
        html+=line(x(e.t),top,x(e.t),bottom,e.up?'#6c829d':'#ad6c62','3 3');
      }
      if (latency) {
        for (const p of m.packets) {
          const latency=p.delivered===null?null:p.delivered-p.sent,px=x(p.sent);
          const label='#'+p.seq+' · '+(p.reason||ms(latency));
          if (latency!==null) html+=line(px,bottom,px,y(latency),'#94b2d5');
          const color=p.reason?'#a53a30':latency===null?'#a1aebe':'#2b6099';
          const cy=latency===null?bottom:y(latency);
          html+='<g class="hit" data-seq="'+p.seq+'" transform="translate('+px+' '+cy+')"><title>'+esc(label)+'</title>'+
            (p.reason?'<path d="M-4-4l8 8m-8 0 8-8" stroke="'+color+'" stroke-width="2"/>':
              '<circle r="4" fill="'+color+'"/>')+'<circle fill="transparent" r="8"/></g>';
        }
      } else if (m.routes.length) {
        let path='M'+x(0)+' '+y(m.routes[0].metric);
        for (const route of m.routes.slice(1)) path+='H'+x(route.t)+'V'+y(route.metric);
        html+='<path fill="none" d="'+path+'H'+cursor+'" stroke="#2a6098" stroke-width="2.1" stroke-linejoin="round"/>';
        for (const r of m.routes) {
          html+='<g class="hit" data-time="'+r.t+'"><title>'+fmt(r.t)+' s · '+(r.peer??(r.metric===16?'不可达':'直连'))+'</title><circle cx="'+x(r.t)+'" cy="'+y(r.metric)+'" r="3" fill="#255e9b"/></g>';
          if (!compact && r.metric<16 && x(r.t)<right-62) html+=text(x(r.t)+5,y(r.metric)-8,(r.peer??'直连')+' · '+r.metric);
        }
      } else html+=text((left+right)/2,y(8)-7,'无需网关或暂无路由观测','middle');
      return html+line(cursor,top-1,cursor,bottom+1,'#45688c','3 3')+'</svg>';
    }
    function timeline() {
      const m=S.live.metrics,w=736,h=119,bottom=94;
      const x=t=>58+658*t/S.run.end;
      let html='<svg class="graph" viewBox="0 0 '+w+' '+h+'" role="img" aria-label="原报发送和交付时间线">';
      for (let i=0;i<=6;i++) {
        const t=i*S.run.end/6;
        html+=line(x(t),10,x(t),bottom,'#e2e6ec')+text(x(t),bottom+16,(+(t/1000).toFixed(1))+(i===6?' s':''),i===0?'start':i===6?'end':'middle');
      }
      for (const q of m.intervals) {
        if (!q.up) html+='<rect x="'+x(q.t)+'" y="10" width="'+(x(q.until)-x(q.t))+'" height="84" fill="#657b92" opacity=".08"/>';
      }
      for (const [v,y] of [['发送',21],['交付',53],['丢失',85]]) {
        html+=line(58,y,716,y)+text(45,y+4,v,'end');
      }
      for (const p of m.packets) {
        const tx=x(p.sent),lost=!!p.reason;
        const failed=lost?p.events.map(i=>S.run.events[i]).findLast(e=>e.kind==='DROP'||e.kind==='WIRE_DROP')?.t:null;
        const end=lost?failed:p.delivered,y=lost?85:53;
        const label='#'+p.seq+'　发送 '+fmt(p.sent)+' s　'+(end==null?'待决':(lost?'丢失 ':'交付 ')+fmt(end)+' s');
        html+='<g data-seq="'+p.seq+'" class="hit"><title>'+esc(label)+'</title>';
        if (end!=null) {
          const rx=x(end);
          html+=line(tx,21,rx,y,lost?'#a64837':'#7192b4',lost?'3 2':'');
          html+=lost?'<path d="M'+(rx-4)+' '+(y-4)+'l8 8m0-8l-8 8" stroke="#a53a30" stroke-width="2"/>':
            '<circle cx="'+rx+'" cy="'+y+'" r="3.5" fill="#245e98"/>';
          html+='<circle cx="'+rx+'" cy="'+y+'" r="7" fill="transparent"/>';
        }
        html+='<circle cx="'+tx+'" cy="21" r="3" fill="#fff" stroke="#375e86" stroke-width="1.4"/>'+
          '<circle cx="'+tx+'" cy="21" r="7" fill="transparent"/></g>';
      }
      return html+line(x(S.time),9,x(S.time),95,'#45688c','3 3')+'</svg>';
    }

    // The exported figure is standalone SVG. No viewer scripts or remote fonts are required.
    function figure() {
      const s=S.run.spec.settings,m=S.live.metrics;
      const summary='发送 '+m.sent+'　交付 '+m.received+'　丢失 '+m.lost+'　待决 '+m.pending+'　新生成分片 '+m.fragments;
      const settings=(s.source??'未选')+' → '+(s.target??'未选')+'　IP '+s.size+' B　TTL '+s.ttl+'　DF '+Number(s.df)+'　RIP '+(s.rip?s.period+' ms':'关闭')+'　间隔 '+s.interval+' ms';
      const title='校园网链路故障恢复与 IPv4 分片　·　截至 '+fmt(S.time)+' s';
      const embed=(markup,top,height)=>markup.replace('<svg ','<svg x="12" y="'+top+'" width="736" height="'+height+'" ');
      const svg='<svg xmlns="http://www.w3.org/2000/svg" width="1140" height="972" viewBox="0 0 760 648">'+
        '<title>'+esc(title)+'</title><rect width="760" height="648" fill="white"/>'+
        '<style>text{font:12px "Microsoft YaHei",sans-serif;fill:#324961}.header text{font-size:14px;font-weight:600;fill:#183956}.title text{font-size:17px;font-weight:600}</style>'+
        '<g class="title">'+text(24,31,title)+'</g>'+text(24,55,settings)+line(24,70,736,70)+
        '<g class="header">'+text(24,94,'源网关路由度量')+text(24,271,'逐包单向时延 / ms')+text(24,450,'原报收发时间线')+'</g>'+
        text(185,94,'直连为 1，16 表示不可达。灰色时段为所选链路断开。')+
        text(185,271,'按发送时刻定位。蓝点为已交付，红叉为丢失，灰点为待决。')+
        text(185,450,'每条线连接同一原报的发送和交付或丢失时刻。')+
        embed(graph(false),101,148)+embed(graph(false,true),278,148)+embed(timeline(),459,119)+
        line(24,590,736,590)+'<g class="header">'+text(24,614,summary)+'</g>'+
        text(24,636,'横轴为仿真时间（秒）。数据来自本轮事件记录，播放倍率不改变实验结果。')+'</svg>';
      return svg;
    }
    return {graph,timeline,figure};
  }

  C.plotFigure=(run,time=run.end)=>{
    const live=C.stateAt(run,time);
    return graphics({run,live,time:live.t}).figure();
  };
  C.mountCharts=S=>{
    const {$}=S,{graph,timeline,figure}=graphics(S);
    function mini() {
      const {metrics:m}=S.live,r=m.routes.at(-1),gw=S.run.context.gateway;
      const v=!r?'—':r.metric===16?'16 · 不可达':r.metric;
      $('live').innerHTML='<div class="row"><h3>'+(gw?esc(gw)+' · ':'')+'路由度量</h3><b class="mono">'+v+'</b></div>'+
        graph(true)+'<div class="line"><span>收到 <b>'+m.received+'</b></span><span>丢失 <b>'+m.lost+'</b></span><span>分片 <b>'+m.fragments+'</b></span></div>';
    }
    function plots() {
      const m=S.live.metrics,box=$('plots'),top=box.scrollTop;
      const head=['阶段','发送','交付','丢失','待决','丢包率','分片数'];
      const rows=m.phases.map(r=>'<tr><td>'+phase[r.phase]+'</td>'+
        [r.sent,r.received,r.lost,r.pending,r.sent?(r.lost*100/r.sent).toFixed(1)+'%':'—',r.fragments].map(n=>'<td class="num">'+n+'</td>').join('')+'</tr>').join('');
      const windows=m.intervals.map(w=>'<tr><td>'+fmt(w.t)+' s · '+(w.up?'恢复':'断开')+'</td><td>'+ms(w.routeMs)+
        (w.routeMs==null?'':w.confirmed?'　已复核':'　待复核')+'</td><td>'+ms(w.outageMs)+'</td><td>'+ms(w.firstDelivered)+'</td></tr>').join('');
      box.innerHTML='<div class="row"><h3>路由变化与业务收发</h3><div class="row"><button class="plain" id="figure">导出曲线 SVG</button><button class="plain" id="to-end">查看整轮</button></div></div>'+
        '<div class="minor">截至 '+fmt(S.time)+' s，按原报发送时刻分组。灰色时段为所选链路断开。</div>'+
        '<h4>网关路由度量　<span class="minor">直连为 1，16 为不可达</span></h4><div class="scroll">'+graph(false)+'</div>'+
        '<h4>逐包单向时延 / ms　<span class="minor">横轴为发送时刻。点击蓝点或红叉可检查原报。</span></h4>'+
        '<div class="scroll">'+graph(false,true)+'</div>'+
        '<h4>原报收发时间线　<span class="minor">连线从发送时刻指向交付或丢失时刻。</span></h4>'+
        '<div class="scroll">'+timeline()+'</div>'+
        '<h4>三阶段统计</h4><div class="scroll"><table><thead><tr>'+head.map((v,i)=>'<th class="'+(i?'num':'')+'">'+v+'</th>').join('')+'</tr></thead><tbody>'+rows+'</tbody></table></div>'+
        (windows?'<div class="scroll"><table><tr><th>操作</th><th>网关选路耗时</th><th>中断采样值</th><th>首次恢复交付时刻</th></tr>'+windows+'</table></div>':'')+
        '<div class="note">选路耗时从操作算到源网关最后一次有效路由变化，持续一个更新周期后标为已复核。中断采样值从首个失败原报发送算到本阶段后续首次完整交付。缺少充分证据时留空。分片数仅累计路由器新生成的片。</div>';
      box.scrollTop=top;
      $('to-end').onclick=()=>S.seek(S.run.end);
      $('figure').onclick=()=>{
        S.pause();S.render();S.exportFile('校园网实验曲线.svg',figure(),'image/svg+xml');
      };
    }
    for (const name of ['plots','live']) $(name).addEventListener('click',e=>{
      const t=e.target.closest('[data-time]'),p=e.target.closest('[data-seq]');
      if (t) S.seek(+t.dataset.time);
      else if (p) S.inspect.track(+p.dataset.seq);
      else if (name==='live') S.switchView('plots');
    });
    return {mini,plots};
  };
})();
