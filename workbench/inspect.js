'use strict';
(() => {
  const C=globalThis.Campus;
  C.mountInspector=S=>{
    const {$,$$,esc,fmt,hex,names,edgeLabel}=S;
    const titles={
      SEND:'发送',TX:'传输',LINK:'链路',FORWARD:'转发',SPLIT:'分片',BUFFER:'缓存',REASSEMBLED:'重组',
      DELIVER:'交付',ROUTE:'路由',RIP_RX:'RIP 接收',RIP_TX:'RIP 发送',LEARN:'MAC 学习',SWITCH:'交换',
      DROP:'丢失',WIRE_DROP:'链路丢弃',INVALID:'无效报文',ARP:'ARP',ARP_TIMEOUT:'ARP 超时',
      ICMP_TX:'ICMP 发送',ICMP_RX:'ICMP 接收',GC:'清理',DUPLICATE:'重复'
    };
    const kv=rows=>'<div class="kv">'+rows.map(([key,v])=>'<div>'+esc(key)+'</div><div class="mono">'+esc(v??'—')+'</div>').join('')+'</div>';
    const section=(t,action='')=>'<div class="sectionhead">'+esc(t)+action+'</div>';
    const btn=(label,k,v,css='linkbtn')=>'<button class="'+css+'" data-'+k+'="'+esc(v)+'">'+esc(label)+'</button>';
    const calcBtn=(text,key)=>btn(text,'focus',key);
    const h3=(v,action='')=>'<div class="row"><h3>'+esc(v)+'</h3>'+action+'</div>';
    const hint=t=>'<p class="hint">'+esc(t)+'</p>';
    const table=(cols,rows)=>'<table><thead><tr>'+cols.map(t=>'<th>'+esc(t)+'</th>').join('')+'</tr></thead><tbody>'+rows.join('')+'</tbody></table>';
    const tr=(cells,attr='')=>'<tr '+attr+'>'+cells.map(v=>'<td>'+esc(v??'—')+'</td>').join('')+'</tr>';
    const choice=(key,v,on)=>'data-'+key+'="'+esc(v)+'"'+(on?' class="selected"':'');
    const empty=t=>'<div class="empty">'+esc(t)+'</div>';
    const bits=ip=>ip.split('.').map(v=>(+v).toString(2).padStart(8,'0')).join('.');
    function packet() {
      const rows=S.live.metrics.packets;
      return rows.find(p=>p.seq===S.seq)??rows.at(-1);
    }
    function events(p) {return p?p.events.map(i=>S.run.events[i]):[];}
    function splitOf(p) {
      const evs=events(p);
      const chosen=evs.find(e=>e.n===S.chosen);
      if (chosen?.kind==='SPLIT') return chosen;
      if (chosen?.kind==='TX' && chosen.proto==='DATA') {
        const h=chosen.header;
        return evs.findLast(e=>e.kind==='SPLIT' && e.n<chosen.n &&
          e.fragments.some(f=>f.off===h.off && f.len===h.len && f.mf===h.mf));
      }
      return evs.find(e=>e.kind==='SPLIT');
    }
    function chosenHeader(p) {
      const evs=events(p),ev=evs.find(e=>e.n===S.chosen)??evs.findLast(e=>e.header?.proto===17);
      if (!ev) return {};
      if (ev.kind==='SPLIT') return {e:ev,h:ev.fragments[S.part]??ev.fragments[0],part:true};
      return {e:ev,h:ev.header?.proto===17?ev.header:evs[0].header};
    }
    function actionLink(entity) {
      if (entity.type) return btn('编辑','modify',entity.id);
      return btn(S.live.up[entity.id]?'断开':'恢复','linktoggle',entity.id,'plain');
    }
    function devicePanel() {
      const {nodes,links}=S.run.plan,id=S.selected;
      const n=nodes[id],l=links[id],s=S.run.spec.settings;
      if (l) {
        let content=h3(edgeLabel(l),btn('编辑','modify',id));
        content+=section('链路状态',actionLink(l))+kv([['当前状态',S.live.up[id]?'接通':'已断开'],
          ['介质',l.medium==='p2p'?'PPP':'以太网'],['传播时延',l.delay+' ms'],['带宽',(l.medium==='p2p'?s.kbps:1000)+' kb/s'],
          ['网段',l.net+(l.medium==='p2p'?'/30':'/24')]]);
        for (const side of ['a','b']) {
          const port=nodes[l[side]].ports.find(p=>p.link===id);
          content+=section(l[side]+'  ·  '+port.name)+kv([['IPv4',port.ip],['出口 MTU',port.mtu+' B'],['MAC',port.mac]]);
        }
        const last=S.run.events.findLast(e=>e.kind==='TX' && e.t<=S.time && e.link===id && e.proto==='DATA');
        if (last) content+=section('最近一帧',btn('#'+last.seq,'event',last.n))+kv([['帧长',last.frameBytes+' B'],
          ['排队',last.queued+' ms'],['序列化',last.serialization+' ms'],['链路时延',last.delay+' ms']]);
        return content;
      }
      if (!n) return empty('点击画布中的设备或链路查看属性。')+hint('拖动设备可改变位置，双击可编辑。选择连线工具后依次点击两台设备。');
      let content=h3(id+'　'+names[n.type],actionLink(n));
      const ports=n.ports;
      if (n.type==='router') {
        const dest=nodes[s.target]?.ip;
        const match=dest?S.live.routes[id].filter(r=>{
          const [net,bits]=r.prefix.split('/');
          return C.network(dest,+bits)===net;
        }).sort((a,b)=>Number(b.active)-Number(a.active)||Number(b.prefix.split('/')[1])-Number(a.prefix.split('/')[1]))[0]:null;
        content+=section('到 '+(s.target||'目的端')+' 的路由',btn('路由表','table',id))+
          kv([['目的前缀',match?.prefix??dest],['下一跳',match?.active?(match.peer?match.via+' · '+match.peer:'直连交付'):'不可达'],
            ['度量',match?.metric??'—'],['出接口',match?.active?match.port:null]]);
      }
      if (n.type==='host') {
        content+=section('IPv4 配置',calcBtn('子网计算','subnet'))+
          kv([['地址',n.ip],['掩码',C.ip(C.mask(n.bits))],['默认网关',n.gateway],['物理地址',ports[0].mac]]);
      }
      content+=section('接口 · '+ports.filter(p=>p.link && S.live.up[p.link]).length+' / '+ports.length+' 接通')+
        (ports.length?table(['接口','对端','MTU'],ports.map(p=>tr([p.name,p.peer?(S.live.up[p.link]?'':'× ')+p.peer:'未连接',p.mtu],
          p.link?choice('pick',p.link,false):''))):hint('暂无接入链路'));
      if (n.type==='switch') {
        const fdb=S.live.fdb[id];
        content+=section('MAC 地址学习')+(fdb.length?table(['源 MAC','入端口'],fdb.map(f=>tr([f.mac,f.port]))):hint('还没有学习记录'));
      } else {
        if (n.type==='router' && ports.length) content+=section('接口地址')+
          kv(ports.map(p=>[p.name,p.ip+'/'+p.bits]));
        const arp=S.live.arp[id];
        if (arp.length) content+=section('ARP 缓存')+arp.map(a=>kv([['IPv4',a.ip],['MAC',a.mac]])).join('');
        else if (n.type==='host') content+=section('ARP 缓存')+hint('还没有解析记录');
      }
      return content;
    }
    function packetPanel() {
      const p=packet();
      if (!p) return empty('等待源主机发送数据报。');
      const {e,h,part}=chosenHeader(p),split=splitOf(p);
      const status=p.delivered!==null?'已交付':p.reason?'已丢失':'在途';
      let html=h3('原报 #'+p.seq,'<span class="'+(p.reason?'danger':'')+'">'+status+'</span>');
      html+=kv([['发送时刻',fmt(p.sent)+' s'],['原报总长',events(p)[0].header.len+' B'],
        ['单向时延',p.delivered===null?null:(p.delivered-p.sent)+' ms'],['新生成片数',p.parts]]);
      if (p.reason) html+=hint(p.reason+(p.icmp?' · ICMP '+p.icmp:''));
      html+=section('首片发送路径')+hint(p.path.join(' → '));
      if (split) html+=section(split.node+' · 出口 '+split.mtu+' B',calcBtn('查看重组','split'))+
        table(['总长','偏移','MF','校验和'],split.fragments.map((f,i)=>tr([f.len,f.off,+f.mf,hex(f.sum)],choice('part',i,i===S.part && (part || (h?.off===f.off && h?.len===f.len))))));
      if (h) {
        html+=section((e.from||e.node)+' · IPv4 首部',calcBtn('逐字校验','ip'))+
          kv([['总长',h.len+' B'],['TTL / 协议',h.ttl+' / '+h.proto],['DF / MF',+h.df+' / '+(+h.mf)],['片偏移',h.off],['首部校验和',hex(h.sum)]]);
        if (e.kind==='TX' && e.proto==='DATA') html+=section('链路帧',calcBtn('逐跳封装','frames'))+kv([['封装',e.medium==='lan'?'Ethernet II':'PPP'],
          ['帧长',e.frameBytes+' B'],['序列化',e.serialization+' ms'],['排队',e.queued+' ms'],['FCS',e.frameFcs??e.fcs]]);
      }
      return html;
    }
    function panel() {
      S.mark('[data-check]','check',S.check);
      const box=$('properties'),top=box.scrollTop;
      const content=S.check==='device'?devicePanel():packetPanel();
      if (box.innerHTML!==content) {box.innerHTML=content;box.scrollTop=top;}
    }
    function track(seq) {
      S.pause();S.clearFocus();S.seq=seq;
      const p=S.run.metrics.packets.find(p=>p.seq===seq);
      if (!p) return;
      const evs=events(p),split=evs.find(e=>e.kind==='SPLIT');
      const last=evs.at(-1);
      S.time=last.t;S.chosen=split?.n??evs.find(e=>e.kind==='SEND').n;
      S.check='packet';S.log='packets';S.calc=split?'split':'ip';
      S.switchView('calc');
    }
    function eventPick(i) {
      const e=S.run.events[i];if (!e) return;
      S.pause();S.clearFocus();S.time=e.t;S.chosen=e.n;
      if (e.kind==='TX' && ['ARP','ICMP'].includes(e.proto)) {flight(i);S.render();return;}
      if (e.seq!=null) {
        S.check='packet';S.seq=e.seq;
        if (e.kind==='SPLIT') {S.calc='split';S.switchView('calc');return;}
      } else if (e.kind==='RIP_TX') {
        const rx=S.run.events.find(r=>r.kind==='RIP_RX' && r.tx===e.n);
        if (rx) {eventPick(rx.n);return;}
        S.msg('该通告没有到达邻居，请检查接口状态');
      } else if (e.kind==='RIP_RX') {
        S.selected=e.node;S.check='device';S.calc='rip';S.switchView('calc');return;
      } else {
        S.selected=e.node;S.check='device';
      }
      S.render();
    }
    function flight(i) {
      const e=S.run.events[i];
      S.pause();S.clearFocus();
      if (e.proto==='RIP') {
        const tx=S.run.events.findLast(r=>r.n<e.n && r.kind==='RIP_TX' && r.node===e.from &&
          r.peer===e.to && r.id===e.header.id);
        if (tx) eventPick(tx.n);
        return;
      }
      if (e.proto==='ARP' || e.proto==='ICMP') {
        const fields=e.arp?[['操作',e.arp.op===1?'ARP 请求':'ARP 应答'],['源 IP',e.arp.spa],
          ['目标 IP',e.arp.tpa],['源 MAC',e.smac],['目标 MAC',e.dmac]]:[
          ['原报',e.seq],['消息',S.run.events.findLast(r=>r.n<e.n && r.kind==='ICMP_TX' && r.seq===e.seq)?.message]];
        S.dialog(e.from+' → '+e.to,kv(fields));return;
      }
      S.seq=e.seq;S.chosen=e.n;S.check='packet';
      const split=splitOf(packet());
      if (split) S.part=Math.max(0,split.fragments.findIndex(f=>f.off===e.header.off));
      S.calc=e.header.mf || e.header.off?'split':'ip';
      S.switchView('calc');
    }
    let lastLog=null;
    function logs() {
      const box=$('logbox'),oldTop=box.scrollTop,follow=oldTop+box.clientHeight>=box.scrollHeight-5;
      S.mark('[data-log]','log',S.log);
      $('filter').hidden=S.log!=='events';$('which').hidden=S.log!=='routes';
      let rows=[],cols=[],retain=false;
      if (S.log==='routes') {
        cols=['目标网段','来源','下一跳','出口','度量','状态'];
        const entries=S.live.routes[S.router]??[];
        rows=entries.map(r=>tr([r.prefix,r.source,r.via??'直连',r.port,r.metric,r.active?'有效':'失效'],choice('pick',S.router,false)));
        retain=true;
      } else if (S.log==='packets') {
        cols=['编号','发送 / s','状态','时延 / ms','片数','首片发送路径'];
        rows=S.live.metrics.packets.map(p=>tr(['#'+p.seq,fmt(p.sent),p.delivered!==null?'已交付':p.reason||'在途',
          p.delivered===null?'—':p.delivered-p.sent,p.parts,p.path.join(' → ')],choice('seq',p.seq,p.seq===S.seq)));
      } else {
        const mode=$('filter').value;
        const groups={
          key:['SEND','LINK','ROUTE','SPLIT','FORWARD','BUFFER','REASSEMBLED','DELIVER','DROP','WIRE_DROP','ICMP_RX'],
          lan:['LEARN','SWITCH','ARP','ARP_TIMEOUT'],bad:['WIRE_DROP','DROP','ICMP_RX','INVALID','LINK','ARP_TIMEOUT']
        };
        const rip=S.log==='rip';
        cols=rip?['时间 / s','接收方','邻居','条目数','计算与选择']:['时间 / s','设备','事件','原报','处理结果'];
        const accepted=e=>rip?e.kind==='RIP_RX':mode==='all'||(mode==='data'?e.seq!=null:groups[mode]?.includes(e.kind));
        for (let i=S.run.events.length-1;i>=0 && rows.length<260;i--) {
          const e=S.run.events[i];
          if (e.t>S.time || !accepted(e)) continue;
          const note=rip?e.decisions.map(d=>d.prefix+'　'+d.reported+' + 1 → '+d.candidate).join('，'):'';
          const label=e.kind==='TX'?e.message+' · '+e.proto:e.kind==='FORWARD'?e.message+' · MTU '+e.mtu:e.message;
          const detail=rip?[fmt(e.t),e.node,e.peer,e.entries.length,note]:[fmt(e.t),e.node,titles[e.kind]??e.kind,e.seq?'#'+e.seq:'—',label];
          rows.push(tr(detail,choice('event',e.n,e.n===S.chosen)+' title="'+esc(rip?note:label)+'"'));
        }
        rows.reverse();
      }
      const html=rows.length?table(cols,rows):empty(S.log==='routes'?'请先添加路由器':'当前时刻没有符合条件的事件');
      if (html!==lastLog || box.childElementCount===0) {
        lastLog=html;
        const x=box.scrollLeft;
        box.innerHTML=html;box.scrollLeft=x;
        if (!retain && (follow || S.playing)) box.scrollTop=box.scrollHeight;
        else box.scrollTop=oldTop;
        if (!S.playing && !retain) box.querySelector('tr.selected')?.scrollIntoView({block:'nearest'});
      }
    }
    let atWord=0,trial=false,wordTimer=null,mathKey='',memo='';
    function reset() {
      clearInterval(wordTimer);
      wordTimer=null;decision=-1;atWord=0;trial=false;mathKey='';memo='';
    }
    function subnet(p) {
      const {source,target}=S.run.spec.settings,from=S.run.plan.nodes[source],to=S.run.plan.nodes[target];
      if (!from || !to) return empty('请选择两台不同的通信主机。');
      const a=from.ip,b=to.ip,mask=C.ip(C.mask(from.bits)),x=C.network(a,from.bits),y=C.network(b,from.bits);
      const bin=ip=>{
        const text=bits(ip),cut=from.bits+Math.floor((from.bits-1)/8);
        return '<td class="bits"><b>'+text.slice(0,cut)+'</b>'+text.slice(cut)+'</td>';
      };
      const send=p?events(p)[0]:null;
      const gateway=send?.target??(x===y?b:from.gateway);
      const row=(label,v)=>'<tr><td>'+label+'</td><td class="mono">'+v+'</td>'+bin(v)+'</tr>';
      return h3('按源主机掩码判断下一跳',btn('编辑 '+source,'modify',source))+
        '<div class="scroll">'+table(['字段','点分十进制','按位与运算 · 蓝色为网络位'],[
          row('源地址',a),row('目的地址',b),row('掩码 /'+from.bits,mask),row('源地址 AND 掩码',x),row('目的地址 AND 掩码',y)])+'</div>'+
        '<div class="formula">'+x+(x===y?' = ':' ≠ ')+y+'</div>'+
        '<p class="note">'+(x===y?'源主机判断为同网段，直接解析目的地址':'源主机判断为跨网段，先解析默认网关')+
        ' <b>'+gateway+'</b> 的 MAC。最终 IP 目的地址保持为 '+b+'。'+
        (!C.sameNet(a,gateway,from.bits)?'下一跳在本机网段之外，无法直接解析。':'')+'</p>'+
        hint('在“对照实验”中选择从空 ARP 缓存开始，查看下方 ARP / MAC 事件。也可将 PC-A 前缀改为 16，观察错误的 ARP 目标。');
    }
    let showLayout=false;
    function ipLayout(h,ttl) {
      const field=(width,title,from,to=from)=>'<button data-word="'+(atWord>=from && atWord<=to?atWord:from)+
        '" class="'+(atWord>=from && atWord<=to?'current':'')+'" style="grid-column:span '+width+'">'+esc(title)+'</button>';
      return '<div class="ipbits"><div><span>0</span><span>8</span><span>16</span><span>24</span><span>31</span></div>'+
        field(4,'版本 4',0)+field(4,'IHL 5',0)+field(8,'服务 '+h.tos,0)+field(16,'总长 '+h.len+' B',1)+
        field(16,'标识 '+h.id,2)+field(3,'0'+(+h.df)+(+h.mf),3)+field(13,'片偏移 '+h.off,3)+
        field(8,'TTL '+ttl,4)+field(8,'协议 '+h.proto,4)+field(16,'原校验和 '+hex(h.sum),5)+
        field(32,'源地址 '+h.src,6,7)+field(32,'目的地址 '+h.dst,8,9)+'</div>';
    }
    function ip(p) {
      if (!p) return empty('还没有数据报。')+btn('定位首包','first','packet','plain');
      const {e,h,part}=chosenHeader(p);
      if (!h) return empty('该事件没有可解析的 IPv4 首部。');
      const key=[e.n,S.part,h.hex].join('/');
      if (mathKey!==key) {clearInterval(wordTimer);wordTimer=null;mathKey=key;atWord=0;trial=false;}
      const a=trial && h.ttl>1?h.ttl-1:h.ttl;
      const math=C.headerMath(h,a);
      const fields=['版本 / IHL / 服务','总长','标识','标志 / 偏移','TTL / 协议','校验字段置零','源地址高位','源地址低位','目的地址高位','目的地址低位'];
      const cells=math.steps.map((step,i)=>'<button class="'+(i===atWord?'current':'')+'" data-word="'+i+'"><code>'+hex(step.word)+'</code>'+fields[i]+'</button>').join('');
      const q=math.steps[atWord];
      const hops=events(p).filter(ev=>ev.header?.proto===17 && ['TX','SEND','SPLIT','REASSEMBLED','FORWARD','DELIVER'].includes(ev.kind));
      const select='<select id="hop" aria-label="选择首部">'+hops.map(ev=>'<option value="'+ev.n+'" '+(ev.n===e.n?'selected':'')+'>'+fmt(ev.t)+' · '+esc(ev.node)+' '+titles[ev.kind]+
        (ev.kind==='SPLIT'?'出口片 '+(S.part+1):' · '+ev.header.len+' B / '+ev.header.off)+'</option>').join('')+'</select>';
      return h3('#'+p.seq+'　IPv4 首部'+(part?' · 第 '+(S.part+1)+' 片':''),select)+
        '<div class="minor">'+h.src+' → '+h.dst+'　·　'+h.len+' B　·　ID '+h.id+'　·　TTL '+h.ttl+'　·　DF '+(+h.df)+'　MF '+(+h.mf)+'　偏移 '+h.off+'</div>'+
        '<div class="hexline"><code>'+h.hex+'</code>'+btn(showLayout?'16 位字':'首部布局','math','layout','plain')+'</div>'+
        (showLayout?ipLayout(h,a):'<div class="words">'+cells+'</div>')+
        '<div class="walk">'+btn(wordTimer?'暂停演算':'逐字演算','math','play','plain')+
        btn('上一步','math','prev')+'<input aria-label="第几个 16 位字" id="word" type="range" min="0" max="9" value="'+atWord+'">'+
        btn('下一步','math','next')+'<b>'+(atWord+1)+' / 10</b></div>'+
        '<p class="formula">'+hex(q.raw-q.word)+' + '+hex(q.word)+' = 0x'+q.raw.toString(16).toUpperCase().padStart(4,'0')+
        '　→　'+hex(q.sum)+'</p>'+
        '<p class="minor">第 '+(atWord+1)+' 个字。进位 '+(q.raw>>>16)+' 加回低 16 位。以 0 替换第 6 个字，最后将折叠和逐位取反。</p>'+
        '<div class="note"><div class="row"><b>TTL '+a+'　·　原值 '+hex(math.old)+'　·　重算 '+hex(math.sum)+'</b>'+
        (h.ttl>1?btn(trial?'恢复首部':'试减 TTL','math','trial','plain'):'TTL 已到转发下限')+'</div>'+
        (math.valid?'首部校验通过。':'<span class="danger">原校验值已失效。</span> 这里只修改计算副本。')+
        ' 最终折叠和 '+hex(math.steps.at(-1).sum)+'，写入重算值后校验余值 '+hex(math.residue)+'。</div>';
    }
    function rip() {
      const all=S.run.events.filter(e=>e.kind==='RIP_RX' && e.t<=S.time);
      if (!all.length) return empty('当前时刻还没有收到 RIPv2 通告。')+
        (S.run.events.some(e=>e.kind==='RIP_RX')?btn('定位首次通告','first','rip','plain'):hint('检查路由器接线和 RIPv2 开关。'));
      const rx=all.find(e=>e.n===S.chosen)??all.findLast(e=>e.node===S.run.context.gateway && e.decisions.some(d=>d.changed))??
        all.findLast(e=>e.node===S.run.context.gateway)??all.at(-1);
      const select='<select id="rip-event" aria-label="RIP 通告">'+all.map(e=>'<option value="'+e.n+'" '+(rx===e?'selected':'')+'>'+fmt(e.t)+' s · '+esc(e.peer+' → '+e.node)+(e.decisions.some(d=>d.changed)?' · 更新':'')+'</option>').join('')+'</select>';
      const changed=rx.decisions.findIndex(d=>d.changed);
      const relevant=rx.decisions.findIndex(d=>{
        const [net,bits]=d.prefix.split('/');
        return S.run.context.destination && C.network(S.run.context.destination,+bits)===net;
      });
      const selected=decision>=0 && decision<rx.decisions.length?decision:changed>=0?changed:Math.max(0,relevant);
      const items=rx.decisions.map((d,i)=>tr([d.prefix,d.prev?.metric,d.reported,d.candidate,d.next?.metric??'—',d.next?.peer??d.next?.source??'—'],
        choice('decision',i,i===selected)));
      const d=rx.decisions[selected];
      const bytes=rx.hex.split(' '),start=4+selected*20;
      const groups=[['地址族',0,2],['路由标记',2,4],['网络地址',4,8],['掩码',8,12],['下一跳',12,16],['度量',16,20]];
      return h3('RIPv2 响应 · 按条目决策',select)+
        '<div class="minor">'+rx.src+' → '+rx.dst+'　·　UDP 520 → 520　·　命令 2　版本 2　·　4 + '+rx.entries.length+' × 20 = '+bytes.length+' B</div>'+
        '<div class="scroll">'+table(['前缀','原值','通告','候选','采用','经由'],items)+'</div>'+
        '<p class="formula">min(16, '+d.reported+' + 1) = '+d.candidate+'</p>'+
        '<p class="note">'+esc(d.reason)+'　直连网段的度量为 1。若路径有效，路由器之间跨过的链路数为本地度量减 1。</p>'+
        '<h4>响应首部与选中条目</h4><pre>'+bytes.slice(0,4).join(' ')+'　命令、版本、保留字段\n'+
        groups.map(([label,a,b])=>label+'　'+bytes.slice(start+a,start+b).join(' ')).join('　 ·　')+'</pre>'+
        hint('目的地址匹配多个有效前缀时，优先选择掩码最长的路由。同一前缀优先较小度量，相同度量保留原路径。');
    }
    function frames(p) {
      if (!p) return empty('还没有数据报。')+btn('定位首包','first','packet','plain');
      const sent=events(p).filter(e=>e.kind==='TX' && e.proto==='DATA');
      if (!sent.length) return empty(p.reason||'数据报正在等待出口。可检查下方 ARP / MAC 事件，或单步推进。');
      const chosen=S.run.events[S.chosen];
      const item=sent.find(e=>e.n===S.chosen)??(chosen?.kind==='SPLIT' && chosen.seq===p.seq?
        sent.find(e=>e.from===chosen.node && e.n>chosen.n && e.header.off===chosen.fragments[S.part]?.off):null)??sent.at(-1);
      const h=item.header,lan=item.medium==='lan',sender=S.run.plan.nodes[item.from];
      const list=sent.map(e=>tr([fmt(e.t),e.from+' → '+e.to,e.medium==='lan'?'以太网':'PPP',e.header.ttl,
        e.header.off,e.header.len,e.frameBytes,e.queued],choice('frame',e.n,e.n===item.n)));
      const explanation=lan?(sender.type==='switch'?'交换机按 MAC 表转发，保留原帧地址和 IP 首部。':
        sender.type==='host'?'主机以 ARP 解析下一跳，生成以太网帧。':'路由器按下一跳重新封装以太网帧。'):
        '路由器间使用 PPP，协议字段 0x'+item.frameProtocol+' 表示 IPv4，无需 ARP 或以太网 MAC 地址。';
      const details=lan?'源 MAC '+item.smac+'　→　目的 MAC '+item.dmac+'　·　FCS 0x'+item.fcs:
        '帧首 '+item.frameHead+' …　转义 '+item.frameEscapes+' B　·　FCS 0x'+item.frameFcs;
      return h3('原报 #'+p.seq+'　'+item.from+' / '+item.out+' → '+item.to+' / '+item.into,
        '<div class="row">'+btn('查看首部','frameip',item.n)+btn('定位到拓扑','locate',item.n,'plain')+'</div>')+
        '<div class="minor">IP '+h.src+' → '+h.dst+'　·　TTL '+h.ttl+'　·　偏移 '+h.off+'　·　首部校验和 '+hex(h.sum)+'</div>'+
        '<div class="hexline"><code>'+details+'</code></div>'+
        '<div class="formula">'+item.frameBytes+' B × 8 / '+item.kbps+' kb/s　向上取整为 '+item.serialization+
        ' ms　+　传播 '+item.propagation+' ms　=　'+item.delay+' ms</div>'+
        '<p class="minor">'+explanation+' 实际发送前排队 '+item.queued+' ms，排队时长单列。</p>'+
        '<div class="scroll">'+table(['发送 / s','发送方向','封装','TTL','片偏移','IP / B','帧 / B','队列 / ms'],list)+'</div>'+
        hint('点击任一行检查当时的封装。表中仅列当前时刻前已经发出的数据帧，是否送达请核对目的端记录。');
    }
    function fragment(p) {
      const split=splitOf(p);
      if (!split) {
        const attempt=events(p).find(e=>e.kind==='DROP' && e.code===4);
        const found=S.run.events.find(e=>e.kind==='SPLIT');
        return h3(p?'#'+p.seq+'　分片检查':'分片检查')+
          '<p class="note">'+(attempt?'出口 MTU 为 '+attempt.mtu+' B，DF 已置位。路由器丢弃数据报并尝试返回 ICMP 3/4。':
            '当前数据报尚未分片。只有总长超过实际出口 MTU 且 DF 为 0 时，路由器才执行分片。')+'</p>'+
          (found?btn('定位本轮首次分片','first','split','plain'):hint('本轮没有分片。检查通信方向、链路故障、出口 MTU、DF 和 TTL。'));
      }
      const fs=split.fragments,block=8*Math.floor((split.mtu-20)/8);
      const arrived=events(p).filter(e=>e.kind==='BUFFER'),last=arrived.at(-1);
      const received=f=>{
        const start=f.off*8,end=start+f.len-20;
        let cursor=start;
        for (const [a,b] of last?.ranges??[]) if (a<=cursor && b>cursor) cursor=b;
        return cursor>=end;
      };
      const cuts=events(p).filter(e=>e.kind==='SPLIT');
      const selector=cuts.length<2?'':'<select id="cut" aria-label="选择分片动作">'+cuts.map(e=>
        '<option value="'+e.n+'" '+(e.n===split.n?'selected':'')+'>'+fmt(e.t)+' · '+esc(e.node)+' · 输入偏移 '+e.header.off+'</option>').join('')+'</select>';
      const selected=Math.min(S.part,fs.length-1);
      const bar='<div class="stack">'+fs.map((f,i)=>'<button style="flex-grow:'+(f.len-20)+'" class="'+(i===selected?'current':'')+
        '" data-part="'+i+'" title="第 '+(i+1)+' 片，载荷 '+(f.len-20)+' B">'+(f.len-20)+' B</button>').join('')+'</div>';
      const rows=fs.map((f,i)=>tr([i+1,f.len,f.off*8+' ～ '+(f.off*8+f.len-21),f.off,+f.mf,f.ttl,hex(f.sum),received(f)?'已缓存':'—'],
        choice('part',i,selected===i)));
      const done=events(p).find(e=>e.kind==='REASSEMBLED');
      const next=events(S.run.metrics.packets.find(x=>x.seq===p.seq)).find(e=>e.t>S.time && ['BUFFER','DROP','DELIVER'].includes(e.kind));
      const selectedFrag=fs[selected];
      return h3('#'+p.seq+'　'+split.node+' · '+split.out+' 出口分片',selector+calcBtn('校验选中片','ip'))+
        '<div class="minor">输入 '+split.header.len+' B　·　首部 20 B　·　MTU '+split.mtu+' B　·　原始 ID '+split.header.id+'　·　DF 0</div>'+
        '<div class="formula">8 × floor(('+split.mtu+' − 20) / 8) = '+block+' B</div>'+bar+
        '<div class="scroll">'+table(['片','总长','载荷字节区间','偏移','MF','TTL','校验和','目的端'],rows)+'</div>'+
        '<div class="minor">第 '+(selected+1)+' 片　'+selectedFrag.off*8+' ÷ 8 = '+selectedFrag.off+'。除末片外载荷须按 8 字节对齐，原始 IP 首部不计入偏移。</div>'+
        '<div class="note"><div class="row"><b>'+S.run.spec.settings.target+' · '+(done?'已完成重组':p.reason?'交付失败':'已收到 '+arrived.length+' 片')+'</b>'+
        (next?btn('下一次接收','receive',next.t,'plain'):btn('重看逐片到达','receive',split.t,'plain'))+'</div>'+
        (done?'相同源地址、目的地址、协议和标识。覆盖连续，恢复为 '+done.header.len+' B。':
          p.reason?esc(p.reason):last?'已覆盖 '+last.ranges.map(([a,b])=>'['+a+', '+b+')').join('、'):'等待分片按偏移写入缓存。')+'</div>';
    }
    let decision=-1;
    function calc(force=true) {
      const box=$('calc'),p=packet(),top=box.scrollTop;
      const key=[S.calc,S.seq,S.chosen,packet()?.events.at(-1),S.live.metrics.sent,S.part,decision,atWord,trial,showLayout,S.calc==='rip'?S.run.events.findLast(e=>e.t<=S.time && e.kind==='RIP_RX')?.n:null].join('/');
      if (!force && key===memo) return;
      memo=key;
      const buttons=[['subnet','子网判断'],['rip','RIP 选路'],['ip','IPv4 首部'],['split','分片与重组'],['frames','逐跳封装']];
      const chooser=['ip','split','frames'].includes(S.calc) && p?'<select id="select-packet" aria-label="选择原报">'+S.live.metrics.packets.map(row=>
        '<option value="'+row.seq+'" '+(row.seq===p.seq?'selected':'')+'>#'+row.seq+' · '+(row.parts?row.parts+' 片':row.reason?'丢失':fmt(row.sent)+' s')+'</option>').join('')+'</select>':'';
      box.innerHTML='<div class="calcbar">'+buttons.map(([id,label])=>'<button aria-pressed="'+(S.calc===id)+'" data-focus="'+id+'">'+label+'</button>').join('')+
        '<div class="flex"></div>'+chooser+'</div>'+({subnet,rip,ip,split:fragment,frames}[S.calc])(p);
      box.scrollTop=top;
    }
    function show(k) {
      if (k==='ip' && S.calc==='split') {
        const sp=splitOf(packet());
        if (sp && S.run.events[S.chosen]?.kind!=='TX') S.chosen=sp.n;
      }
      decision=-1;S.calc=k;
      if (['ip','split','frames'].includes(k)) S.check='packet';
      S.switchView('calc');$('calc').scrollTop=0;
    }
    function walk(action) {
      S.pause();
      if (wordTimer) {
        clearInterval(wordTimer);wordTimer=null;
        if (action==='play') {calc();return;}
      }
      if (action==='play') {
        if (atWord===9) atWord=0;
        wordTimer=setInterval(()=>{
          atWord++;
          if (atWord>=9) {clearInterval(wordTimer);wordTimer=null;}
          calc();
        },540);
      } else if (action==='layout') showLayout=!showLayout;
      else if (action==='trial') {trial=!trial;atWord=4;}
      else if (action==='next') atWord=Math.min(9,atWord+1);
      else if (action==='prev') atWord=Math.max(0,atWord-1);
      else atWord=+action;
      calc();
    }
    function click(e) {
      const b=e.target.closest('button,tr');if (!b) return;
      const d=b.dataset;
      if (d.focus) show(d.focus);
      else if (d.pick) S.pick(d.pick,true);
      else if (d.modify) S.edit(d.modify);
      else if (d.linktoggle) S.toggle();
      else if (d.table) {
        S.router=d.table;$('which').value=d.table;S.log='routes';logs();
      } else if ('frame' in d || 'frameip' in d || 'locate' in d) {
        const tx=S.run.events[Number(d.frame??d.frameip??d.locate)];
        S.pause();S.seq=tx.seq;S.chosen=tx.n;S.check='packet';
        const sp=splitOf(packet());
        S.part=Math.max(0,sp?.fragments.findIndex(f=>f.off===tx.header.off)??0);
        if ('locate' in d) {
          S.selected=tx.link;S.time=tx.t;S.switchView('topo');
        } else if ('frameip' in d) show('ip');
        else S.render();
      } else if ('part' in d) {
        S.pause();const p=packet(),sp=splitOf(p);
        if (!sp) return;
        S.seq=p.seq;S.part=+d.part;S.chosen=sp.n;
        if (S.view!=='calc') show('split');else S.render();
      } else if ('receive' in d) {
        const p=packet(),sp=splitOf(p);
        S.seq=p.seq;S.chosen=sp.n;S.seek(+d.receive,false);
      } else if ('seq' in d) track(+d.seq);
      else if ('event' in d) {decision=-1;eventPick(+d.event);}
      else if ('decision' in d) {decision=+d.decision;calc();}
      else if ('word' in d) walk(d.word);
      else if (d.math) walk(d.math);
      else if (d.first==='split') {S.jump('split');show('split');}
      else if (d.first==='packet') S.seek(S.run.metrics.packets[0]?.sent??0);
      else if (d.first==='rip') eventPick(S.run.events.find(item=>item.kind==='RIP_RX').n);
    }
    for (const id of ['calc','properties','logbox']) $(id).addEventListener('click',click);
    $('calc').addEventListener('change',e=>{
      const id=e.target.id,i=+e.target.value;
      if (id==='rip-event') {decision=-1;eventPick(i);}
      if (id==='hop' || id==='cut') {
        S.pause();S.chosen=i;
        const ev=S.run.events[i],sp=splitOf(packet());
        S.part=ev.kind==='TX'?Math.max(0,sp?.fragments.findIndex(f=>f.off===ev.header.off)??0):0;
        S.render();
      }
      if (id==='word') walk(i);
      if (id==='select-packet') {S.pause();S.clearFocus();S.seq=i;S.render();}
    });
    for (const b of $$('[data-check]')) b.onclick=()=>{S.check=b.dataset.check;$('properties').scrollTop=0;panel();};
    for (const b of $$('[data-log]')) b.onclick=()=>{S.log=b.dataset.log;logs();$('logbox').scrollTop=$('logbox').scrollHeight;};
    $('filter').onchange=()=>{logs();$('logbox').scrollTop=$('logbox').scrollHeight;};
    $('which').onchange=()=>{S.router=$('which').value;S.pick(S.router);};
    return {calc,panel,logs,reset,track,eventPick,flight};
  };
})();
