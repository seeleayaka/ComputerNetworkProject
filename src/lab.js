'use strict';
(() => {
  const C=globalThis.Campus;
  const DEST='192.168.20.0/24', TARGET='192.168.20.10';
  const defaults=Object.freeze({size:1500,mtu:620,df:false,ttl:64,cold:false,loss:false,
    auto:true,down:5000,up:11000,period:2000,skipRip:false,bitError:false});
  const endTime=16000;
  const validate=opts=>{
    for (const [key,min,max] of [['size',32,1500],['mtu',68,1500],['ttl',1,255],
      ['period',1000,4000],['down',0,14999],['up',1,15000]]) {
      C.check(Number.isInteger(opts[key]) && opts[key]>=min && opts[key]<=max,
        key+' 需要 '+min+' 到 '+max+' 的整数');
    }
    for (const key of ['df','cold','loss','auto','skipRip','bitError']) C.check(typeof opts[key]==='boolean',key+' 类型错误');
    C.check(opts.down<opts.up,'恢复时刻需晚于断开时刻');
  };

  function packetRows(log) {
    const rows=new Map(), wireDrops=new Map();
    for (const e of log) {
      if (e.kind==='SEND') rows.set(e.seq,{seq:e.seq,sent:e.t,delivered:null,reason:null,parts:0,
        path:[e.node],hops:[],events:[],ttl:null,icmp:null});
      const row=rows.get(e.seq);
      if (!row) continue;
      row.events.push(e);
      if (e.kind==='TX' && e.proto==='DATA') {
        row.hops.push(e);
        if (e.header.off===0) row.path.push(e.to);
      }
      if (e.kind==='DELIVER') { row.delivered=e.t; row.ttl=e.header.ttl; }
      if (e.kind==='SPLIT') row.parts+=e.fragments.length;
      if (e.kind==='WIRE_DROP' && e.proto==='DATA') {
        const faults=wireDrops.get(e.seq)||new Map();
        faults.set(e.header.off,e.message);
        wireDrops.set(e.seq,faults);
        row.wireFault=[...new Set(faults.values())].join('，');
        // If no fragment can arrive, the destination never starts a reassembly timer.
        if (row.parts && faults.size===row.parts) {
          row.reason='全部分片均在链路层丢失';
          row.wireLostAt=e.t;
        }
      }
      if (e.kind==='DROP') row.reason=e.message;
      if (e.kind==='ICMP_RX') row.icmp=e.type+'/'+e.code;
    }
    return [...rows.values()];
  }
  function summarize(log,now,period) {
    const rows=packetRows(log);
    const losses=rows.filter(x=>x.delivered===null && (x.reason || x.wireFault && (!x.parts || now>=endTime)));
    const received=rows.filter(x=>x.delivered!==null);
    const failed=log.find(e=>e.kind==='LINK' && !e.up && e.t>=0 && e.node==='R1-R4');
    const restored=failed && log.find(e=>e.kind==='LINK' && e.n>failed.n && e.up && e.node==='R1-R4');
    const routes=log.filter(e=>e.kind==='ROUTE' && e.node==='R1' && e.prefix===DEST);
    const changes=failed ? routes.filter(e=>e.n>failed.n && (!restored || e.n<restored.n)) : [];
    const last=changes.at(-1);
    const routeMs=last && last.next.metric<16 ? last.t-failed.t : null;
    const stable=routeMs!==null && (restored?.t ?? now)>=last.t+period;
    // The order of records disambiguates a manual change at exactly the send time.
    const afterFailure=x=>failed && x.events[0].n>failed.n;
    const inWindow=x=>afterFailure(x) && (!restored || x.events[0].n<restored.n);
    const first=failed && received.filter(afterFailure)
      .sort((a,b)=>a.delivered-b.delivered)[0];
    const firstBackup=failed && received.filter(x=>inWindow(x) && x.hops.some(h=>h.link==='R1-R2'))
      .sort((a,b)=>a.delivered-b.delivered)[0];
    const nextFailure=restored && log.find(e=>e.kind==='LINK' && e.node==='R1-R4' && !e.up && e.n>restored.n);
    const revert=restored && routes.find(e=>e.n>restored.n && (!nextFailure || e.n<nextFailure.n) &&
      e.next.port==='p14' && e.next.metric<16);
    const slot=losses.filter(inWindow);
    let largest=0, count=0, prev=0;
    for (const row of slot) {
      count=row.seq===prev+1 ? count+1 : 1; largest=Math.max(count,largest); prev=row.seq;
    }
    const routeEvents=routes.filter(e=>e.t>=0);
    const startRoute=routes.filter(e=>e.t<0).at(-1);
    return { sent:rows.length,received:received.length,lost:losses.length,
      pending:rows.length-received.length-losses.length,lossIds:losses.map(r=>r.seq),
      fragments:rows.reduce((sum,r)=>sum+r.parts,0),fragmented:rows.filter(r=>r.parts).length,
      viaBackup:rows.filter(r=>r.hops.some(e=>e.link==='R1-R2')).length,
      down:failed?.t??null,up:restored?.t??null,routeMs,stable,
      recoveryMs:first?first.delivered-failed.t:null,firstSeq:first?.seq??null,
      backupMs:firstBackup?firstBackup.delivered-failed.t:null,backupSeq:firstBackup?.seq??null,
      slotMs:largest*500,revertMs:revert?revert.t-restored.t:null,
      routes:[...(startRoute?[{t:0,...startRoute.next}]:[]),...routeEvents.map(e=>({t:e.t,...e.next}))] };
  }

  class Lab {
    constructor(options={}) {
      const opt=this.config=Object.freeze({...defaults,...options});
      validate(opt);
      const clock=this.clock=new C.Clock(-800);
      this.auto=opt.auto;
      this.commands=[];
      const A=new C.Host(clock,'A',{ip:'192.168.10.10',bits:24,mac:'02:00:00:10:00:0A'},'192.168.10.1');
      const B=new C.Host(clock,'B',{ip:TARGET,bits:24,mac:'02:00:00:20:00:0B'},'192.168.20.1');
      const S1=new C.Switch(clock,'S1'), S2=new C.Switch(clock,'S2');
      const [R1,R2,R3,R4]=[1,2,3,4].map(n=>new C.Router(clock,'R'+n));
      this.nodes={A,S1,R1,R2,R3,R4,S2,B};
      const links=this.links={};
      const wire=(label,a,b,type,up=true)=>links[label]=new C.Link(label,a,b,type,up);
      const aNet=R1.addPort('lan',{ip:A.gateway,bits:24,mac:'02:00:00:10:00:01'});
      const bNet=R4.addPort('lan',{ip:B.gateway,bits:24,mac:'02:00:00:20:00:01'});
      wire('A-S1',A.nic,S1.port('p1'),'lan');
      wire('S1-R1',S1.port('p2'),aNet,'lan');
      wire('R4-S2',bNet,S2.port('p1'),'lan');
      wire('S2-B',S2.port('p2'),B.nic,'lan');
      function core(left,right,net,mtu=1500,up=true) {
        const base='10.0.'+net+'.';
        const x=left.addPort('p'+net,{ip:base+'1',bits:30,peer:right.name,neighborIp:base+'2',mtu});
        const y=right.addPort('p'+String(net).split('').reverse().join(''),
          {ip:base+'2',bits:30,peer:left.name,neighborIp:base+'1',mtu:1500});
        return wire(left.name+'-'+right.name,x,y,'p2p',up);
      }
      this.primary=core(R1,R4,14,1500,false);
      const adjacency=core(R1,R2,12);
      if (opt.skipRip) {
        let missed=false;
        adjacency.filter=(_,m)=>{
          if (!missed && !this.primary.up && clock.now>=0 && m.from==='R2' && m.proto==='RIP') {
            missed=true;
            return false;
          }
          return true;
        };
      }
      const small=core(R2,R3,23,opt.mtu);
      core(R3,R4,34);
      if (opt.bitError) {
        // Flip one bit of the first IPv4 byte after PPP has computed its FCS.
        // With no address/control or protocol compression this byte follows 7E FF 03 00 21.
        small.frameFault=(frame,tx)=>{
          if (tx.from!=='R2' || tx.proto!=='DATA') return;
          frame[5]^=1;
          small.frameFault=null;
        };
      }
      if (opt.loss) {
        const seen=new Map();
        small.filter=(_,info)=>{
          if (info.proto!=='DATA' || info.from!=='R2' || !(info.header.mf || info.header.off)) return true;
          const n=(seen.get(info.seq)||0)+1;
          seen.set(info.seq,n);
          return n!==2;
        };
      }
      // Bring the longer branch up first to make the equal-cost choice repeatable.
      for (const router of [R1,R2,R3,R4]) router.start(opt.period);
      clock.at(-700,'PRIMARY_UP',()=>this.primary.set(true,'预热'));
      if (!opt.cold) clock.at(-600,'ARP_WARM',()=>{
        A.resolve(A.nic,A.gateway);
        R4.resolve(bNet,B.nic.ip);
      });
      if (opt.auto) {
        clock.at(opt.down,'PRIMARY_DOWN',()=>{if (this.auto) this.primary.set(false,'定时');});
        clock.at(opt.up,'PRIMARY_UP',()=>{if (this.auto) this.primary.set(true,'定时');});
      }
      for (let seq=1;seq<=30;seq++) {
        clock.at(250+(seq-1)*500,'SEND #'+seq,()=>A.send(seq,B.nic.ip,opt.size,opt.ttl,opt.df));
      }
      clock.run(0);
    }
    get now() { return this.clock.now; }
    get done() { return this.now>=endTime && (this.clock.queue[0]?.t??Infinity)>endTime; }
    get log() { return this.clock.log; }
    setPrimary(up) {
      C.check(typeof up==='boolean' && this.now<endTime,'当前不能切换主链路');
      this.auto=false;
      this.commands.push({t:this.now,up,before:this.log.length,order:this.clock.queue[0]?.order??null});
      this.primary.set(up,'手动');
    }
    advance(t) { this.clock.run(Math.min(endTime,t)); return this; }
    step() {
      if (this.done) return null;
      if ((this.clock.queue[0]?.t??Infinity)>endTime) { this.advance(endTime); return null; }
      return this.clock.step();
    }
    packets() { return packetRows(this.log); }
    stats() { return summarize(this.log,this.now,this.config.period); }
    result() {
      const cursor={order:this.clock.queue[0]?.order??null,before:this.log.length};
      return {version:1,cursor,config:this.config,commands:this.commands.slice(),now:this.now,stats:this.stats(),
        packets:this.packets().map(({events,hops,...m})=>m),events:this.log.slice()};
    }
  }
  function compareScenarios() {
    return [['不切断',{auto:false}],['标准场景',{}],['MTU 1500',{mtu:1500}],['禁止分片',{df:true}],
      ['丢第二片',{loss:true}],['5.54 s 断开',{down:5540}],['漏一次 RIP',{skipRip:true}],
      ['PPP 单帧误码',{bitError:true}]].map(([name,options])=>{
      const model=new Lab(options).advance(endTime);
      return {name,model,s:model.stats()};
    });
  }
  Object.assign(C,{DEST,TARGET,defaults,endTime,Lab,packetRows,summarize,compareScenarios});
})();
