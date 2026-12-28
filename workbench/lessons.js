'use strict';
(() => {
  const C=globalThis.Campus;
  const dest='192.168.20.0/24';
  // Start two seconds before the engine's first periodic tick. Unlike a normal
  // project, keep every startup packet and expose all of them on a positive axis.
  function learn(reverse=false) {
    const spec=C.project();
    spec.topology.links=spec.topology.links.filter(l=>!l.warmLast);
    const start=-2000, clock=new C.Clock(start);
    const net=C.buildNetwork(spec.topology,clock);
    for(const l of Object.values(net.links))l.kbps=256;
    const initial=Object.fromEntries(net.routers.map(r=>[r.name,r.table()]));
    for(const r of net.routers)r.start(2000);
    clock.run(300);
    const src=net.nodes[reverse?'PC-B':'PC-A'],dst=net.nodes[reverse?'PC-A':'PC-B'];
    src.send(1,dst.nic.ip,500,64,false);
    clock.run(1600);
    const events=clock.log.map(e=>({...e,t:e.t-start}));
    const prefix=reverse?'192.168.10.0/24':dest;
    const reports=events.filter(e=>e.kind==='RIP_RX').flatMap(e=>{
      const d=e.decisions.find(d=>d.prefix===prefix);
      if(!d)return [];
      const tx=events.find(v=>v.kind==='TX'&&v.from===e.peer&&v.to===e.node&&v.header.id===e.id);
      return [{from:e.peer,to:e.node,start:tx.t,end:e.t,decision:d,packet:events[e.tx],reason:events[e.tx].reason}];
    });
    const changes=reports.filter(r=>r.decision.changed);
    function at(t) {
      const table={};
      for(const [id,rows] of Object.entries(initial)){
        const v=changes.findLast(r=>r.to===id&&r.end<=t);
        table[id]=v?.decision.next||rows.find(row=>row.prefix===prefix)||null;
      }
      return {table,flying:reports.filter(v=>v.start<=t&&t<v.end)};
    }
    const probe=events.filter(e=>e.seq===1);
    return {prefix,initial,reports,changes,at,probe};
  }

  // A single finite-capacity egress lab. Unlike the topology's unbounded
  // serializer, it drops new arrivals when all waiting slots are occupied.
  function fifo(rate,capacity,gap,count=12) {
    C.check([1,2,4].includes(rate)&&[2,4,8].includes(capacity)&&[3,6,12].includes(gap),'队列参数无效');
    const clock=new C.Clock(),queue=[],rows=[],snapshots=[],service=12/rate;
    let active=null,sent=0,lost=0,total=0;
    function record(text) {
      snapshots.push({t:clock.now,waiting:queue.map(q=>q.id),id:active?.id,start:active?.start,
        sent,lost,mean:sent?total/sent:0,text});
    }
    function start(row){
      active=row;row.start=clock.now;
      clock.after(service,'finish',()=>{
        sent++;total+=row.start-row.t;active=null;
        if(queue.length)start(queue.shift());
        record('#'+row.id+' 完成发送');
      });
    }
    for(let i=0;i<count;i++){
      // Schedule the actual dispatch behind any completion at this instant.
      clock.at(i*gap,'arrival',()=>clock.after(0,'dispatch',()=>{
        const row={id:i+1,t:clock.now};rows.push(row);
        if(!active)start(row);
        else if(queue.length<capacity)queue.push(row);
        else {row.drop=true;lost++;}
        record('#'+row.id+(row.drop?' 队满丢弃':row===active?' 开始发送':' 进入队尾'));
      }));
    }
    while(clock.queue.length)clock.step();
    return {rows,service,snapshots,end:clock.now,at:t=>snapshots.findLast(s=>s.t<=t)};
  }

  function run(settings={},addHost=false){
    const s=C.project();
    Object.assign(s.settings,settings);
    if(addHost){
      s.topology.nodes.push({type:'host',id:'PC-C',x:78,y:75,ip:'192.168.10.11',bits:24,gateway:'192.168.10.1'});
      s.topology.links.push({id:'C-S1',a:'PC-C',b:'S1',delay:50,mtu:1500});
    }
    return C.simulate(s);
  }
  C.lessons={learn,fifo,run,dest};
})();
