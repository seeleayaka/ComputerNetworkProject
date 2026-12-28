'use strict';
(() => {
  const C=globalThis.Campus;
  const phaseNames={normal:'正常',down:'断链',up:'恢复'};

  // Keep fallback prefixes so a withdrawal can expose a less specific route.
  function routeHistory({gateway,destination,initial}) {
    const routes=[],table=new Map();
    function put(prefix,entry) {
      if (!entry || entry.active===false || entry.metric>=16) return table.delete(prefix);
      const [net,length]=prefix.split('/'),bits=Number(length);
      if (C.network(destination,bits)!==net) return false;
      table.set(prefix,{bits,entry});
      return true;
    }
    function snapshot(t) {
      let best=null;
      for (const candidate of table.values()) {
        if (!best || candidate.bits>best.bits ||
            (candidate.bits===best.bits && candidate.entry.metric<best.entry.metric)) best=candidate;
      }
      const winner=best?.entry;
      const next={t,metric:winner?.metric??16,peer:winner?.peer??null,
        via:winner?.via??null,port:winner?.port??null};
      const prev=routes.at(-1);
      if (prev && prev.metric===next.metric && prev.peer===next.peer &&
          prev.via===next.via && prev.port===next.port) return null;
      routes.push(next);
      return next;
    }
    if (gateway!=null) {
      for (const row of initial) put(row.prefix,row);
      snapshot(0);
    }
    function update(e) {
      if (gateway==null || e.node!==gateway) return null;
      return put(e.prefix,e.kind==='GC'?null:e.next)?snapshot(e.t):null;
    }
    return {routes,update};
  }

  function packetEvent(state,e,source,target) {
    const p=state.packet;
    p.events.push(e.n);
    if ((e.kind==='TX' || e.kind==='WIRE_DROP') && e.proto==='DATA') {
      const off=e.header?.off??0,from=e.from??e.node;
      // Unknown unicast may fan out. A failed copy must not settle the other branches.
      state.frontier.delete(off+'/'+from);
      if (e.kind==='TX') {
        state.frontier.add(off+'/'+e.to);
        if (e.to===target) state.failedLastHop.delete(off);
        if (off===0) {
          const branch=[...(state.paths.get(from)??p.path),e.to];
          state.paths.set(e.to,branch);
          p.path=state.paths.get(target)??branch;
        }
      } else {
        state.frontier.delete(off+'/'+e.to);
        state.missing.add(off);
        if (e.to===target) state.failedLastHop.add(off);
        state.wireReason=e.message||'链路传输失败';
      }
    }
    if (e.kind==='SPLIT') {
      p.parts+=e.fragments.length;
      // A repeat split replaces one existing fragment rather than adding an entire group.
      state.leaves+=e.fragments.length-1;
    }
    if (e.kind==='ICMP_RX' && e.node===source) p.icmp=e.type+'/'+e.code;
    if (p.delivered!==null) return;
    if (e.kind==='DELIVER' && e.node===target) {
      p.delivered=e.t;
      p.reason=null;
    } else if (e.kind==='DROP' && e.proto!=='ICMP') {
      p.reason??=e.message||'原报被丢弃';
    }
  }

  function analyzeRun(events,context) {
    const {now,period,source,target,fault,destination}=context;
    const {routes,update}=routeHistory(context);
    const packets=[],bySeq=new Map(),intervals=[],starts=[];
    let phase='normal',interval=null;
    // Consume the log in its original order, including same-millisecond manual actions.
    for (const e of events) {
      if (e.t>now) break;
      if (e.t<0) continue;
      if (e.kind==='LINK' && fault!=null && e.node===fault) {
        if (interval) interval.until=e.t;
        phase=e.up?'up':'down';
        interval={t:e.t,up:e.up,until:now,routeMs:null,confirmed:false,
          outageMs:null,firstFailed:null,firstDelivered:null};
        intervals.push(interval);
        starts.push(packets.length);
      } else if (e.kind==='ROUTE' || e.kind==='GC') {
        const changed=update(e);
        if (interval && changed) interval.routeMs=changed.metric<16?e.t-interval.t:null;
      } else if (e.kind==='SEND') {
        if (e.node!==source || (e.header?.dst && e.header.dst!==destination)) continue;
        const packet={seq:e.seq,sent:e.t,delivered:null,reason:null,parts:0,path:[source],
          events:[e.n],phase,icmp:null};
        packets.push(packet);
        bySeq.set(e.seq,{packet,leaves:1,missing:new Set(),frontier:new Set(),failedLastHop:new Set(),
          paths:new Map([[source,packet.path]])});
      } else if (e.seq!=null) {
        const state=bySeq.get(e.seq);
        if (state) packetEvent(state,e,source,target);
      }
    }

    // Partial loss waits for an explicit reassembly timeout or another terminal event.
    for (const {packet:p,leaves,missing,frontier,failedLastHop,wireReason} of bySeq.values()) {
      // Each host has one NIC. Once its final link fails, sibling copies cannot reach it.
      const allLost=missing.size===leaves && (!frontier.size || failedLastHop.size===leaves);
      if (p.delivered===null && p.reason===null && allLost) {
        p.reason=p.parts?'全部分片均在链路层丢失':wireReason;
      }
    }

    const phases=Object.keys(phaseNames).map(phase=>({phase,sent:0,received:0,lost:0,pending:0,fragments:0}));
    const totals={sent:0,received:0,lost:0,pending:0,fragments:0};
    for (const p of packets) {
      const group=phases.find(g=>g.phase===p.phase);
      const key=p.delivered!==null?'received':p.reason!==null?'lost':'pending';
      group.sent++;
      group[key]++;
      group.fragments+=p.parts;
      totals.sent++;
      totals[key]++;
      totals.fragments+=p.parts;
    }

    // Resolve each window only after late timeouts and deliveries have been attributed to SENDs.
    for (const [i,w] of intervals.entries()) {
      w.confirmed=w.routeMs!==null && w.until-w.t-w.routeMs>=period;
      const end=starts[i+1]??packets.length;
      for (let j=starts[i];j<end;j++) {
        const p=packets[j];
        if (p.reason!==null) w.firstFailed??=p.sent;
        if (w.firstFailed!==null && p.delivered!==null &&
            (w.firstDelivered===null || p.delivered<w.firstDelivered)) w.firstDelivered=p.delivered;
      }
      if (w.firstDelivered!==null) w.outageMs=w.firstDelivered-w.firstFailed;
    }
    return {...totals,packets,phases,routes,intervals};
  }

  function packetCsv(metrics) {
    const rows=[['原报序号','发送阶段','发送_ms','完整交付_ms','时延_ms','结果','生成片数',
      '首片逐跳发送路径','失败原因','ICMP 类型及代码','事件编号']];
    for (const p of metrics.packets) {
      const delivered=p.delivered!==null;
      rows.push([p.seq,phaseNames[p.phase],p.sent,p.delivered,delivered?p.delivered-p.sent:null,
        delivered?'已交付':p.reason!==null?'已丢失':'待决',p.parts,p.path.join(' → '),p.reason,
        p.icmp?'ICMP '+p.icmp:null,p.events.join(' ')]);
    }
    function cell(value) {
      let text=String(value??'');
      if (typeof value==='string' && /^\s*[=+\-@]/.test(text)) text="'"+text;
      return '"'+text.replaceAll('"','""')+'"';
    }
    return '\ufeff'+rows.map(row=>row.map(cell).join(',')).join('\r\n')+'\r\n';
  }

  Object.assign(C,{analyzeRun,packetCsv});
})();
