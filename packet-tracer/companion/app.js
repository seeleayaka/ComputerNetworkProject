'use strict';
(function () {
  const $=id=>document.getElementById(id);
  const all=selector=>Array.from(document.querySelectorAll(selector));
  const icon=name=>'<svg class="ic" aria-hidden="true"><use href="#'+name+'"/></svg>';
  const seconds=ms=>(ms/1000).toFixed(3);
  const hex=(num,width=4)=>'0x'+num.toString(16).toUpperCase().padStart(width,'0');
  const names=['正常','断链','恢复'];
  const measures=window.PTMeasures, traces=window.PTTraces;
  const obs=window.PTObservations;
  function download(name,data,type) {
    const a=document.createElement('a');
    a.href=URL.createObjectURL(new Blob([data],{type}));
    a.download=name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(()=>URL.revokeObjectURL(a.href),1500);
  }
  function chosen(button,yes) {
    button.setAttribute('aria-pressed',String(yes));
    button.classList.toggle('chosen',yes);
  }
  function setPage() {
    pause();
    const ids=['monitor','routes','trace','protocols','fragments','record'];
    const target=location.hash.slice(1);
    const page=ids.includes(target)?target:'monitor';
    for (const id of ids) $(id).hidden=id!==page;
    for (const tab of all('nav a')) {
      if (tab.hash==='#'+page) tab.setAttribute('aria-current','page');
      else tab.removeAttribute('aria-current');
    }
    window.scrollTo(0,0);
  }
  for (const id of ['help','open-labs']) $(id).onclick=()=>$('guide').showModal();
  document.querySelector('.print').onclick=()=>window.print();
  window.addEventListener('hashchange',setPage);

  // The sample grid and the packet trace are two distinct native experiments.
  let stage=1,probe=4,side='path';
  function summaryRow({samples},i) {
    const failed=samples.find(s=>s.reply===null);
    const recovered=failed && samples.find(s=>s.sent>failed.sent&&s.reply!==null);
    return {stage:names[i],sent:samples.length,received:samples.filter(s=>s.reply!==null).length,
      fragments:samples.reduce((n,s)=>n+s.fragments,0),outageStart:failed?failed.sent/1000:null,
      recovery:recovered?recovered.reply/1000:null};
  }
  const summary=measures.map(summaryRow);
  function buildMatrix() {
    let out='<span class="data-label">仿真秒</span>'+measures[0].samples.map(s=>'<span>'+s.sent/1000+' s</span>').join('')+
      '<span class="ratio">成功 / 发送</span><span class="count">分片</span>';
    measures.forEach(({samples},i)=>{
      out+='<strong>'+names[i]+'</strong>';
      samples.forEach(({sent,rtt,fragments},j)=>{
        const [kind,mark,title]=rtt===null?['fail','cross','未送达']:fragments?['detour','split','绕行分片']:['direct','tick','主路'];
        const detail=names[i]+' '+sent/1000+' 秒，'+title+(rtt===null?'':'，往返 '+rtt+' 毫秒');
        out+='<button data-at="'+i+'-'+j+'" class="dot '+kind+'" title="'+detail+'" aria-label="'+detail+'">'+icon(mark)+'</button>';
      });
      out+='<b class="ratio">'+summary[i].received+' / '+samples.length+'</b><b class="count">'+summary[i].fragments+'</b>';
    });
    $('matrix').innerHTML=out;
    for (const button of all('#matrix button')) button.onclick=()=>{
      [stage,probe]=button.dataset.at.split('-').map(Number);
      side='path';
      showSample();
    };
    for (const button of all('#direction button')) button.onclick=()=>{
      side=button.dataset.side;
      showSample();
    };
    const first=measures[1].samples.find(s=>s.reply!==null);
    const points=[
      [1,'通告不可达','R1 发往 R2 的度量为 16'],
      [18375,'收到备用通告','R2 向 R1 通告 3 跳'],
      [first.sent+3,'请求已改道','R2 收到 R1 的请求'],
      [first.reply,'首个有效应答','Echo Reply 回到 PC-A']
    ];
    $('milestones').innerHTML=points.map(([time,title,note])=>
      '<li><b>'+seconds(time)+' s</b><strong>'+title+'</strong><small>'+note+'</small></li>').join('');
  }
  function showSample() {
    const {events,samples}=measures[stage],sample=samples[probe];
    const {sent,arrival,reply,fragments,rtt}=sample;
    const lost=rtt===null,switched=stage===2&&fragments;
    for (const b of all('#matrix button')) chosen(b,b.dataset.at===stage+'-'+probe);
    for (const button of all('#direction button')) {
      button.disabled=lost&&button.dataset.side==='back';
      button.title=button.disabled?'没有 Echo Reply 回程':'';
      chosen(button,button.dataset.side===side);
    }
    $('scene').textContent=names[stage]+' · 第 '+(probe+1)+' 次探测';
    $('scene-status').textContent='T + '+seconds(sent)+' s';
    const path=sample[side];
    window.PTMap($('sample-map'),{path,broken:stage===1,dropped:lost});
    $('path-desc').textContent=path.join('　→　')+(lost?'　×':'');
    $('result-title').textContent=lost?'R1 丢弃请求':switched?'去程绕行，回程直连':fragments?'备用路径已接管':stage===2?'已回到主链路':'主链路正常';
    $('result-rtt').innerHTML=lost?'—':rtt+' <small>ms</small>';
    $('result-frags').innerHTML=fragments+' <small>片</small>';
    const message=lost?'PC-B 没有收到请求。此时 R1 无可用路由，返回的 ICMP 主机不可达不能计作有效应答。':
      switched?'0.003 s 时，R2 收到按旧路转发的请求，同时 R1 收到 1 跳通告。PC-B 在 0.009 s 收齐三片，回程直接经过 R4 → R1。':
      fragments?'R1 经 10.0.12.2 转发。R2 的出口 MTU 为 620 B，PC-B 在 '+seconds(arrival)+' s 收齐三片，PC-A 在 '+seconds(reply)+' s 收到应答。':
      'R1 的下一跳为 10.0.14.2。1500 B 数据报可整包通过主链路。PC-B 在 '+seconds(arrival)+' s 收到，PC-A 在 '+seconds(reply)+' s 收到应答。';
    $('result-note').textContent=message;
    $('explore').innerHTML=(lost?'对照收敛后的逐跳记录':switched?'对照备用稳态记录':'查看稳态逐跳记录')+icon('right');
    const until=samples[probe+1]?.sent??40000;
    const rows=events.filter(([t])=>t>=sent&&t<until);
    $('event-title').textContent=names[stage]+'组 ['+sent/1000+', '+until/1000+') s，共 '+rows.length+' 行。包含 ICMP 和 RIP，符号 -- 表示本机生成。';
    $('event-rows').innerHTML=rows.map(([t,from,to])=>'<tr><td>'+seconds(t)+'</td><td>'+from+'</td><td>'+to+'</td></tr>').join('');
    $('event-rows').closest('.scroll').scrollTop=0;
  }
  $('explore').onclick=()=>{
    chooseTrace(measures[stage].samples[probe].fragments?1:stage,stage===1&&probe<4?3:0);
    location.hash='trace';
  };

  // Only compare snapshots from the same native run. The scale shows the transition window.
  let routeRows=[],routeOp='down';
  function routeFrame(index) {
    const i=Math.max(0,Math.min(index,routeRows.length-1)),row=routeRows[i];
    $('route-index').value=i;
    $('route-prev').disabled=i===0;
    $('route-next').disabled=i===routeRows.length-1;
    $('route-clock').textContent='T + '+seconds(row[1])+' s';
    const targets=[['R1','192.168.20.0/24'],['R4','192.168.10.0/24']];
    $('route-snapshot').innerHTML=targets.map(([name,net],n)=>{
      const via=row[2+n],main=via?.startsWith('10.0.14.');
      const cells=via?['RIP','G0/'+(main?'1':'2'),via,main?'120/1':'120/3']:['无条目','—','—','—'];
      return '<tr><th>'+name+'</th><td>'+net+'</td>'+cells.map(cell=>'<td>'+cell+'</td>').join('')+'</tr>';
    }).join('');
    $('route-message').textContent=!row[2]&&!row[3]?'两端都已撤下原路由，还没有可用的备用路由。':
      !row[2]?'R4 已经能去宿舍区，R1 还不能到图书馆，双向通信尚未恢复。':
      row[2]==='10.0.14.2'?'两端均已选择主路，下一跳重新指向对端网关。':
      routeOp==='up'?'主路端口已经开启，两端还在使用三跳路由。':'去程和回程都已安装三跳路由。再检查后续更新，验证路径是否保持不变。';
  }
  function routeChart(op) {
    routeOp=op;
    const down=op==='down';
    for (const b of all('#operation button')) chosen(b,b.dataset.op===op);
    routeRows=window.PTGateways.filter(r=>r[0]===op);
    const clocks=[2,3].map(col=>routeRows.find(r=>down?!!r[col]:r[col]?.startsWith('10.0.14.'))[1]);
    const stable=Math.max(...clocks);
    const end=down?26000:6;
    $('route-bars').innerHTML=clocks.map((t,i)=>{
      const title=i?'R4 → 宿舍区':'R1 → 图书馆';
      return '<div class="gateway"><div class="bar"><strong>'+title+'</strong><span>'+seconds(t)+' s 切换</span></div>'+
        '<div class="signal"><button title="查看切换前" class="'+(down?'fail':'detour')+'" style="width:'+(t/end*100)+'%" data-to="'+(t-1)+'">'+(down?'无路由':'3 跳')+'</button>'+
        '<button title="查看切换后" class="'+(down?'detour':'direct')+'" data-to="'+t+'">'+(down?'3 跳':'1 跳')+'</button></div></div>';
    }).join('')+'<div class="bar hint"><span>0 s</span><span>切换窗口</span><span>'+seconds(end)+' s</span></div>';
    $('route-caption').textContent='色带按相邻读数延伸，点击可定位切换前后。两方向相差 '+seconds(Math.abs(clocks[0]-clocks[1]))+
      ' s，双向稳定观测值 '+seconds(stable)+' s。后续抽查至 '+seconds(routeRows.at(-1)[1])+' s，未见变化。';
    for (const b of all('#route-bars button')) b.onclick=()=>routeFrame(routeRows.findIndex(r=>r[1]===+b.dataset.to));
    $('route-index').max=routeRows.length-1;
    routeFrame(routeRows.findIndex(r=>r[1]===(down?Math.min(...clocks):stable)));
  }
  $('route-prev').onclick=()=>routeFrame(+$('route-index').value-1);
  $('route-next').onclick=()=>routeFrame(+$('route-index').value+1);
  $('route-index').oninput=e=>routeFrame(+e.target.value);
  for (const b of all('#operation button')) b.onclick=()=>routeChart(b.dataset.op);

  let trace=1,ms=4,timer=null;
  function pause() {
    clearInterval(timer);
    timer=null;
    $('play').textContent='播放';
  }
  function chooseTrace(i,t=0) {
    pause();
    trace=i;
    const item=traces[i],route=item.route;
    for (const [n,button] of all('#route-options button').entries()) chosen(button,n===i);
    $('route-info').textContent='R1　'+route[1]+'　['+route[4]+'] via '+route[3]+'　'+route[2].replace('GigabitEthernet','G');
    const end=item.events.at(-1)[0];
    $('range').max=end;
    $('duration').textContent=end+' ms';
    $('steps').innerHTML=Array.from({length:end+1},(_,j)=>{
      const events=item.events.filter(([time])=>time===j);
      const targets=events.map(([,from,to])=>from==='--'?to+' 本机':from+' → '+to);
      return '<button data-ms="'+j+'"><b>'+j+' ms</b><span>'+targets.join('　·　')+'</span></button>';
    }).join('');
    for (const button of all('#steps button')) button.onclick=()=>{ pause(); showStep(+button.dataset.ms); };
    showStep(t);
  }
  function showStep(t) {
    const item=traces[trace],backup=trace===1,end=+$('range').max;
    ms=Math.max(0,Math.min(t,end));
    const here=item.events.filter(([stamp])=>stamp===ms);
    const arrived=backup?9:5,request=ms<=arrived;
    const path=backup?['PC-A','S1','R1','R2','R3','R4','S2','PC-B']:['PC-A','S1','R1','R4','S2','PC-B'];
    window.PTMap($('trace-map'),{path:request?path:path.reverse(),broken:backup,active:here,timed:true});
    $('range').value=ms;
    $('cursor').textContent=ms+' ms';
    $('prev').disabled=ms===0;
    $('next').disabled=ms===end;
    $('step-phase').textContent=request?'Echo Request':'Echo Reply';
    for (const button of all('#steps button')) chosen(button,+button.dataset.ms===ms);
    let title='逐跳转发',tip='交换机学习源 MAC 地址并按目的 MAC 转发，同一子网内转发不减少 IP 的 TTL。';
    if (!ms) {
      title='PC-A 发出请求';
      tip='目标不在宿舍网段，交给网关 192.168.10.1。1472 B 数据加上 8 B ICMP 首部和 20 B IP 首部，合计 1500 B。';
    } else if (ms===2) {
      title='R1 查路由表';
      tip='匹配 192.168.20.0/24，下一跳 '+item.route[3]+'，度量 '+item.route[4].split('/')[1]+' 跳。120 是 RIP 的管理距离。';
    } else if (ms===3) {
      title=backup?'R2 接收 1500 B 原报':'R4 收到完整请求';
      tip=backup?'R2 入站 TTL 31，标识 0x0008。出口 IP MTU 只有 620 B。减去 20 B 首部，每片最多携带 600 B，有多条本机生成事件。':
        '主链路的 IP MTU 为 1500 B，恰好够用。R4 再根据直连路由转发到图书馆网段。';
    } else if (backup&&ms>=4&&ms<=6) {
      const j=ms-4,offset=[0,600,1200][j];
      title='R3 收到第 '+(j+1)+' 片';
      tip='IPv4 ID 0x0008，TTL 30，总长 '+(j===2?300:620)+' B，MF '+(j===2?0:1)+'。界面显示 '+hex(offset,3)+'，即 '+offset+' B，对应 8 B 单位的偏移值 '+offset/8+'。';
    } else if (backup&&ms>=7&&ms<9) {
      title='PC-B 等待其余分片';
      tip='已收到 '+(ms-6)+' 片，覆盖前 '+((ms-6)*600)+' 字节载荷。中间的路由器和交换机均独立转发每一片。';
    } else if (ms===arrived) {
      title=backup?'PC-B 完成重组':'PC-B 收到原报';
      tip=backup?'0～599、600～1199、1200～1479 三段连续且末片 MF=0。PC-B 的 OSI Model 确认重组成功，才把 ICMP 交给上层。':
        '整包到达 PC-B，交给 ICMP 处理。首个应答事件在下一毫秒出现。';
    } else if (ms===end) {
      title='PC-A 收到回显应答';
      tip='往返 '+end+' 仿真毫秒。本次单发记录从请求发出开始计时，不能用作故障恢复耗时。';
    } else if (!request) {
      title='应答返回宿舍区';
      tip=backup?'只有 R2 朝 R3 的出口设置了 620 B。应答从 R3 发往 R2 并走 R2 的另一出口，回程未分片。':
        'R4 经 R1 返回宿舍区，回程未分片。';
    }
    $('step-title').textContent=title;
    $('step-list').innerHTML=here.map(([,from,to])=>'<span>'+(from==='--'?to+' 本机':from+' → '+to)+'</span>').join('');
    $('step-tip').textContent=tip;
    if (ms===end) {
      pause();
      $('play').textContent='重播';
    }
  }
  $('route-options').innerHTML=traces.map(t=>'<button>'+t.title+'</button>').join('');
  for (const [i,b] of all('#route-options button').entries()) b.onclick=()=>chooseTrace(i);
  $('range').oninput=e=>{ pause(); showStep(+e.target.value); };
  $('prev').onclick=()=>{ pause(); showStep(ms-1); };
  $('next').onclick=()=>{ pause(); showStep(ms+1); };
  $('play').onclick=()=>{
    if (timer!==null) { pause(); return; }
    if (ms===+$('range').max) showStep(0);
    timer=setInterval(()=>showStep(ms+1),950);
    $('play').textContent='暂停';
  };
  document.addEventListener('visibilitychange',()=>{ if (document.hidden) pause(); });
  $('calc').onclick=()=>{
    setParams(trace===1?620:1500,trace===1&&ms>=4&&ms<=6?ms-4:0);
    location.hash='fragments';
  };

  // Construct a new datagram locally. Only the observed IP fields are shared with the lab.
  let frame=null,selected=1,received=[];
  const frames=window.CampusFrames;
  function setParams(mtu,index) {
    $('params').reset();
    $('mtu').value=mtu;
    $('ttl').value=mtu===620?30:31;
    $('omit').checked=false;
    selected=index;
    compute();
  }
  function compute() {
    const total=$('total').valueAsNumber,mtu=$('mtu').valueAsNumber,ttl=$('ttl').valueAsNumber;
    const df=$('df').checked;
    const notice=$('notice');
    $('payload').textContent='';
    $('parts').replaceChildren();
    document.querySelector('#pieces tbody').replaceChildren();
    $('verify-row').hidden=$('fragment-detail').hidden=true;
    $('pcap').disabled=true;
    notice.className='warn';
    received=[];
    frame=null;
    window.PTInspectHeader(null);
    try { frame=frames.create({total,mtu,df,ttl,id:8}); }
    catch (err) { notice.textContent=err.message; return; }
    $('payload').textContent='本例 PING Size = '+(total-28)+' B。';
    if (frame.blocked) {
      notice.textContent='总长 '+total+' B 超过 MTU '+mtu+' B，DF=1 禁止分片。出口不能转发，通常应返回 ICMP 目的不可达（类型 3、代码 4，需要分片）。';
      return;
    }
    const n=frame.fragments.length,cap=8*Math.floor((mtu-20)/8);
    notice.className='math';
    notice.textContent=n===1?'原报总长不超过 MTU，无需分片。':
      '非末片载荷上限 = ⌊('+mtu+' − 20) ÷ 8⌋ × 8 = '+cap+' B。原载荷 '+(total-20)+' B，生成 '+n+' 片，多出 '+(n-1)*20+' B 首部。';
    if (selected>=n) selected=n-1;
    $('verify-row').hidden=$('fragment-detail').hidden=false;
    $('omit').disabled=n===1;
    if (n===1) $('omit').checked=false;
    const segments=[],rows=[];
    frame.fragments.forEach(({total:size,offset,checksum,mf},i)=>{
      const start=offset*8,bytes=size-20;
      const tag='第 '+(i+1)+' 片，'+bytes+' B 数据，起点 '+start+' B';
      if (n<=32) segments.push('<button class="piece shade'+i%3+'" data-piece="'+i+'" title="'+tag+'" aria-label="'+tag+'" style="flex:'+bytes+'">'+
        (bytes/(total-20)>0.12?bytes+' B':'')+'</button>');
      rows.push('<tr data-piece="'+i+'"><td><button aria-label="检查'+tag+'">'+(i+1)+'</button></td><td>'+size+'</td><td>'+bytes+'</td>'+
        '<td>'+hex(start,3)+' · '+start+'</td><td>'+offset+'</td><td>'+Number(mf)+'</td><td>'+hex(checksum)+'</td></tr>');
    });
    $('parts').innerHTML=segments.join('');
    $('parts').hidden=!segments.length;
    const tbody=document.querySelector('#pieces tbody');
    tbody.innerHTML=rows.join('');
    for (const element of all('[data-piece]')) element.onclick=()=>{
      selected=Number(element.dataset.piece);
      checkPiece();
    };
    checkPiece();
  }
  function checkPiece() {
    if (!frame||frame.blocked) return;
    const omit=$('omit').checked;
    const {fragments,original}=frame,part=fragments[selected];
    received=fragments.filter((f,i)=>!omit||selected!==i);
    const ok=frames.verify(received,original),single=fragments.length===1;
    const pos=part.offset*8,end=pos+part.total-21;
    $('pcap').disabled=received.length===0;
    $('verify').className=ok?'ok':'bad';
    $('verify').textContent=ok?(single?'整包通过首部及 ICMP 校验':'重组成功 · '+(original.length-20)+' B 载荷逐字节一致'):
      '无法完成重组 · 缺少数据区第 '+pos+'～'+end+' 字节';
    $('piece-title').textContent=single?'完整报文':'逐片核对 · 第 '+(selected+1)+' / '+fragments.length+' 片';
    for (const element of all('[data-piece]')) {
      const active=Number(element.dataset.piece)===selected;
      if (element.tagName==='TR') {
        element.classList.toggle('chosen',active);
        element.querySelector('button').setAttribute('aria-pressed',String(active));
      } else chosen(element,active);
      element.classList.toggle('missing',active&&omit);
    }
    window.PTInspectHeader(part.bytes);
    const fields=[['版本 / IHL',0,1],['DSCP',1,2],['总长',2,4],['标识',4,6],['标志 / 偏移',6,8],
      ['TTL',8,9],['协议',9,10],['校验和',10,12],['源 IP',12,16],['目的 IP',16,20]];
    $('bytes').innerHTML=fields.map(([label,a,b])=>'<div><small>'+label+'</small><code>'+
      Array.from(part.bytes.slice(a,b),byte=>hex(byte,2).slice(2)).join(' ')+'</code></div>').join('');
    const flags=new DataView(part.bytes.buffer,part.bytes.byteOffset,part.bytes.byteLength).getUint16(6);
    $('explain').textContent='标志与偏移合写为 '+hex(flags)+'。DF='+Number(!!(flags&0x4000))+'，MF='+Number(part.mf)+
      '，低 13 位为 '+part.offset+'，乘以 8 得到起始字节 '+pos+'。该段覆盖载荷 '+pos+'～'+end+'，共 '+(part.total-20)+' B。';
  }
  $('params').oninput=()=>{ $('omit').checked=false; compute(); };
  $('params').onsubmit=e=>e.preventDefault();
  $('omit').onchange=checkPiece;
  $('big-mtu').onclick=()=>setParams(1500,0);
  $('small-mtu').onclick=()=>setParams(620,1);
  $('pcap').onclick=()=>{
    if (received.length) download('campus-synthetic'+($('omit').checked?'-missing':'')+'.pcap',
      frames.pcap(received.map(p=>p.bytes)),'application/vnd.tcpdump.pcap');
  };

  // Leave unobserved timers blank. Keep entered values when previewing sample data.
  const fields=['sent','received','fragments','outageStart','recovery','routeStart','routeStable'];
  const labels=['发送数','收到数','分片数','首个失败时刻','中断后首个应答时刻','路由起点','确认稳定时刻'];
  let preview=false;
  function parse() {
    const route=obs.parseRoute($('cli').value);
    const titles={multiple:'多条路径',other:'其他下一跳',primary:'主路 · R4',backup:'备用 · R2',none:'未找到有效的目标 RIP 条目'};
    const details=route.routes.map(r=>'经 '+r.nextHop+'，'+(r.iface||'接口未知')+'，管理距离 '+r.distance+'，'+r.hops+' 跳');
    $('cli-result').textContent=!$('cli').value.trim()?'等待输入路由表。': [titles[route.kind],...details].join('　');
  }
  $('cli').oninput=parse;
  for (const [i,id] of ['fill-primary','fill-backup'].entries()) $(id).onclick=()=>{
    const [type,net,iface,hop,metric]=traces[i].route;
    $('cli').value='R1#show ip route\n'+type+'    '+net+' ['+metric+'] via '+hop+', 00:00:04, '+iface;
    parse();
  };
  $('data-rows').innerHTML=names.map((name,i)=>'<tr><th>'+name+'</th>'+fields.map((field,j)=>
    '<td><input aria-label="'+name+labels[j]+'" id="m-'+i+'-'+field+'" inputmode="'+(j<3?'numeric':'decimal')+
    '" maxlength="20" placeholder="—"></td>').join('')+'</tr>').join('');
  function collect() {
    if (preview) return summary;
    return names.map((stage,i)=>Object.fromEntries([['stage',stage],...fields.map(field=>[field,$('m-'+i+'-'+field).value])]));
  }
  function calculate() {
    const {rows,errors,totals}=obs.summarize(collect());
    const empty=rows.every(r=>fields.every(k=>r[k]===null));
    const status=$('form-status');
    status.className=errors.length?'warn':'hint';
    status.textContent=errors.length?errors.join('。'):preview?'正在查看周期实验样本。表内路由稳定时间没有独立测量，保持空白。':'下表根据输入实时计算，空白项不计为零。';
    $('save-record').disabled=!!errors.length||empty;
    $('save-record').lastChild.textContent=preview?'导出样本汇总':'导出我的记录';
    $('derived').innerHTML=[...rows,{stage:'合计',...totals}].map(r=>'<tr><th>'+r.stage+'</th>'+
      [r.lost,r.lossRate==null?null:(r.lossRate*100).toFixed(2)+'%',r.fragments,r.outageSeconds,r.convergenceSeconds]
        .map(n=>'<td>'+(n??'—')+'</td>').join('')+'</tr>').join('');
  }
  $('data-rows').oninput=calculate;
  $('fill-record').onclick=()=>{
    preview=!preview;
    $('fill-record').textContent=preview?'返回我的记录':'载入本轮探测样本';
    summary.forEach((row,i)=>fields.forEach(field=>{
      const node=$('m-'+i+'-'+field);
      if (preview) node.dataset.stored=node.value;
      node.value=preview?(row[field]??''):node.dataset.stored;
      node.readOnly=preview;
    }));
    calculate();
  };
  $('save-record').onclick=()=>download(preview?'campus-sample.csv':'campus-observations.csv',obs.csv(collect()),'text/csv;charset=utf-8');
  matchMedia('(max-width: 540px)').addEventListener('change',()=>{
    showSample();
    showStep(ms);
  });
  buildMatrix();
  routeChart(routeOp);
  showSample();
  chooseTrace(trace,ms);
  compute();
  calculate();
  parse();
  setPage();
})();
