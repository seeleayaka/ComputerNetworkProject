'use strict';
(() => {
  const C=globalThis.Campus,L=C.lessons;
  const names=['IPv4 数据报封装','首部校验和','子网掩码','ARP 地址解析','RIP 路由学习','RIP 故障恢复','逐跳转发','分片与重组','出口拥塞','综合仿真'];
  const num=i=>String(i+1).padStart(2,'0');
  const hex=n=>'0x'+C.hex(n);
  const table=(heads,rows,highlight=-1)=>`<div class="cl-scroll"><table><thead><tr>${heads.map(h=>'<th>'+h+'</th>').join('')}</tr></thead><tbody>${rows.map((row,i)=>`<tr class="${i===highlight?'hi':''}">${row.map(v=>'<td>'+v+'</td>').join('')}</tr>`).join('')}</tbody></table></div>`;
  const formula=(txt,sub='')=>`<div class="cl-form"><b>${txt}</b><span>${sub}</span></div>`;
  const svg=(content,h=210)=>`<svg class="cl-diagram" viewBox="0 0 940 ${h}" role="img" aria-label="网络事件动画">${content}</svg>`;
  const text=(x,y,label,color='#183955',size=17)=>`<text x="${x}" y="${y}" text-anchor="middle" font-weight="600" font-size="${size}" fill="${color}">${label}</text>`;
  const icon=(x,y,id,active=false)=>`<g transform="translate(${x} ${y})">${active?'<circle r="36" fill="#c8f1e8"/>':''}<use href="#${id.startsWith('PC')?'pcIcon':id[0]==='R'?'rtIcon':'swIcon'}" transform="scale(1.12)"/>${text(0,51,id)}</g>`;
  const line=(a,b,color='#abc2d2',broken=false)=>`<path d="M${a.join(' ')} L${b.join(' ')}" stroke="${color}" stroke-width="4" stroke-dasharray="${broken?'8 6':'none'}"/>`;
  function packet(a,b,q,label,c,lane=0){
    const dx=b[0]-a[0],dy=b[1]-a[1],d=Math.hypot(dx,dy);
    const p=(Math.min(62,d*.43)+q*(d-2*Math.min(62,d*.43)))/d;
    return `<g transform="translate(${a[0]+dx*p} ${a[1]+dy*p+lane})"><rect x="-35" y="-14" width="70" height="28" rx="7" fill="${c}" stroke="#fff" stroke-width="2"/>${text(0,5,label,'white',15)}</g>`;
  }
  const stage=(name,desc,a=0,b=a,ms=2600)=>({name,desc,a,b,ms});
  const choose=(label,key,list)=>({label,key,list});
  const ttlControl=choose('初始 TTL','ttl',[[64,64],[8,8],[2,2],[1,1]]);
  const sizeControl=choose('总长','size',[[1500,'1500 B'],[620,'620 B'],[500,'500 B']]);
  function rip(o){
    const data=L.learn(o.reverse),{changes,prefix,at,reports}=data;
    const ids=['R1','R2','R3','R4'], x=n=>134+224*ids.indexOf(n);
    const stages=[stage('只有直连路由','观察目的网段。空白项表示尚未学到路径，只有连接该网段的路由器知道距离。',-1,-1,2100)];
    for(const r of changes){
      const d=r.decision;
      stages.push(stage(r.from+' 通告给 '+r.to,`${r.from} 把自己到目的网段的度量 ${d.reported} 发给相邻路由器。紫色为通告，橙色 16 是向学习来源的毒性逆转。`,r.start,r.end-1,2350));
      stages.push(stage(r.to+' 写入路由表',`${r.to} 第一次收到这条可达路由，把 ${r.from} 记为下一跳。路由变化立即触发新通告，无需等待下一个周期。`,r.end,r.end,2600));
    }
    const last=changes.at(-1).end;
    stages.push(stage('毒性逆转','沿来路回告度量 16，避免邻居把自己提供的路径再学回来。本地仍保留真实的可达路由。',last,last+52));
    stages.push(stage('周期复核','启动两秒后再次交换距离向量。注意紫色和橙色报文的方向。',2000,2052,2800));
    stages.push(stage('路由已经稳定','没有更短的候选路径。当前下一跳的相同度量通告只刷新计时器，不会重复新增路由。',2053,2053,3000));
    const hops=data.probe.filter(e=>e.kind==='TX'&&e.from.startsWith('R')&&e.to.startsWith('R'));
    const delivered=data.probe.find(e=>e.kind==='DELIVER');
    for(const hop of hops){
      const a=at(hop.t).table[hop.from];
      stages.push(stage('验证 '+hop.from+' → '+hop.to,hop.from+' 查找目的网段，按刚学到的路由从 '+a.port+' 发往 '+a.peer+'。蓝色标记是数据，传播方向与路由学习相反。',hop.t,hop.t+hop.delay-1,1800));
    }
    stages.push(stage('目的主机交付',delivered.node+' 收到原报。4 台路由器各减一次 TTL，两端交换机不改变它。',delivered.t));
    return {question:'路由器一开始只知道直连网段，最远端怎么学到路径？',controls:[choose('目的网段','reverse',[[false,'右侧 LAN · 20'],[true,'左侧 LAN · 10']])],stages,
      draw(i,t,q,detail){
        const live=at(t),lastRx=changes.findLast(e=>e.end<=t);
        let s=line([43,99],[897,99]);
        for(const [j,id] of ids.entries()){
          const r=live.table[id],xx=x(id);
          s+=icon(xx,99,id,!!r)+text(xx,39,r?'度量 '+r.metric:'未学习',r?'#007866':'#758ba1',19);
          if(j===0||j===3)s+=text(j?895:45,129,j?'LAN B':'LAN A','#57728b',14);
        }
        for(const f of live.flying){
          const d=f.decision;
          if(!detail&&d.reverse&&live.flying.some(f=>!f.decision.reverse))continue;
          const dir=x(f.to)>x(f.from)?1:-1;
          s+=packet([x(f.from),99],[x(f.to),99],(t-f.start)/(f.end-f.start),(dir<0?'◀ ':'')+d.reported+(dir>0?' ▶':''),d.reverse?'#bd590e':'#7242b6',dir*21);
        }
        const probe=hops.find(h=>h.t<=t&&t<h.t+h.delay);
        if(probe)s+=packet([x(probe.from),99],[x(probe.to),99],(t-probe.t)/probe.delay,'IP #1','#1371bb');
        const r=i%2===0&&i>0&&i<=6?lastRx:null;
        const note=probe?formula('500 B　·　TTL '+probe.header.ttl+'　·　'+hex(probe.header.sum),'数据报查表转发'):t>=delivered.t?formula(delivered.node+'　·　收到 '+delivered.payload+' B 应用数据','最终 TTL '+delivered.header.ttl):r?formula(r.to+'　'+r.decision.reported+' + 1 = '+r.decision.candidate,'下一跳 '+r.from+'　·　'+r.packet.src):
          formula('目标 '+prefix,t<0?'启动前 · 只看直连项':t>=2000?'周期通告 · 直连网段计为 1':'紫色通告可达距离　/　橙色回告不可达');
        const rows=ids.map(id=>{
          const a=live.table[id];
          return [id,a?a.peer||'直连':'—',a?.metric??'—',a?.port??'—',a?a.via||'本地接口':'尚未学习'];
        });
        const report=r||live.flying.find(f=>!f.decision.reverse)||live.flying[0]||reports.findLast(f=>!f.decision.reverse&&f.end<=t);
        const label=r?'刚收到':live.flying.includes(report)?'发送中':'最近收到';
        const entry=report?.packet;
        const bytes=entry&&detail?`<div class="cl-raw">${label}　${report.from} → ${report.to}　${report.reason}通告　·　RIPv2 Response　·　UDP 520　·　4 B 首部 + ${entry.entries.length} × 20 B 路由项<br><code>${entry.hex.slice(0,11)}　${entry.hex.slice(12)}</code></div>`:'';
        const evidence=t>2053?'<div class="cl-raw">实际发送路径　'+data.probe.filter(e=>e.kind==='TX'&&e.t<=t).map(e=>e.from).concat(t>=delivered.t?[delivered.node]:[]).join(' → ')+'</div>':bytes;
        return svg(s,175)+note+table(['路由器','下一跳','度量','出接口','下一跳地址'],rows,ids.indexOf(probe?.from||r?.to))+evidence;
      }};
  }
  function header(o,check){
    const h=L.run({size:o.size,ttl:o.ttl,count:1,auto:false}).events.find(e=>e.kind==='SEND').header;
    const math=C.headerMath(h),w=math.steps;
    const fields=[[4,'版本',4,0],[4,'IHL',5,0],[8,'DS / ECN',h.tos,0],[16,'总长度',h.len+' B',0],
      [16,'标识',h.id,1],[3,'标志','000',1],[13,'片偏移',0,1],[8,'TTL',h.ttl,2],[8,'协议','17',2],[16,'校验和',hex(h.sum),5],[32,'源 IP',h.src,3],[32,'目的 IP',h.dst,4]];
    const stages=check?[stage('清零校验字段','把第 10、11 字节置零。每次取两个字节，按网络字节序组合成一个 16 位字。'),
      ...w.map((x,j)=>stage('累加第 '+(j+1)+' 个字',x.raw>65535?'出现第 17 位进位。把它加回低 16 位，得到折叠和。':'本次相加没有溢出，保留低 16 位作为下一次累加的输入。',0,0,x.raw>65535?3100:1550)),
      stage('取反并写回','将最终的 16 位折叠和逐位取反，填回首部。'),stage('接收方验算','保留校验字段再计算一次，折叠和应为 0xFFFF。首部校验不覆盖 UDP 载荷。')]:
      [stage('写入版本和长度','版本 4，IHL 为 5，表示 5 × 4 = 20 字节。总长度包括首部和载荷。'),
       stage('填写分片信息','标识用于区分原报。当前允许分片，原报尚未分片，所以标志和片偏移均为零。'),
       stage('设置 TTL 与协议','TTL 限制转发次数，协议号 17 表示 UDP。'),
       stage('填入源地址','从发送端 PC-A 的网卡取得 IPv4 地址。'),
       stage('填入目的地址','目的地址是 PC-B 的 IP。即使第一帧发往网关，该字段仍指向 PC-B。'),
       stage('写回校验和','首部填好后计算反码校验和，再将其写回。可切换到实验 02 复算。'),
       stage('封装完成','UDP 首部占 8 B。加上 IPv4 首部和应用数据，就得到本次 IP 总长度。')];
    return {question:check?'16 位累加产生的第 17 位进位，应该放在哪里？':'一份 UDP 数据怎样装入 IPv4 数据报？',controls:[sizeControl,ttlControl],stages,
      draw(i,t,q,detail){
        let bit=0;
        const cells=fields.map(([n,label,value,k])=>{
          const start=bit;bit+=n;
          const hot=check?(i===0||i>10?k===5:start<i*16&&bit>(i-1)*16):i===k;
          const v=check&&k===5&&i<11?'0x0000':!check&&i<k?'—':value;
          return `<div class="${hot?'cl-hot':''}" style="grid-column:span ${n}">${label}<b>${v}</b></div>`;
        }).join('');
        const grid='<div class="cl-scroll"><div class="cl-bits">'+Array.from({length:32},(_,j)=>'<small>'+j+'</small>').join('')+cells+'</div></div>';
        if(!check)return grid+formula('20 B　+　8 B　+　'+(h.len-28)+' B　=　'+h.len+' B','IPv4 首部　＋　UDP 首部　＋　应用数据')+(detail&&i>=5?'<div class="cl-raw">网络字节序　<code>'+h.hex+'</code></div>':'');
        const v=w[i-1];
        let line=i===0?formula('0x0000','累加器初始值'):i===11?formula('~'+hex(w.at(-1).sum)+' = '+hex(math.sum),'按位取反'):i===12?formula('折叠和 '+hex((~math.residue)&65535),math.valid?'校验通过':'校验失败'):
          formula(hex(w[i-2]?.sum||0)+' + '+hex(v.word)+' = 0x'+C.hex(v.raw,5),'低 16 位 '+hex(v.raw&65535)+'　＋　进位 '+(v.raw>>>16)+'　＝　'+hex(v.sum));
        const words=w.map((x,j)=>`<span class="${i-1===j?'cl-hot':''}">${C.hex(j===5&&i>=11?math.sum:x.word)}</span>`).join('');
        return grid+line+(detail?'<div class="cl-words">'+words+'</div>':'');
      }};
  }
  function mask(o){
    const src='192.168.10.10',dst='192.168.20.10',m=C.ip(C.mask(o.bits));
    const a=C.network(src,o.bits),b=C.network(dst,o.bits);
    const bin=ip=>ip.split('.').map(x=>(+x).toString(2).padStart(8,'0')).join('');
    const list=[['源地址',src],['掩码',m],['源网络',a],['目的地址',dst],['目的网络',b]];
    return {question:'发给对方，还是先交给网关？',controls:[choose('试算前缀','bits',[16,20,24,28].map(n=>[n,'/'+n]))],
      stages:[stage('展开两个地址','每个 IPv4 地址共 32 位。青色标出由前缀长度决定的网络位。'),stage('展开子网掩码','掩码前 '+o.bits+' 位是 1，剩余位是 0。'),
      stage('源地址按位与','掩码为 1 时保留原位，为 0 时结果为 0。',0,0,3600),stage('目的地址按位与','使用主机 A 配置的相同掩码，计算目的网络号。',0,0,3600),
      stage('比较网络号',a===b?'源主机会直接 ARP 查询 PC-B。若两者仍隔着路由器，广播无法到达，错误的掩码会导致超时。':'网络号不同，PC-A 应解析网关 192.168.10.1 的 MAC 地址。')],
      draw(i,t,q,detail){
        const rows=list.map(([label,ip],j)=>{
          const step=[0,1,2,0,3][j],active=step===i&&i>=2;
          const n=step>i?0:active?Math.min(32,Math.floor(q*43)+1):32;
          return `<div class="cl-binary"><b>${label}</b>${[0,8,16,24].map(k=>'<div>'+bin(ip).slice(k,k+8).split('').map((v,l)=>`<i class="${l+k<o.bits?'network':''} ${active&&l+k===n-1?'cl-hot':''}">${l+k<n?v:'·'}</i>`).join('')+'</div>').join('')}<code>${n===32?ip:'…'}</code></div>`;
        });
        return '<div class="cl-scroll">'+rows.join('')+'</div>'+formula(i===4?a+(a===b?' = ':' ≠ ')+b:'地址 AND 掩码 → 网络号',i===4?a===b?'尝试直达':'经默认网关转发':detail?'逐位计算　·　1 AND 1 = 1，其余组合均为 0':'试算不会修改工作台工程');
      }};
  }



  function arp(){
    const r=L.run({cold:true,count:1,auto:false},true);
    const coords={'PC-A':[96,109],S1:[404,109],R1:[808,62],'PC-C':[808,205]};
    const names=['广播请求','交换机泛洪','网关单播应答','查 MAC 表转发','缓存命中并发包'];
    const notes=['PC-A 只知道网关的 IP，先广播查询网关的 MAC。','S1 学习源 MAC，然后从另外两个端口各转发一份。','只有 R1 拥有被查询的地址。PC-C 收到广播，但不应答。','S1 学到网关的 MAC，按先前记录的端口单播给 PC-A。','PC-A 保存网关地址映射，释放等待的 IP 报文。目的 IP 仍为 PC-B。'];
    const tx=r.events.filter(e=>e.kind==='TX'&&e.t>=250&&e.t<517);
    const times=[...new Set(tx.map(e=>e.t))];
    return {question:'跨网段发送时，为什么要先广播寻找网关？',
      stages:times.map((a,i)=>stage(names[i],notes[i],a,(times[i+1]||517)-1)),
      draw(i,t,q,detail){
        const frames=tx.filter(e=>e.t<=t&&t<e.t+e.delay);
        const f=frames[0];
        let s=['PC-A','R1','PC-C'].map(id=>line(coords[id],coords.S1)).join('');
        for(const [id,p] of Object.entries(coords))s+=icon(...p,id,frames.some(e=>e.from===id));
        for(const e of frames)s+=packet(coords[e.from],coords[e.to],(t-e.t)/e.delay,e.arp?.op===1?'请求':e.arp?'应答':'IP #1',e.arp?.op===1?'#b65d13':e.arp?'#087f71':'#1766c0');
        const live=C.stateAt(r,t);
        return svg(s,275)+formula(f.smac+' → '+f.dmac,detail?'源 MAC　→　目的 MAC　·　'+(f.arp?'ARP':'IPv4 封装在以太网帧内'):'以太网帧')+
          table(['设备','当前记录'],[['S1 转发表',live.fdb.S1.map(x=>x.mac+' / '+x.port).join('　')||'尚未学习'],['PC-A 的 ARP 缓存',live.arp['PC-A'].map(x=>x.ip+' → '+x.mac).join('　')||'等待应答']]);
      }};
  }
  function forward(o){
    const events=L.run({count:1,ttl:o.ttl,auto:false}).events.filter(e=>e.seq===1);
    const tx=events.filter(e=>e.kind==='TX');
    const end=events.at(-1);
    const ids=['PC-A','S1','R1','R4','S2','PC-B'],point=id=>[64+ids.indexOf(id)*162,87];
    const stages=tx.map(e=>stage(e.from+' → '+e.to,
      e.proto==='ICMP'?'原报的 TTL 已耗尽，路由器生成新的 ICMP 超时报文，沿回程路径通知 PC-A。':
      e.from[0]==='R'?'路由器查表、递减 TTL 并重算校验和。下一跳是 '+e.to+'。':
      e.from[0]==='S'?'交换机查 MAC 地址表，只转发帧，IP 首部保持不变。':'主机把第一帧交给网关。观察 IP 目的地址和 TTL。',e.t,e.t+e.delay-1,2000));
    stages.push(stage(end.kind==='DELIVER'?'完整交付':'收到差错通知',end.message,end.t));
    return {question:'什么设备会让 TTL 减 1？把初始值设为 2 会发生什么？',controls:[ttlControl],stages,
      draw(i,t,q,detail){
        const f=tx[i],rr=tx.slice(0,i+1),last=rr.at(-1);
        let s=line(point('PC-A'),point('PC-B'));
        for(const id of ids)s+=icon(...point(id),id,f?f.from===id:id===end.node);
        if(f)s+=packet(point(f.from),point(f.to),q,f.proto==='ICMP'?'ICMP':'#1',f.proto==='ICMP'?'#bf4d33':'#1266b7');
        return svg(s,165)+formula('TTL '+last.header.ttl+'　·　'+hex(last.header.sum),last.header.src+' → '+last.header.dst)+
          table(['发送方','下一跳','报文','TTL','校验和',...(detail?['链路封装']:[])],rr.map(e=>[e.from,e.to,e.proto==='ICMP'?'ICMP 11/0':'UDP',e.header.ttl,hex(e.header.sum),...(detail?[e.medium==='p2p'?'PPP':'以太网']:[])]),rr.length-1);
      }};
  }
  function failover(){
    const r=L.run(),{routes}=r.metrics;
    const points={R1:[195,63],R4:[745,63],R2:[195,229],R3:[745,229]};
    const stages=[stage('主路可用','R1 根据 R4 的直连网段通告，选择度量为 2 的路径。',4500,4999),
      stage('主链路断开','R1 的直连端口失效，撤销经 R4 的路由，向 R2 通告不可达。',5000,5052),
      stage('无路由窗口','第 11、12 号原报先后到达 R1。由于此时尚无可用下一跳，两报均丢失。',5053,5999,3500),
      stage('邻居周期通告','R2 的通告仍在链路上传输，R1 还不能据此转发。',6000,6052),
      stage('改走备用路径','R2 通告 3，R1 加 1 得到 4。此时路由已经恢复，但要等下一份原报发出。',6053,6249),
      stage('验证数据通路','第 13 号原报经 R2、R3 绕行。小 MTU 出口的细节见实验 08。',6250,6750,4400),
      stage('主路接通','端口恢复后，R1 仍要等 R4 的路由通告才能切回。',11000,11052),
      stage('选择更短的路径','R4 通告 1，候选度量 2 优于现用的 4，R1 切回主路。',11053,11600,3000)];
    return {question:'为什么链路恢复的时刻和路由切回的时刻不同？',stages,
      draw(i,t,q,detail){
        const live=C.stateAt(r,t),path=C.visiblePath(r,live);
        let s='';
        for(const l of r.spec.topology.links.filter(e=>points[e.a]&&points[e.b])){
          const u=live.up[l.id],via=path.get(l.id);
          s+=line(points[l.a],points[l.b],!u?'#cc4b40':via?'#008678':'#acc1d1',!u);
          if(!u)s+=text(470,45,'× 主链路断开','#bd3b2d');
          if(via){
            const a=points[via],b=points[l.a===via?l.b:l.a],angle=Math.atan2(b[1]-a[1],b[0]-a[0]);
            s+=`<path d="M-8-7L7 0L-8 7Z" fill="#008678" transform="translate(${(a[0]+b[0])/2} ${(a[1]+b[1])/2}) rotate(${angle*180/Math.PI})"/>`;
          }
        }
        for(const [id,p] of Object.entries(points))s+=icon(...p,id,id==='R1');
        for(const e of live.flying){
          if(!points[e.from]||!points[e.to]||e.proto==='ICMP')continue;
          const rip=e.proto==='RIP';
          if(rip&&!detail&&e.to!=='R1')continue;
          const lane=e.from<e.to?-19:19;
          s+=packet(points[e.from],points[e.to],(t-e.t)/e.delay,rip?'RIP':'#'+e.seq,rip?'#7749b2':'#286ec1',rip?lane:(e.header.off/75-1)*26);
        }
        const rows=routes.filter(e=>e.t<=t),a=rows.at(-1);
        s+=text(470,132,a.metric===16?'R1 无可用路由':'R1 → '+a.peer+'　度量 '+a.metric,a.metric===16?'#b34233':'#007667',21);
        s+=text(470,168,'已交付 '+live.metrics.received+' 份　·　丢失 '+live.metrics.lost+' 份','#516d83');
        return svg(s,300)+table(['R1 更新时间','目的网络','下一跳','度量'],rows.map(v=>[v.t+' ms',L.dest,v.peer||'不可达',v.metric]),rows.length-1);
      }};
  }
  function fragments(o){
    const events=L.run({lose:o.lose}).events.filter(e=>e.seq===13);
    const split=events.find(e=>e.kind==='SPLIT'),pieces=split.fragments;
    const receives=events.filter(e=>e.kind==='BUFFER'),end=events.at(-1);
    const stages=[stage('原报到达 R2','1500 B 超过出口 MTU。每片都需要 20 B 首部，非末片的载荷必须按 8 B 对齐。',6376,split.t-1),
      stage('切分载荷','1480 B 载荷按 600、600、280 B 切开。偏移量以 8 B 为单位，标识在各片中保持一致。',split.t),
      stage('按序发送',o.lose?'在 R2 出口丢弃第二片，观察末片到达后留下的空洞。':'三片独立转发，在不同的时刻到达目的主机。',split.t,receives[0].t-1,4400)];
    for(const [j,e] of receives.entries())stages.push(stage('PC-B 收到第 '+(j+1)+' 片','偏移 '+e.header.off+' × 8 = '+e.header.off*8+' B，从这个位置写入缓冲区。',e.t,(receives[j+1]?.t??e.t+1)-1,1850));
    if(o.lose)stages.push(stage('等待缺片','从首片到达起等待 1 秒。末片只能确定结束位置，不能填补中间空洞。',receives.at(-1).t,end.t-1));
    stages.push(stage(o.lose?'重组超时':'完整交付',o.lose?'缺少字节 600 至 1199，接收端释放缓存，无法交付。':'三个区间连续覆盖 1480 B。去掉 UDP 首部后交付 1472 B。',end.t));
    return {question:'收到末片能否立刻重组？试着丢弃第二片。',controls:[choose('实验条件','lose',[[false,'完整传输'],[true,'丢第二片']])],stages,
      draw(i,t,q,detail){
        const cols=['#1269bc','#008575','#9d5d12'];
        const nodes=['R2','R3','R4','S2','PC-B'],pt=id=>[74+198*nodes.indexOf(id),66];
        let s=line(pt('R2'),pt('PC-B'));
        for(const id of nodes)s+=icon(...pt(id),id);
        for(const e of events.filter(e=>e.kind==='TX'&&e.t<=t&&e.t+e.delay>t&&nodes.includes(e.from)&&i>=2)){
          const k=pieces.findIndex(f=>f.off===e.header.off);
          s+=packet(pt(e.from),pt(e.to),(t-e.t)/e.delay,'偏移 '+e.header.off,cols[k],(k-1)*30);
        }
        const bars=pieces.map((p,k)=>{
          const ok=receives.some(e=>e.header.off===p.off&&e.t<=t);
          const lost=o.lose&&k===1&&i>=2;
          const expired=o.lose&&t>=end.t;
          return `<div style="flex:${p.len-20};background:${expired?'#e8eef4':lost?'#ffded5':ok||i===1?cols[k]:'#e6eff8'};color:${expired?'#516d83':lost?'#af3421':ok||i===1?'white':'#506881'}">${p.len-20} B　${expired?'释放':lost?'缺失':ok?'已收':i===1?'':'待收'}</div>`;
        }).join('');
        return svg(s,142)+(i===0?formula('1500 − 20 = 1480 B','8 × ⌊(620 − 20) / 8⌋ = 600 B'):
          '<div class="cl-pieces" style="gap:'+(i===1?q*12:8)+'px">'+bars+'</div>')+(i>0?table(['片号','总长 B','字节范围','片偏移','MF',...(detail?['R2 校验和']:[])],pieces.map((f,k)=>[k+1,f.len,f.off*8+' – '+(f.off*8+f.len-21),f.off,+f.mf,...(detail?[hex(f.sum)]:[])]),pieces.findIndex(f=>f.off===receives.find(v=>v.t===stages[i].a)?.header.off)):'');
      }};
  }
  function congestion(o){
    const r=L.fifo(o.rate,o.capacity,o.gap);
    const times=[...new Set(r.snapshots.map(s=>s.t))];
    const stages=times.map((a,i)=>{
      const v=r.at(a);
      return stage(v.text,a===r.end?'所有已接纳的报文均已发完。平均排队时间只统计已发送的报文。':v.text.includes('丢弃')?'等待位全部占满，新到报文在队尾被丢弃。':'发送中的报文不占等待位。同一时刻先完成发送，再处理到达。',a,times[i+1]??a,i===times.length-1?2600:950);
    });
    const pairs=ns=>ns.map(n=>[n,n]);
    return {question:'增大缓存能减少丢包，也能缩短等待吗？',controls:[choose('带宽 Mbps','rate',pairs([1,2,4])),choose('等待位','capacity',pairs([2,4,8])),choose('间隔 ms','gap',pairs([3,6,12]))],stages,
      draw(i,t,q,detail){
        const a=stages[i].a,v=r.at(a);
        const x=k=>568-k*67;
        const sent=v.id?Math.min(1,(t-v.start)/r.service):0;
        let s=text(278,39,'等待队列 · '+v.waiting.length+' / '+o.capacity)+text(772,39,'出口 · '+o.rate+' Mbps');
        for(let j=0;j<o.capacity;j++){
          const id=v.waiting[j];
          s+=`<rect x="${x(j)-29}" y="83" width="58" height="58" rx="9" fill="${id?'#d9e9fc':'#f1f6fb'}" stroke="#b6cbe0"/>`;
          if(id)s+=text(x(j),119,'#'+id,'#104d8e',19);
        }
        s+=line([626,112],[904,112],'#087e72')+text(568,175,'队首','#426084',15);
        if(v.id)s+=packet([626,112],[904,112],sent,'#'+v.id,'#00796c');
        if(v.text.includes('丢弃'))s+=text(186,167+q*29,'× '+v.text,'#bd4431');
        return svg(s,218)+formula('发送 '+v.sent+'　·　丢弃 '+v.lost+'　·　平均等待 '+v.mean.toFixed(2)+' ms','独立 FIFO 出口　·　每报 1500 B　·　发送耗时 '+r.service+' ms')+
          (detail?'<div class="cl-words">'+r.rows.map(row=>`<span class="${row.t>a?'':row.drop?'cl-loss':'cl-hot'}">#${row.id}</span>`).join('')+'</div>':'');
      }};
  }



  const experiments=[o=>header(o,false),o=>header(o,true),mask,arp,rip,failover,forward,fragments,congestion];
  C.lessons.experiments=experiments;
  C.mountClass=(pauseWorkbench,tour)=>{
    const dlg=document.createElement('dialog');
    dlg.id='classroom';
    dlg.setAttribute('aria-label','网络层动画实验');
    dlg.innerHTML=`<div class="cl-shell">
      <div class="cl-side">
        <div class="cl-logo"><span>◈</span> 网络层动画实验</div>
        <div class="cl-nav">${names.map((name,i)=>`<button data-lab="${i}"><small>${num(i)}</small>${name}</button>`).join('')}</div>
        <button id="clExit">← 返回仿真工作台</button>
      </div>
      <div class="cl-main">
        <div class="cl-heading"><h1 id="clTitle"></h1><div id="clOptions"></div><label title="也可以在右侧逐项选择详细慢放"><input id="clDetail" type="checkbox" checked> 全部详细</label></div>
        <div id="clQuestion"></div>
        <div class="cl-body">
          <div class="cl-screen"><div class="cl-meta"><b id="clStep"></b><output id="clClock"></output></div>
            <div id="clPicture"></div></div>
          <div class="cl-list"><b>实验步骤　<small>勾选慢放</small></b><div id="clList"></div></div>
        </div>
        <div class="cl-desc" id="clDesc"></div>
        <div class="cl-controls">
          <button id="clReplay" title="从头播放">↻ 重播</button>
          <button id="clPrev">上一步</button><button id="clPlay"></button><button id="clNext">下一步</button>
          <input type="range" id="clScrub" aria-label="实验进度" min="0" step="1" value="0">
          <output id="clCount"></output><select id="clRate" aria-label="动画速度"><option value=".5">0.5×</option><option selected value="1">1×</option><option value="2">2×</option><option value="4">4×</option></select>
        </div>
      </div></div>`;
    document.body.append(dlg);
    const $=name=>dlg.querySelector('#cl'+name);
    const opts=experiments.map(()=>({ttl:64,size:1500,bits:24,reverse:false,lose:false,rate:1,capacity:4,gap:3}));
    const details=experiments.map(()=>new Map());
    const detailed=()=>details[index].get(lab.stages[step].name)??true;
    function syncLayers(){
      const checks=Array.from($('List').querySelectorAll('input'));
      const count=checks.filter(el=>el.checked).length;
      $('Detail').checked=count===checks.length;
      $('Detail').indeterminate=count>0&&count<checks.length;
    }
    let index,lab,step,fraction,playing=false,frame,last;
    function display(){
      const {stages}=lab,s=stages[step];
      const t=s.a+Math.floor((s.b-s.a)*fraction);
      $('Clock').textContent=index<3?'计算分解':t<0?'启动前':'仿真时间　'+t+' ms';
      $('Picture').innerHTML=lab.draw(step,t,fraction,detailed());
      $('Scrub').value=Math.round(1000*(step+fraction));
    }
    function labels(){
      const s=lab.stages[step],end=lab.stages.length-1;
      $('Step').textContent=num(step)+'　'+s.name;
      $('Count').textContent=(step+1)+' / '+(end+1);
      $('Desc').textContent=s.desc;
      $('Next').disabled=step===end;
      $('Prev').disabled=step===0;
      $('Play').textContent=playing?'Ⅱ 暂停':step===end&&fraction===1?'▶ 再看一次':'▶ 播放';
      const btns=$('List').children;
      for(let j=0;j<btns.length;j++)btns[j].classList.toggle('chosen',j===step);
      const active=btns[step],wrap=$('List');
      if(active.offsetTop<wrap.scrollTop||active.offsetTop+active.offsetHeight>wrap.scrollTop+wrap.clientHeight)
        wrap.scrollTop=Math.max(0,active.offsetTop-wrap.clientHeight*.35);
    }
    function pause(){playing=false;cancelAnimationFrame(frame);if(lab)labels();}
    function seek(n,f=0){
      pause();step=Math.max(0,Math.min(lab.stages.length-1,n));fraction=f;
      labels();display();
    }
    function inspectStep(n){
      if(n<0||n>=lab.stages.length)return;
      // Manual inspection shows the completed AND, or a moving frame at mid-hop.
      const s=lab.stages[n];
      seek(n,index===2 ? .95 : s.b>s.a ? .5 : 0);
    }
    function tick(now){
      if(!playing)return;
      let delta=Math.max(0,now-last)*+$('Rate').value;last=now;
      while(delta>0){
        const ms=lab.stages[step].ms/(detailed()?1:3.5),left=ms*(1-fraction);
        if(delta<left){fraction+=delta/ms;break;}
        delta-=left;
        if(step===lab.stages.length-1){fraction=1;pause();break;}
        step++;fraction=0;labels();
      }
      display();if(playing)frame=requestAnimationFrame(tick);
    }
    function play(){
      if(playing)return pause();
      if(step===lab.stages.length-1&&fraction===1)seek(0);
      playing=true;last=performance.now();labels();frame=requestAnimationFrame(tick);
    }
    function load(i){
      pause();
      if(i===9){tour();return;}
      index=i;step=0;fraction=0;
      const o=opts[i];lab=experiments[i](o);
      $('Title').textContent=names[i];$('Question').textContent=lab.question;

      $('Options').innerHTML=(lab.controls||[]).map(c=>`<label>${c.label} <select data-param="${c.key}">${c.list.map(([v,name],j)=>`<option value="${j}" ${v===o[c.key]?'selected':''}>${name}</option>`).join('')}</select></label>`).join('');
      $('List').innerHTML=lab.stages.map((s,k)=>`<div class="cl-item"><input type="checkbox" aria-label="慢放 ${s.name}" data-slow="${k}" ${details[i].get(s.name)===false?'':'checked'}><button data-stage="${k}"><small>${num(k)}</small>${s.name}</button></div>`).join('');
      syncLayers();
      $('List').scrollTop=0;
      $('Scrub').max=lab.stages.length*1000;
      for(const b of dlg.querySelectorAll('[data-lab]'))b.classList.toggle('chosen',+b.dataset.lab===index);
      labels();display();
    }
    $('Options').onchange=e=>{
      const c=lab.controls.find(c=>c.key===e.target.dataset.param);
      opts[index][c.key]=c.list[+e.target.value][0];load(index);
    };
    $('Detail').onchange=()=>{
      const on=$('Detail').checked;
      details[index].clear();
      for(const el of $('List').querySelectorAll('input')){
        el.checked=on;details[index].set(lab.stages[+el.dataset.slow].name,on);
      }
      display();
    };
    $('List').onchange=e=>{
      details[index].set(lab.stages[+e.target.dataset.slow].name,e.target.checked);
      syncLayers();display();
    };
    $('Play').onclick=play;$('Replay').onclick=()=>{seek(0);play();};
    $('Exit').onclick=()=>dlg.close();
    $('Prev').onclick=()=>inspectStep(step-1);$('Next').onclick=()=>inspectStep(step+1);
    $('Scrub').oninput=e=>{
      const v=+e.target.value/1000;
      seek(Math.floor(v),v===lab.stages.length?1:v%1);
    };
    dlg.onclick=e=>{
      const b=e.target.closest('button');
      if(!b)return;
      if(b.dataset.lab!==undefined)load(+b.dataset.lab);
      if(b.dataset.stage!==undefined)inspectStep(+b.dataset.stage);
    };
    dlg.onkeydown=e=>{
      e.stopPropagation();
      if(e.target.matches('select,input')||e.ctrlKey||e.altKey)return;
      if(e.key===' '){e.preventDefault();play();}
      if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();inspectStep(step+(e.key==='ArrowLeft'?-1:1));}
    };
    dlg.onclose=pause;
    return ()=>{
      pauseWorkbench();dlg.showModal();load(4);
    };
  };
})();
