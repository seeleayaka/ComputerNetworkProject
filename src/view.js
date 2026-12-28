'use strict';
(() => {
  const C=globalThis.Campus;
  const fmt=t=>t==null?'—':(t/1000).toFixed(3)+' s';
  const escape=s=>String(s).replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]));
  const tag=(s,cls='')=>'<span class="pill '+cls+'">'+s+'</span>';
  const note=(s,cls='')=>'<div class="note '+cls+'">'+s+'</div>';
  const opt=(name,val,checked)=>'<option value="'+escape(val)+'" '+(checked?'selected':'')+'>'+escape(name)+'</option>';
  const code=s=>'<div class="code">'+escape(s)+'</div>';
  const dl=(k,v)=>'<dl><dt>'+k+'</dt><dd>'+v+'</dd></dl>';
  const icon=n=>'<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2">'+({
    play:'<path d="M6 4L19 12 6 20Z" fill="currentColor"/>',
    pause:'<path d="M8 5V19M16 5V19" stroke-width="4"/>',
    settings:'<path d="M3 7H7 M13 7H21 M3 17H11 M17 17H21"/><circle cx="10" cy="7" r="3"/><circle cx="14" cy="17" r="3"/>'
  }[n])+'</svg>';
  const table=(heads,rows)=>'<div class="scroll"><table><thead><tr>'+heads.map(s=>'<th>'+s+'</th>').join('')+
    '</tr></thead><tbody>'+rows.map(r=>'<tr>'+r.map(s=>'<td>'+s+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
  const activeRoute=lab=>lab.nodes.R1.lookup(C.TARGET);
  const state=r=>!r?'pending':r.delivered!==null?(r.hops.some(e=>e.link==='R1-R2')?'via':'main'):
    r.reason || (r.wireFault && !r.parts)?'loss':'transit';
  const stateText={main:'主路交付',via:'绕行交付',transit:'在途或待重组',loss:'发生丢失',pending:'尚未发送'};

  // Read the current device tables solely to draw the prospective path.
  function projection(lab) {
    const paths=new Set();
    let node=lab.nodes.A, incoming=null;
    while (node!==lab.nodes.B) {
      let p;
      if (node.nic) p=node.nic;
      else if (node.fdb) p=[...node.ports.values()].find(port=>port!==incoming && port.up);
      else p=node.ports.get(node.lookup(C.TARGET)?.port);
      if (!p?.up || paths.has(p.link.name)) break;
      const l=p.link;
      paths.add(l.name);
      incoming=p===l.a?l.b:l.a;
      node=incoming.owner;
    }
    return paths;
  }
  const locations={A:[49,81],S1:[163,81],R1:[280,81],R2:[280,226],
    R3:[540,226],R4:[540,81],S2:[657,81],B:[771,81]};
  // A moving marker represents a real TX in its propagation window, never a predicted hop.
  function inFlight(lab) {
    const groups=new Map(), changed=new Set();
    const maxDelay=Math.max(...Object.values(lab.links).map(l=>l.delay));
    for (let i=lab.log.length-1;i>=0;i--) {
      const e=lab.log[i];
      if (lab.now-e.t>=maxDelay) break;
      if (e.kind==='LINK') { changed.add(e.node); continue; }
      if (e.kind!=='TX' || e.proto!=='DATA' || changed.has(e.link) || lab.now>=e.t+e.delay) continue;
      const key=[e.t,e.seq,e.from,e.to].join('/');
      const item=groups.get(key)||{from:e.from,to:e.to,seq:e.seq,count:0,ratio:(lab.now-e.t)/e.delay};
      item.count++;
      groups.set(key,item);
    }
    return [...groups.values()];
  }
  function markerView(lab) {
    return inFlight(lab).map(({from,to,seq,count,ratio})=>{
      const [a,b]=locations[from], [x,y]=locations[to];
      const length=Math.hypot(x-a,y-b), margin=Math.min(.4,40/length);
      const q=margin+(1-2*margin)*ratio;
      const label=count===1?'#'+seq:'×'+count;
      return '<g transform="translate('+(a+(x-a)*q)+' '+(b+(y-b)*q)+')"><title>原报 #'+seq+'　'+
        from+' → '+to+'　'+count+' 份在途</title><rect x="-19" y="-13" width="38" height="26" rx="7" '+
        'fill="#2059a0" stroke="white" stroke-width="2"/><text x="0" y="5" style="fill:white;font-size:15px">'+label+'</text></g>';
    }).join('');
  }
  function mapView(lab) {
    const route=activeRoute(lab), via=route?.peer==='R2', up=lab.primary.up;
    const active='#00776a',dark='#153753',muted='#91aabb',alert='#bd4b24';
    let s='<svg viewBox="0 0 820 292" role="group" aria-label="当前各端口的可用路径，虚线为未选路径">';
    const draw=(path,on,bad=false)=>{
      const color=on?active:bad?alert:'#a5b9c8';
      s+='<path d="'+path+'" fill="none" stroke="'+color+'" stroke-width="'+(on?4:2.7)+'" '+(on?'':'stroke-dasharray="7 7"')+'/>';
    };
    const text=(x,y,label,c='')=>'<text x="'+x+'" y="'+y+'" class="'+c+'">'+label+'</text>';
    const arrow=(x,y,a=0)=>'<path transform="translate('+x+' '+y+') rotate('+a+')" d="M-5 -6L2 0 -5 6" stroke="'+active+'" stroke-width="3.5" stroke-linecap="round" fill="none"/>';
    const paths=projection(lab);
    const segments=[
      ['A-S1','M49 81H163',106,81],['S1-R1','M163 81H280',222,81],
      ['R4-S2','M540 81H657',598,81],['S2-B','M657 81H771',714,81],
      ['R1-R4',up?'M280 81H540':'M280 81H391M429 81H540',410,81],
      ['R1-R2','M280 81V226',280,154,90],['R2-R3','M280 226H540',410,226],
      ['R3-R4','M540 226V81',540,154,-90]
    ];
    for (const [name,d,x,y,a] of segments) {
      draw(d,paths.has(name),!lab.links[name].up);
      if (paths.has(name)) s+=arrow(x,y,a);
    }
    if(!up) s+='<circle cx="410" cy="81" r="16" fill="#ffeadf"/><path d="M403 74L417 88M417 74L403 88" stroke="'+alert+'" stroke-width="4" stroke-linecap="round"/>';
    s+=text(410,54,up?'主链路　MTU 1500':'主链路断开',up?'':'failed')+
      text(410,195,'备用段　MTU '+lab.config.mtu,via?'active':'')+
      text(410,271,via?'R2 出口':'','active');
    const node=(x,y,name,caption,color,router=false)=>{
      let art;
      if (router) {
        art='<circle r="30" fill="'+color+'" stroke="white" stroke-width="3"/><path d="M-16 0H16 M0 -16V16 M-10 -6L-16 0 -10 6 M10 -6L16 0 10 6 M-6 -10L0 -16 6 -10 M-6 10L0 16 6 10" fill="none" stroke="#fff" stroke-width="2.6" stroke-linejoin="round"/>';
      } else if (name.startsWith('S')) {
        art='<path d="M-29 -11L-21 -20H31V7L24 16H-29Z" fill="#e2eef6" stroke="'+dark+'" stroke-width="2.5" stroke-linejoin="round"/><path d="M-29 -11H24V16 M24 -11L31 -20" fill="none" stroke="'+dark+'" stroke-width="2.5"/><path d="M-22 4h7m4 0h7m4 0h7m4 0h7" stroke="'+dark+'" stroke-width="7"/>';
      } else {
        art='<rect x="-29" y="-23" width="58" height="41" rx="6" fill="#fff" stroke="'+dark+'" stroke-width="3"/><rect x="-23" y="-17" width="46" height="28" rx="2" fill="#dfedf6"/><path d="M-13 -11L-6 -4 -13 3M-1 3H12" stroke="'+active+'" stroke-width="3" fill="none"/><path d="M0 18V26M-14 26H14" stroke="'+dark+'" stroke-width="4"/>';
      }
      s+='<g class="device" role="button" tabindex="0" data-device="'+name+'" aria-label="查看 '+caption+' 设备表" transform="translate('+x+' '+y+')"><rect x="-42" y="-38" width="84" height="78" fill="transparent"/>'+art+text(0,y>100?53:-43,caption)+'</g>';
    };
    node(...locations.A,'A','主机 A'); node(...locations.S1,'S1','S1');
    node(...locations.R1,'R1','R1',route?dark:alert,true); node(...locations.R4,'R4','R4',dark,true);
    node(...locations.S2,'S2','S2'); node(...locations.B,'B','主机 B');
    node(...locations.R2,'R2','R2',via?active:muted,true); node(...locations.R3,'R3','R3',via?active:muted,true);
    s+=text(94,144,'192.168.10.10/24','info')+text(94,169,'网关 192.168.10.1','info')+
      text(726,144,'192.168.20.10/24','info')+text(726,169,'网关 192.168.20.1','info');
    return s+'<g id="flight" pointer-events="none"></g></svg>';
  }
  function routerStrip(lab) {
    const r=activeRoute(lab), stored=lab.nodes.R1.routes.get(C.DEST);
    return dl('R1 目的网段',C.DEST)+dl('下一跳',r?.peer||'不可达')+
      dl('距出口 R4',r?(r.metric-1)+' 跳':'—')+dl('本地度量',r?.metric??stored?.metric??'—');
  }
  function statView(s) {
    return dl('原报发送',s.sent)+dl('完整交付',s.received)+dl('丢失原报',s.lost)+dl('生成分片',s.fragments)+
      dl('R1 选路耗时',s.routeMs===null?'—':(s.routeMs/1000).toFixed(2)+'<small> s</small>')+
      dl('首包恢复',s.recoveryMs===null?'—':(s.recoveryMs/1000).toFixed(2)+'<small> s</small>')+
      dl('最长漏收估算',s.down===null?'—':(s.slotMs/1000).toFixed(2)+'<small> s</small>');
  }
  function packetView(row,pinned) {
    if (!row) return '<h2>等待首个数据报</h2><div class="empty">0.250 秒时，A 会比较本地与目的网络号，再将帧交给 S1。点击“开始”推进时钟，也可选下方“定位”观察不同阶段。</div>';
    const events=row.events, orig=events[0], p=orig.header, status=state(row);
    const split=events.find(e=>e.kind==='SPLIT'), end=events.find(e=>e.kind==='DELIVER');
    const drop=events.find(e=>e.kind==='DROP'), icmp=events.find(e=>e.kind==='ICMP_RX');
    const waiting=events.filter(e=>e.kind==='BUFFER').at(-1);
    const forwards=events.filter(e=>e.kind==='FORWARD' || e.kind==='SPLIT');
    const headerButton=(label,id)=>'<button class="textBtn" data-header="'+id+'">'+label+'</button>';
    let s='<div class="between"><h2>原报 #'+row.seq+'　'+p.len+' B</h2>'+tag(stateText[status],status==='loss'?'bad':status==='via'?'alt':'')+
      '<div class="group"><button class="compact" data-trace>逐跳记录 ↗</button>'+
      (pinned?'<button class="compact" data-follow>跟随最新</button>':'')+'</div></div>';
    s+='<p class="path">'+row.path.join(' → ')+'</p><div class="sub">'+fmt(row.sent)+' 发出　标识 0x'+C.hex(p.id)+'　DF '+Number(p.df)+'　TTL '+p.ttl+
      (end?' → '+row.ttl:'')+'</div>';
    if (drop || row.wireFault) {
      s+=note((drop?drop.node+'　'+drop.message:row.wireFault)+(icmp?'。A 收到 ICMP '+icmp.type+'/'+icmp.code+
        (icmp.mtu?'，下一跳 MTU '+icmp.mtu+' B':''):'')+(waiting && !drop?'。B 等待缺片，尚未结算。':''),'bad');
    }
    if (split) {
      const parts=split.fragments;
      s+='<div class="between"><h3>'+split.node+' 出口分片　MTU '+split.mtu+'</h3><button class="compact" data-header="source">原始首部</button></div>';
      s+='<div class="bar" aria-label="各分片载荷，单位字节">'+parts.map(f=>'<i style="flex:'+ (f.len-20)+'">'+
        ((f.len-20)/(p.len-20)>.12?(f.len-20)+' B':'')+'</i>').join('')+'</div>';
      s+=table(['片号','总长 B','偏移','MF','TTL','校验和 ↗'],parts.map((f,i)=>[i+1,f.len,f.off,+f.mf,f.ttl,
        headerButton('0x'+C.hex(f.sum),i)]));
      const count=waiting?.ranges.length||0;
      s+=note('B 已收 '+count+'/'+parts.length+' 片。'+(end?fmt(end.t)+' 重组并校验通过，交付 '+end.payload+' B 应用数据。':
        drop?'未交付此原报。':'按偏移 × 8 归位，等待载荷连续覆盖。'));
    } else {
      s+='<p>源网段 '+orig.local+'，目的网段 '+orig.remote+'。首帧交给 '+orig.target+'。</p>';
      s+='<h3>逐跳首部变化</h3>'+table(['发送方','出接口','总长 B','TTL','校验和 ↗'],
        [['A','eth0',p.len,p.ttl,headerButton('0x'+C.hex(p.sum),'source')],...forwards.map(e=>
          [e.node,e.out,e.fragments[0].len,e.fragments[0].ttl,headerButton('0x'+C.hex(e.fragments[0].sum),'hop'+e.n)])]);
      if (end) s+=note(fmt(end.t)+' 交付，耗时 '+(end.t-row.sent)+' ms。UDP 校验通过，应用数据 '+end.payload+' B。');
    }
    return s;
  }
  function deviceView(lab,name) {
    const d=lab.nodes[name];
    let s='<div class="between"><h2>'+name+' 本地状态</h2><select id="deviceChoice" aria-label="查看设备">'+
      Object.keys(lab.nodes).map(x=>opt(x,x,x===name)).join('')+'</select></div>';
    if (d.routes) {
      s+='<h3>路由表</h3>'+table(['前缀','下一跳','接口','度量'],d.table().map(r=>[r.prefix,
        !r.active?'不可达':r.via||'直连',r.port,r.active?r.metric:r.metric===16?'16':'停用']));
    }
    if (d.fdb) {
      s+='<h3>MAC 转发表</h3>'+table(['源 MAC','学习端口','最后学习'],[...d.fdb].map(([m,e])=>[m,e.port,fmt(e.time)]));
      s+=note('只从源 MAC 学习入端口。未知单播或广播向其他可用端口泛洪。同一入端口不回送。');
      s+=lab.log.filter(e=>e.node===name && e.kind==='LEARN').map(e=>'<p>'+fmt(e.t)+'　'+e.message+'</p>').join('');
    }
    if (d.cache) {
      s+='<h3>ARP 缓存</h3>'+(d.cache.size?table(['IPv4','MAC','端口'],[...d.cache.values()].map(e=>[e.ip,e.mac,e.port])):'<p>当前无条目</p>');
    }
    if (d.nic) s+='<p>IP '+d.nic.ip+'/'+d.nic.bits+'　网关 '+d.gateway+'</p><p>MAC '+d.nic.mac+'</p>'+
      '<p>等待 ARP '+d.pending.size+' 组，重组缓存 '+d.reassembly.groups.size+' 组，完整交付 '+d.received.size+' 个。</p>';
    if (d.routes) s+='<h3>接口</h3>'+table(['名称','地址','MTU','状态'],[...d.ports.values()].map(p=>[p.name,p.ip+'/'+p.bits,p.mtu,p.up?'连接':'断开']));
    return s;
  }
  function ripView(lab,idx) {
    const changes=lab.stats().routes;
    const rec=lab.log.filter(e=>e.kind==='RIP_RX' && e.node==='R1' && e.entries.some(x=>x.net==='192.168.20.0')).reverse();
    const learned=lab.log.filter(e=>e.kind==='ROUTE' && e.node==='R1' && e.prefix===C.DEST && e.next.metric<16).at(-1);
    const m=rec.find(e=>e.n===idx) || rec.find(e=>learned && learned.t===e.t && learned.next.peer===e.peer) || rec[0];
    let s='<h2>R1 → '+C.DEST+'</h2>';
    s+=table(['仿真时刻','下一跳','距 R4','本地度量'],changes.map(r=>[fmt(r.t),r.metric===16?'不可达':r.peer,
      r.metric===16?'—':(r.metric-1)+' 跳',r.metric]));
    if (!m) return s;
    s+='<div class="between"><h3>收到的通告</h3><button class="compact" data-ripdetail="'+m.n+'">报文字节</button><select id="ripChoice" aria-label="选择 R1 收到的通告">'+
      rec.map(e=>opt(fmt(e.t)+'　'+e.peer+' → R1',e.n,e===m)).join('')+'</select></div>';
    s+='<p>响应 2　版本 2　UDP 520　源 '+m.src+'</p>';
    s+=table(['目的网段','通告值','加 1 后候选'],m.entries.map(x=>[x.net+'/'+x.bits,x.metric,Math.min(16,x.metric+1)]));
    s+='<p>直连网段代价为 1，16 表示不可达。负时间对应预热阶段。</p>';
    return s;
  }
  const filters={'关键事件':['LINK','ROUTE','SPLIT','DROP','DELIVER','WIRE_DROP','INVALID'],'地址解析':['ARP','ARP_TIMEOUT','LEARN','SWITCH'],
    '路由交换':['LINK','ROUTE','RIP_RX','RIP_TX','GC'],'数据转发':['SEND','FORWARD','SPLIT','BUFFER','DELIVER','REASSEMBLED'],
    '丢包与差错':['DROP','WIRE_DROP','INVALID','ICMP_TX','ICMP_RX'],'全部事件':null};
  function logView(lab,filter) {
    const list=lab.log.filter(e=>!filters[filter] || filters[filter].includes(e.kind)).reverse();
    return '<div class="between"><h2>'+list.length+' 条记录</h2><select id="filter" aria-label="日志类型">'+
      Object.keys(filters).map(x=>opt(x,x,x===filter)).join('')+'</select></div><p>最新在前，点击记录查看字段。负时间为预热。</p>'+
      list.slice(0,120).map(e=>'<button class="entry" data-event="'+e.n+'"><time>'+fmt(e.t)+'</time><b>'+e.node+'</b><span>'+
        (e.seq?'#'+e.seq+'　':'')+escape(e.message)+'</span></button>').join('')+(list.length>120?note('只显示最近 120 条，可导出完整日志。'):'');
  }
  function headerView(h) {
    const bytes=Uint8Array.from(h.hex.split(' '),s=>parseInt(s,16));
    const verified=C.checksum(bytes)===0;
    const trace=[];
    bytes[10]=bytes[11]=0;
    const computed=C.checksum(bytes,trace);
    return '<p>'+h.src+' → '+h.dst+'　协议 '+h.proto+'　TTL '+h.ttl+'</p>'+code(h.hex)+
      table(['版本 / IHL','总长','标识','DF','MF','偏移','载荷起点'],[['4 / 5',h.len,'0x'+C.hex(h.id),+h.df,+h.mf,h.off,h.off*8+' B']])+
      '<h3>IPv4 首部校验和</h3><p>从 0 起算，把偏移 10、11 的字节置零，按网络字节序逐个相加，回卷进位后取反。</p>'+
      table(['字节偏移','16 位字','相加结果','回卷后'],trace.map(t=>[t.offset+'–'+(t.offset+1),C.hex(t.word),C.hex(t.raw,5),C.hex(t.sum)]))+
      note('计算结果 0x'+C.hex(computed)+'。'+(verified?'含校验和字段的折叠和为 0xFFFF，校验通过。':'校验失败。'));
  }
  function traceView(row) {
    return '<h3>原始事件</h3><p>按时间和队列顺序排列。点开单条记录可核对地址、帧长与完整首部。</p>'+
      row.events.map(e=>'<button class="entry" data-event="'+e.n+'"><time>'+fmt(e.t)+'</time><b>'+e.node+'</b><span>'+
        escape(e.message)+(e.header?.off?'　偏移 '+e.header.off:'')+'</span></button>').join('');
  }
  function compareView(samples) {
    return '<p>每一行都新建一次仿真。以默认参数为基准，只改变一个条件，点击实验名查看该次完整结果。</p><h3>按原始数据报统计</h3>'+
      table(['独立实验','交付','丢失','生成片数','选路耗时','首包恢复'],samples.map(({name,s},i)=>
        ['<button data-sample="'+i+'">'+name+'</button>',s.received,s.lost,s.fragments,fmt(s.routeMs),fmt(s.recoveryMs)]))+
      note('首包恢复从首次断链算起，终点为故障后发出的首个成功原报到达 B。DF 或缺片组可能等到主链路恢复才有首个完整交付。')+
      '<p>选路耗时取 R1 到目的网段的最后一次有效变化，需再观察一个周期确认稳定。最长漏收估算以断链窗口内连续丢失的原报数乘 0.5 秒。</p>';
  }
  C.UI={fmt,escape,code,table,opt,dl,icon,note,activeRoute,state,stateText,mapView,inFlight,markerView,routerStrip,statView,packetView,
    deviceView,ripView,logView,headerView,traceView,compareView};
})();
