'use strict';
(() => {
  const C=globalThis.Campus;
  const {escape,fmt}=C.UI;
  const statusText={delivered:'已交付',lost:'已丢失',pending:'待决'};
  const seconds=ms=>String(ms/1000);
  const rounded=n=>n===null?'':Number(n.toFixed(4));

  function counts(rows) {
    let received=0,lost=0,fragments=0,fragmented=0,delay=0;
    for (const p of rows) {
      if (p.status==='delivered') { received++; delay+=p.delayMs; }
      if (p.status==='lost') lost++;
      if (p.fragments) { fragmented++; fragments+=p.fragments; }
    }
    const sent=rows.length,pending=sent-received-lost;
    return {sent,received,lost,pending,fragments,fragmented,
      lossRate:sent?lost/sent:null,avgDelayMs:received?delay/received:null};
  }

  function summarize(lab) {
    const now=lab.now,done=lab.done,routes=[],phases=[],packets=[];
    const lost=new Set(lab.stats().lossIds);
    const rows=new Map(lab.packets().map(p=>[p.seq,p]));
    let cycle=0;
    function start(kind,label,start,source,eventId) {
      const phase={kind,label,start,end:now,source,eventId,packets:[]};
      phases.push(phase);
      return phase;
    }
    let phase=start('normal','正常',0,'初始',null);
    // Read only committed events. The log order resolves manual changes at a SEND timestamp.
    for (const e of lab.log) {
      if (e.kind==='ROUTE' && e.node==='R1' && e.prefix===C.DEST) {
        if (e.t<0) routes.length=0;
        const metric=e.next.metric;
        routes.push({t:Math.max(0,e.t),eventId:e.n,metric,peer:metric<16?e.next.peer:null,
          hops:metric<16?metric-1:null,reason:e.t<0?'预热结束':e.reason});
      }
      if (e.t<0) continue;
      if (e.kind==='LINK' && e.node==='R1-R4') {
        phase.end=e.t;
        if (e.t===0 && phase.kind==='normal' && !phase.packets.length) phases.pop();
        if (!e.up) cycle++;
        phase=start(e.up?'restored':'down',(e.up?'恢复 ':'断链 ')+cycle,e.t,e.source,e.n);
      }
      if (e.kind!=='SEND') continue;
      const row=rows.get(e.seq);
      const status=row.delivered!==null?'delivered':lost.has(e.seq)?'lost':'pending';
      // A missing fragment is not a lost datagram until the reassembly timeout.
      const drop=row.events.find(r=>r.kind==='DROP');
      const wire=row.events.find(r=>r.kind==='WIRE_DROP' && r.proto==='DATA');
      const lostAt=status==='lost' ? (drop?.t ?? row.wireLostAt ?? (row.parts?now:wire.t)) : null;
      const packet={seq:row.seq,phase:phase.label,sent:e.t,eventId:e.n,status,delivered:row.delivered,lostAt,
        delayMs:row.delivered===null?null:row.delivered-e.t,fragments:row.parts,
        reason:[row.wireFault,row.reason].filter(Boolean).join('，'),path:row.path.join(' → '),
        backup:row.hops.some(h=>h.link==='R1-R2')};
      phase.packets.push(packet);
      packets.push(packet);
    }
    for (const group of phases) Object.assign(group,counts(group.packets));
    return {now,done,phases,totals:counts(packets),routes,packets};
  }

  function stageTable(s) {
    const row=(label,m)=>{
      const loss=m.lossRate===null?'—':(m.pending?'≥':'')+(100*m.lossRate).toFixed(2)+'%';
      const avg=m.avgDelayMs===null?'—':Number(m.avgDelayMs.toFixed(2));
      return '<tr><th scope="row">'+label+'</th><td>'+m.sent+'</td><td>'+m.received+'</td>'+
        '<td'+(m.lost?' class="ca-lost"':'')+'>'+m.lost+'</td><td>'+m.pending+'</td>'+
        '<td>'+loss+'</td><td>'+m.fragments+'</td><td>'+avg+'</td></tr>';
    };
    const body=s.phases.map(p=>row(p.label+'<small>'+seconds(p.start)+' – '+seconds(p.end)+' s</small>',p)).join('');
    return '<div class="ca-scroll"><table aria-label="按发送阶段统计原报">'+
      '<thead><tr><th scope="col">发送阶段</th><th>发送</th><th>交付</th><th>丢失</th><th>待决</th>'+
      '<th>丢包率</th><th>生成片数</th><th>均时延 ms</th></tr></thead><tbody>'+body+
      '</tbody><tfoot>'+row('合计',s.totals)+'</tfoot></table></div>';
  }

  function packetLabel(p) {
    const result=p.status==='delivered'?fmt(p.delivered)+' 交付，时延 '+p.delayMs+' ms':
      p.status==='lost'?fmt(p.lostAt)+' 判失':'待决';
    return '原报 #'+p.seq+'，'+p.phase+'，'+fmt(p.sent)+' 发出，'+result+
      (p.fragments?'，生成 '+p.fragments+' 片':'')+(p.reason?'，'+p.reason:'');
  }

  function routeLabel(r) {
    return (r.peer || '不可达')+' / '+r.metric;
  }

  // Both panels share a time axis capped at the current simulation time.
  function timeline(s) {
    const width=680,left=86,right=658,span=right-left;
    const x=t=>left+(s.now?t*span/s.now:0);
    const levels=[...new Set([...s.routes].sort((a,b)=>b.metric-a.metric).map(routeLabel))];
    const routeY=r=>27+levels.indexOf(routeLabel(r))*26;
    const send=76+Math.max(0,levels.length-1)*26;
    const receive=send+34,loss=receive+30,bottom=loss+20,height=bottom+27;
    const line=(x1,y1,x2,y2,cls)=>'<line class="'+cls+'" x1="'+x1+'" x2="'+x2+'" y1="'+y1+'" y2="'+y2+'"/>';
    const label=(x,y,t,align='end')=>'<text x="'+x+'" y="'+y+'" text-anchor="'+align+'">'+escape(t)+'</text>';
    let svg='<svg xmlns="http://www.w3.org/2000/svg" width="'+width+'" height="'+height+
      '" role="img" aria-label="R1 下一跳与本地度量的阶梯变化，以及 A 发送、B 交付与判失时刻">';
    for (const p of s.phases) {
      if (p.kind!=='down') continue;
      svg+='<rect x="'+x(p.start)+'" y="9" width="'+(x(p.end)-x(p.start))+'" height="'+(bottom-9)+
        '" class="ca-band"><title>'+escape(p.label)+'　'+fmt(p.start)+' 至 '+fmt(p.end)+'</title></rect>';
      svg+=line(x(p.start),9,x(p.start),bottom,'ca-cut');
      if (p!==s.phases.at(-1)) svg+=line(x(p.end),9,x(p.end),bottom,'ca-cut');
    }
    // Use integer milliseconds for short snapshots and evenly spaced readable ticks otherwise.
    const steps=Math.min(5,s.now);
    for (let i=0;i<=steps;i++) {
      const t=steps?Math.round(s.now*i/steps):0;
      svg+=line(x(t),9,x(t),bottom,'ca-tick')+label(x(t),bottom+18,seconds(t),'middle');
    }
    svg+=label(left-13,bottom+18,'时间 / s');
    const lanes=levels.map((name,i)=>[name,27+i*26]);
    lanes.push(['A 发送',send],['B 交付',receive],['判失',loss]);
    for (const [name,y] of lanes) svg+=line(left,y,x(s.now),y,'ca-grid')+label(left-13,y+4,name);
    let path='';
    for (const r of s.routes) path+=(path?'H'+x(r.t)+'V':'M'+x(r.t)+' ')+routeY(r);
    if (path) svg+='<path class="ca-step" d="'+path+'H'+x(s.now)+'"/>';
    for (const r of s.routes) {
      svg+='<circle cx="'+x(r.t)+'" cy="'+routeY(r)+'" r="4.5" class="'+(r.peer?'ca-change':'ca-fail')+
        '"><title>'+escape(fmt(r.t)+'　'+routeLabel(r)+'　'+r.reason)+'</title></circle>';
    }
    let buttons='';
    for (const p of s.packets) {
      const hint=escape(packetLabel(p)),sx=x(p.sent);
      // Native buttons allow keyboard activation and the app's existing click delegation.
      buttons+='<button type="button" class="ca-seq ca-'+p.status+'" data-analysis-seq="'+p.seq+
        '" style="left:'+sx+'px;top:'+send+'px" title="'+hint+'" aria-label="定位'+hint+'">'+p.seq+'</button>';
      if (p.status==='pending') continue;
      const failed=p.status==='lost',tx=x(failed?p.lostAt:p.delivered),ty=failed?loss:receive;
      svg+=line(sx,send+9,tx,ty,'ca-stem');
      svg+='<g transform="translate('+tx+' '+ty+')"><title>'+hint+'</title>'+
        (failed?'<path d="M-4 -4L4 4M-4 4L4 -4" class="ca-cross"/>':
          '<circle r="4.5" class="'+(p.backup?'ca-detour':'ca-main')+'"/>')+'</g>';
    }
    if (!s.packets.length) svg+=label((left+right)/2,receive+4,'尚无原报发送记录','middle');
    return '<div class="ca-scroll"><div class="ca-plot" style="width:'+width+'px">'+svg+'</svg>'+buttons+'</div></div>';
  }

  function view(lab) {
    const s=summarize(lab);
    const routeList=s.routes.map(r=>'<li><time>'+fmt(r.t)+'</time><b>'+escape(routeLabel(r))+'</b></li>').join('');
    const keys=[['band','主链断开'],['main','主路交付'],['detour','绕行交付'],['fail','原报丢失'],['wait','待决']];
    const legend=keys.map(([k,v])=>'<span><i class="ca-'+k+'"></i>'+v+'</span>').join('');
    return '<div class="ca-analysis"><div class="ca-head"><div><b>'+(s.done?'本轮结束':'当前快照')+
      '　'+fmt(s.now)+'</b><small>原报 '+lab.config.size+' B　备用 MTU '+lab.config.mtu+
      ' B　RIP 周期 '+seconds(lab.config.period)+' s</small></div>'+
      '<div class="group">'+(s.done?'':'<button type="button" class="compact" data-analyze-finish>跑完本轮并刷新</button>')+
      '<button type="button" class="ca-export" data-analysis-export>导出分析 CSV</button></div></div>'+
      stageTable(s)+'<p class="ca-guide">按发送时刻分组，同毫秒按事件顺序划分。丢包率为已判失数除以发送数，有待决时显示下限。'+
      '均时延只统计完整交付的原报，片数只计分片时新生成的片。</p>'+
      '<div class="ca-caption"><h3>R1 下一跳 / 本地度量</h3><div class="ca-legend">'+legend+'</div></div>'+
      timeline(s)+'<p class="ca-guide">点击发送序号查看原报。曲线按路由状态分行，直连度量为 1，16 表示不可达。'+
      '交付与判失标在实际结算时刻，缺片等待重组超时。</p>'+
      '<ol class="ca-updates" aria-label="R1 路由变化时刻">'+routeList+'</ol></div>';
  }

  function csv(lab) {
    const s=summarize(lab);
    // One rectangular sheet can be filtered by record type without re-parsing sections.
    const columns={type:'记录类型',phase:'阶段',start:'阶段开始_ms',end:'阶段截至_ms',sent:'发送原报',received:'交付原报',
      lost:'丢失原报',pending:'待决原报',percent:'已判失占发送_%',fragmented:'发生分片的原报',fragments:'生成片数',
      mean:'平均交付时延_ms',seq:'原报序号',at:'事件时刻_ms',eventId:'事件编号',status:'原报状态',
      delivered:'交付时刻_ms',lostAt:'判失时刻_ms',delayMs:'交付时延_ms',path:'原报逐跳发送记录_按首片',
      peer:'R1下一跳',metric:'R1本地度量',hops:'距R4跳数',reason:'说明'};
    const fields=Object.keys(columns),result=[Object.values(columns)];
    const append=entry=>result.push(fields.map(k=>entry[k]));
    const summary=(group,total)=>append({...group,type:total?'合计':'阶段',phase:group.label,
      percent:group.lossRate===null?null:rounded(100*group.lossRate),mean:rounded(group.avgDelayMs),
      reason:group.source});
    for (const p of s.phases) summary(p,false);
    summary({...s.totals,start:0,end:s.now,source:s.done?'本轮结束':'当前快照'},true);
    for (const p of s.packets) {
      append({type:'原报',phase:p.phase,seq:p.seq,at:p.sent,eventId:p.eventId,status:statusText[p.status],
        delivered:p.delivered,lostAt:p.lostAt,delayMs:p.delayMs,path:p.path,fragments:p.fragments,reason:p.reason});
    }
    for (const r of s.routes) {
      append({type:'路由',at:r.t,eventId:r.eventId,peer:r.peer??'不可达',metric:r.metric,hops:r.hops,reason:r.reason});
    }
    function cell(value) {
      let text=String(value??'');
      if (typeof value==='string' && /^\s*[=+\-@]/.test(text)) text="'"+text;
      return '"'+text.replaceAll('"','""')+'"';
    }
    return '\ufeff'+result.map(row=>row.map(cell).join(',')).join('\r\n')+'\r\n';
  }

  C.Analysis={summarize,view,csv};
})();
