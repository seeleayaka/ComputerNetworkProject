'use strict';
(() => {
  const C=globalThis.Campus, {check}=C;
  const defaults={size:1500,ttl:64,df:false,cold:false,lose:false,auto:true,rip:true,
    down:5000,up:11000,period:2000,interval:500,count:30,kbps:256};
  const allowedKeys=(x,list)=>Object.fromEntries(list.filter(k=>Object.hasOwn(x,k)).map(k=>[k,x[k]]));
  const plain=x=>x && typeof x==='object' && !Array.isArray(x);
  function integer(n,lo,hi,name) {
    check(Number.isSafeInteger(n) && n>=lo && n<=hi,name+' 应为 '+lo+' 至 '+hi+' 的整数');
    return n;
  }

  // Coordinates are drawing units only. Routers learn all non-local routes from packets.
  function project(preset='campus') {
    const nodes=[],links=[];
    const node=(id,type,x,y,extra={})=>nodes.push({id,type,x,y,...extra});
    const pc=(id,x,y,lan,host=10)=>node(id,'host',x,y,{ip:'192.168.'+lan+'.'+host,
      bits:24,gateway:'192.168.'+lan+'.1'});
    const wire=(a,b,n,mtu=1500)=>links.push({id:a+'-'+b,a,b,delay:50,mtu,
      ...(n?{net:'10.0.'+n+'.0'}:{})});
    const settings={...defaults,source:'PC-A',target:'PC-B',fault:'R1-R4'};
    if (preset==='dual') {
      // Three independent paths. Only topology and faults are prescribed.
      pc('PC-A',55,232,10); node('S1','switch',170,232);
      node('R1','router',297,232); node('R7','router',823,232);
      node('R2','router',403,68); node('R3','router',717,68);
      node('R4','router',381,399); node('R5','router',560,399);
      node('R6','router',739,399); node('S2','switch',950,232); pc('PC-B',1065,232,20);
      wire('PC-A','S1'); wire('S1','R1'); wire('R7','S2'); wire('S2','PC-B');
      wire('R1','R7',17); links.at(-1).warmLast=true;
      wire('R1','R2',12); wire('R2','R3',23,620); wire('R3','R7',37);
      wire('R1','R4',14); wire('R4','R5',45); wire('R5','R6',56); wire('R6','R7',67);
      Object.assign(settings,{fault:'R1-R7',down:3000,up:14000,count:32});
      return {version:1,topology:{nodes,links},settings,actions:[
        {t:7000,link:'R2-R3',up:false},{t:11000,link:'R2-R3',up:true}
      ]};
    }
    if (preset==='blank') {
      Object.assign(settings,{source:null,target:null,fault:null,auto:false});
    } else if (preset==='lan') {
      pc('PC-A',200,210,10);
      node('S1','switch',500,210);
      pc('PC-B',800,210,10,11);
      wire('PC-A','S1'); wire('S1','PC-B');
      Object.assign(settings,{fault:'S1-PC-B',auto:false,cold:true});
    } else {
      const teaching=preset==='teaching', y=teaching?102:135;
      pc('PC-A',61,y,10); node('S1','switch',192,y); node('R1','router',325,y);
      node('R2','router',348,teaching?300:329); node('R3','router',652,teaching?300:329);
      node('R4','router',675,y); node('S2','switch',808,y); pc('PC-B',939,y,20);
      wire('PC-A','S1'); wire('S1','R1'); wire('R1','R4',14);
      links.at(-1).warmLast=true;
      wire('R1','R2',12); wire('R2','R3',23,620); wire('R3','R4',34);
      wire('R4','S2'); wire('S2','PC-B');
      if (teaching) {
        node('R5','router',228,300); node('S3','switch',139,300); pc('PC-C',50,300,30);
        wire('R2','R5',25); wire('R5','S3'); wire('S3','PC-C');
      }
    }
    return {version:1,topology:{nodes,links},settings,actions:[]};
  }

  // Discard derived data on import. The execution is always reconstructed from inputs.
  function cleanProject(value) {
    check(plain(value) && value.version===1 && plain(value.topology) && plain(value.settings),
      '请打开工作台保存的版本 1 工程 JSON');
    const input=value.topology;
    check(Array.isArray(input.nodes) && input.nodes.length<=32,'一次最多放置 32 台设备');
    check(Array.isArray(input.links) && input.links.length<=48,'一次最多连接 48 条链路');
    const nodes=input.nodes.map((node,i)=>{
      check(plain(node),'设备定义无效');
      const item=allowedKeys(node,['id','type','ip','bits','gateway']);
      item.x=integer(node.x??(85+i%7*135),0,4000,'横坐标');
      item.y=integer(node.y??(85+Math.floor(i/7)*110),0,2400,'纵坐标');
      return item;
    });
    const links=input.links.map(link=>{
      check(plain(link),'连线定义无效');
      check(link.warmLast===undefined || typeof link.warmLast==='boolean','预热配置无效');
      return allowedKeys(link,['id','a','b','mtu','backMtu','net','up','delay','warmLast']);
    });
    const hosts=nodes.filter(n=>n.type==='host').map(n=>n.id);
    const s={...defaults,...allowedKeys(value.settings,[...Object.keys(defaults),'source','target','fault'])};
    for (const [name,lo,hi,label] of [
      ['size',32,1500,'IP 总长'],['ttl',1,255,'TTL'],['period',1000,4000,'RIP 周期 / ms'],
      ['interval',200,1250,'发送间隔 / ms'],['count',1,60,'发送个数'],['kbps',64,10000,'PPP 速率 / kbit/s'],
      ['down',0,85000,'断开时刻 / ms'],['up',1,89000,'接通时刻 / ms']
    ]) integer(s[name],lo,hi,label);
    for (const k of ['df','cold','auto','lose','rip']) check(typeof s[k]==='boolean','开关值无效');
    if (s.auto) check(s.down<s.up,'恢复时刻需要晚于断开时刻');
    s.source??=hosts[0]??null;
    s.target??=hosts.find(id=>id!==s.source)??null;
    s.fault??=null;
    if (s.source!==null) check(hosts.includes(s.source),'请选择存在的源主机');
    if (s.target!==null) check(hosts.includes(s.target) && s.target!==s.source,'请指定另一台目的主机');
    if (s.fault!==null) check(links.some(l=>l.id===s.fault),'故障链路不存在');
    else s.auto=false;
    const raw=value.actions??[];
    check(Array.isArray(raw) && raw.length<=64,'手动操作最多 64 次');
    const actions=raw.map(e=>{
      check(plain(e) && links.some(l=>l.id===e.link) && typeof e.up==='boolean','手动链路操作无效');
      return {t:integer(e.t,0,90000,'操作时间'),link:e.link,up:e.up};
    }).sort((a,b)=>a.t-b.t);
    return {version:1,topology:{nodes,links},settings:s,actions};
  }

  function snapshot(net) {
    const routes={},arp={},fdb={};
    for (const device of net.routers) routes[device.name]=device.table();
    for (const device of [...net.routers,...net.hosts]) {
      arp[device.name]=[...device.cache.values()].map(x=>({...x}));
    }
    for (const sw of net.switches) fdb[sw.name]=[...sw.fdb].map(([mac,row])=>({mac,...row}));
    return {routes,arp,fdb};
  }

  // Empty and partly wired experiments are valid editing states.
  function simulate(input) {
    const spec=cleanProject(input), s=spec.settings;
    const clock=new C.Clock(-5200);
    const net=C.buildNetwork(spec.topology,clock), {plan,routers,links,nodes,hosts}=net;
    const source=s.source===null?null:nodes[s.source], target=s.target===null?null:nodes[s.target];
    const ready=!!source && !!target;
    const same=ready && C.sameNet(source.nic.ip,target.nic.ip,source.nic.bits);
    const gateway=ready && !same ? routers.find(r=>[...r.ports.values()].some(p=>p.ip===source.gateway)) : null;
    if (!ready) plan.warnings.push('至少放置两台主机，再连接设备并选择通信端点');
    for (const link of Object.values(links)) link.kbps=link.medium==='p2p'?s.kbps:1000;
    const lanCount=Object.values(links).filter(l=>l.medium==='lan').length;
    clock.arpTimeout=Math.max(1500,lanCount*210);
    clock.annotate=true;
    const outstanding=new Set();
    const waiting=()=>[...routers,...hosts].flatMap(d=>[...d.pending.values()].flat());
    // A bridge cannot infer a lost datagram from one flooded branch. Finish the
    // probe only once there are no live copies or unresolved packets anywhere.
    function settle(job) {
      if (!outstanding.size || !job.frame) return;
      const active=new Set(clock.queue.filter(j=>j.frame?.proto==='DATA').map(j=>j.frame.seq));
      for (const p of waiting()) if (p[9]===17) active.add(C.view(p).getUint16(4));
      for (const key of target.reassembly.groups.keys()) active.add(Number(key.split('/').at(-1)));
      for (const seq of outstanding) if (!active.has(seq)) {
        const last=clock.log.at(-1);
        const why=last?.kind==='SWITCH' && !last.outputs.length?'交换机无可用出口':
          last?.kind==='WIRE_DROP'?last.message:'无后续可用转发路径';
        clock.record('DROP',job.frame.to,why,{seq});
      }
    }
    let visits=0;
    const step=()=>{
      check(++visits<=44000 && clock.log.length<48000,'仿真事件过多，请减少设备或发送次数');
      const job=clock.queue[0];
      clock.step();
      settle(job);
    };
    const go=t=>{
      while (clock.queue[0]?.t<=t) step();
      clock.run(t);
    };
    // Arm a one-shot drop at the first real split, even when the small MTU moves.
    let pending=null;
    const record=clock.record.bind(clock);
    clock.record=(kind,node,text,details={})=>{
      const event=record(kind,node,text,details);
      if (kind==='SEND') outstanding.add(event.seq);
      if (kind==='DELIVER' || kind==='DROP') outstanding.delete(event.seq);
      if (kind==='SPLIT' && s.lose && !pending) {
        pending={from:node,seq:details.seq,out:details.out,off:details.fragments[1].off};
      }
      return event;
    };
    if (s.lose) for (const link of Object.values(links)) {
      link.filter=(_bytes,info)=>{
        if (pending && !pending.used && info.proto==='DATA' && info.from===pending.from &&
            info.out===pending.out && info.seq===pending.seq && info.header.off===pending.off) {
          pending.used=true;
          return false;
        }
        return true;
      };
    }
    // Learn the alternative first so that equal-cost paths have a stable tie break.
    for (const edge of spec.topology.links) if (edge.warmLast && links[edge.id].up && links[edge.id].medium==='p2p') {
      const primary=links[edge.id];
      primary.up=false;
      clock.at(-2700,'WARM_PRIMARY',()=>primary.set(true,'预热'));
    }
    for (const r of routers) {
      if (s.rip) r.start(s.period);
      else r.announce=()=>{};
    }
    if (!s.cold) clock.at(-1650,'WARM_ARP',()=>{
      for (const h of hosts) {
        if (!h.nic.up) continue;
        if (h===source && same && C.network(h.nic.ip,24)===C.network(target.nic.ip,24)) {
          h.resolve(h.nic,target.nic.ip);
        } else if (routers.some(r=>[...r.ports.values()].some(p=>p.mac && p.ip===h.gateway))) {
          h.resolve(h.nic,h.gateway);
        }
      }
    });
    go(-1);
    const initial=snapshot(net);
    clock.log=[];
    const actions=s.auto?[{t:s.down,link:s.fault,up:false,source:'定时'},
      {t:s.up,link:s.fault,up:true,source:'定时'}]:[];
    for (const a of spec.actions) actions.push({...a,source:'手动'});
    actions.sort((a,b)=>a.t-b.t);
    for (const a of actions) clock.at(a.t,'ACTION',()=>links[a.link].set(a.up,a.source));
    const last=250+(s.count-1)*s.interval;
    let end=Math.min(96000,Math.ceil(Math.max(ready?last+2500:3000,(actions.at(-1)?.t??0)+s.period+500)/1000)*1000);
    if (ready) for (let i=0;i<s.count;i++) {
      const seq=i+1;
      clock.at(250+i*s.interval,'SEND #'+seq,()=>{
        source.send(seq,target.nic.ip,s.size,s.ttl,s.df);
      });
    }
    go(end);
    while (outstanding.size || clock.queue.some(job=>job.frame) || waiting().length ||
        hosts.some(h=>h.reassembly.groups.size)) {
      check(end<120000,'业务尚未排空，请提高链路速率或减少数据报数量');
      end+=500;
      go(end);
    }
    const events=clock.log;
    const context={now:end,period:s.period,source:s.source,target:s.target,fault:s.fault,
      gateway:gateway?.name??null,destination:target?.nic.ip??null,initial:initial.routes[gateway?.name]??[]};
    const metrics=C.analyzeRun(events,context);
    return {spec,plan,initial,context,end,events,metrics};
  }

  // Project state at a time cursor from recorded changes, never from the final table.
  function stateAt(run,time) {
    const t=Math.min(Math.max(Math.floor(time),0),run.end);
    const {plan,initial}=run;
    const routes={},arp={},fdb={},up={};
    for (const [id,rows] of Object.entries(initial.routes)) routes[id]=new Map(rows.map(r=>[r.prefix,r]));
    for (const [id,rows] of Object.entries(initial.arp)) arp[id]=new Map(rows.map(r=>[r.port+'/'+r.ip,r]));
    for (const [id,rows] of Object.entries(initial.fdb)) fdb[id]=new Map(rows.map(r=>[r.mac,r]));
    for (const link of Object.values(plan.links)) up[link.id]=link.up;
    const flying=[], recent=[];
    for (const e of run.events) {
      if (e.t>t) break;
      const id=e.node;
      if (e.kind==='LINK') {
        up[id]=e.up;
        const l=plan.links[id];
        if (!e.up) {
          for (let i=flying.length-1;i>=0;i--) if (flying[i].link===id) flying.splice(i,1);
          for (const [sw,port] of [[l.a,l.aPort],[l.b,l.bPort]]) if (fdb[sw]) {
            for (const [mac,row] of fdb[sw]) if (row.port===port) fdb[sw].delete(mac);
          }
        }
      }
      if (e.kind==='TX' && t<e.t+e.delay) flying.push(e);
      if (e.kind==='LEARN') fdb[id].set(e.mac,{mac:e.mac,port:e.port,time:e.t});
      if (e.kind==='SWITCH' && e.input) fdb[id].set(e.src,{mac:e.src,port:e.input,time:e.t});
      if (e.kind==='ARP' && e.mac) arp[id].set(e.port+'/'+e.ip,{port:e.port,ip:e.ip,mac:e.mac,expires:e.t+60000});
      if (e.kind==='ROUTE') routes[id].set(e.prefix,e.next);
      if (e.kind==='GC') routes[id].delete(e.prefix);
      if (e.kind==='RIP_RX') for (const d of e.decisions) {
        if (d.next && d.action==='refresh') routes[id].set(d.prefix,d.next);
      }
      if (e.t>=t-350 && ['DROP','SPLIT','REASSEMBLED','DELIVER','WIRE_DROP'].includes(e.kind)) recent.push(e);
    }
    for (const [id,entries] of Object.entries(routes)) {
      routes[id]=[...entries.values()].map(r=>{
        const port=plan.nodes[id].ports.find(p=>p.name===r.port);
        return {...r,active:r.metric<16 && !!up[port?.link]};
      });
    }
    for (const id of Object.keys(fdb)) fdb[id]=[...fdb[id].values()];
    for (const id of Object.keys(arp)) arp[id]=[...arp[id].values()].filter(r=>r.expires>t);
    const metrics=C.analyzeRun(run.events,{...run.context,now:t});
    return {t,up,flying,recent,routes,arp,fdb,metrics};
  }

  // Any later automated actions on the manually operated link are replaced.
  function toggleAt(input,link,t,up) {
    const spec=cleanProject(input),s=spec.settings;
    const actions=spec.actions.filter(a=>a.link!==link || a.t<=t);
    if (s.auto && s.fault===link) {
      if (s.down<=t) actions.push({t:s.down,link,up:false});
      if (s.up<=t) actions.push({t:s.up,link,up:true});
      s.auto=false;
    }
    actions.push({t,link,up});
    return cleanProject({...spec,actions});
  }

  function headerMath(header,ttl=header.ttl) {
    const bytes=Uint8Array.from(header.hex.split(' '),b=>parseInt(b,16));
    check(bytes.length===20,'IPv4 首部须为 20 字节');
    integer(ttl,1,255,'TTL');
    bytes[8]=ttl;
    const valid=C.checksum(bytes)===0;
    const old=C.view(bytes).getUint16(10);
    bytes[10]=bytes[11]=0;
    const steps=[],sum=C.checksum(bytes,steps);
    C.view(bytes).setUint16(10,sum);
    return {steps,sum,old,valid,bytes:C.dump(bytes),residue:C.checksum(bytes)};
  }
  Object.assign(C,{project,cleanProject,simulate,stateAt,toggleAt,headerMath});
})();
