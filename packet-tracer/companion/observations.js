'use strict';
// Read only the CLI text and measurements supplied by the operator.
(function (root,factory) {
  if (typeof module==='object' && module.exports) module.exports=factory();
  else if (typeof define==='function' && define.amd) define([],factory);
  else root.PTObservations=factory();
})(typeof window!=='undefined'?window:globalThis,function () {
  const target=/^R\*?\s+192\.168\.20\.0(?:\/24|\s+255\.255\.255\.0)?(?=\s|\[|$)/i;
  const path=/^\[\s*(\d{1,3})\s*\/\s*(\d{1,2})\s*\]\s+via\s+((?:\d{1,3}\.){3}\d{1,3})(?:\s*,\s*(.*))?$/i;
  const port=/^[a-z][a-z-]*\s*\d+(?:[\/.:]\d+)*$/i;

  function parseRoute(text) {
    const lines=String(text??'').replace(/\x1b\[[0-9;?]*[a-z]/gi,'')
      .replace(/--\s*More\s*--/gi,'').replace(/\x08/g,'').split(/\r\n?|\n/);
    const entries=new Map(),matched=[];
    let header='',leg='';
    function commit() {
      const fields=path.exec(leg);
      const raw=leg;
      leg='';
      if (!fields) return;
      const distance=Number(fields[1]),hops=Number(fields[2]),nextHop=fields[3];
      if (distance<1 || distance>=255 || hops<1 || hops>=16 ||
          nextHop.split('.').some(o=>+o>255 || String(+o)!==o)) return;
      const parts=(fields[4]||'').split(',').map(s=>s.trim());
      const iface=parts.find(s=>port.test(s))??null;
      entries.set(nextHop+'|'+(iface||'').toLowerCase(),{nextHop,distance,hops,iface});
      matched.push(header+' '+raw);
    }
    for (const source of lines) {
      const line=source.trim();
      if (!line) continue;
      // A new command starts another snapshot, not another equal-cost next hop.
      if (/^(?:[\w.-]+[>#]\s*)?sh(?:o(?:w)?)?\s+ip\s+ro(?:u(?:t(?:e)?)?)?(?:\s+rip)?\s*$/i.test(line)) {
        header=''; leg=''; entries.clear(); matched.length=0;
        continue;
      }
      const prefix=target.exec(line);
      if (prefix) {
        commit();
        header=prefix[0];
        leg=line.slice(header.length).trim();
      } else if (header && line.startsWith('[')) {
        commit();
        leg=line;
      } else if (header && leg && (leg.endsWith(',') || /^\[.*\]$/i.test(leg)) &&
                 (/^via\s+/i.test(line) || /^\d+[:dhw]/i.test(line) || port.test(line))) {
        leg+=' '+line;
      } else {
        commit();
        header='';
      }
    }
    commit();
    const routes=[...entries.values()];
    const hop=routes[0]?.nextHop;
    const kind=!routes.length?'none':routes.length>1?'multiple':
      hop==='10.0.14.2'?'primary':hop==='10.0.12.2'?'backup':'other';
    return {kind,routes,raw:matched.join('\n')};
  }

  const labels={time:'仿真时刻',sent:'发送数',received:'收到数',fragments:'生成分片数',
    outageStart:'中断开始时刻',recovery:'业务恢复时刻',routeStart:'路由计时起点',routeStable:'路由稳定时刻'};
  const counters=['sent','received','fragments'];

  function readNumber(value,key,errors) {
    if (value==null || (typeof value==='string' && !value.trim())) return null;
    const n=typeof value==='number'?value:
      typeof value==='string' && /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim())?Number(value):NaN;
    const count=counters.includes(key);
    if (!Number.isFinite(n) || n<0 || (count && !Number.isSafeInteger(n))) {
      errors.push(labels[key]+(count?'需为非负安全整数':'需为非负秒数'));
      return null;
    }
    return n;
  }

  function elapsed(start,end,title,errors) {
    if (start===null || end===null) return null;
    if (end<start) {
      errors.push(title+'的结束时刻早于起点');
      return null;
    }
    // Subtract integer ticks where possible so decimal seconds stay legible in CSV.
    const places=n=>(String(n).split('.')[1]||'').length;
    const scale=10**Math.max(places(start),places(end));
    if (end*scale<=Number.MAX_SAFE_INTEGER && !/[eE]/.test(String(start)+String(end))) {
      return (Math.round(end*scale)-Math.round(start*scale))/scale;
    }
    return end-start;
  }

  function summarize(input) {
    if (!Array.isArray(input)) throw new TypeError('实验记录需要数组');
    const errors=[];
    const rows=input.map((item,index)=>{
      const row={stage:String(item?.stage??'').trim(),errors:[]};
      for (const key of Object.keys(labels)) row[key]=readNumber(item?.[key],key,row.errors);
      row.lost=null;
      if (row.sent!==null && row.received!==null) {
        if (row.received>row.sent) row.errors.push('收到数不能大于发送数');
        else row.lost=row.sent-row.received;
      }
      row.lossRate=row.lost!==null && row.sent>0?row.lost/row.sent:null;
      row.outageSeconds=elapsed(row.outageStart,row.recovery,'中断计时',row.errors);
      row.convergenceSeconds=elapsed(row.routeStart,row.routeStable,'路由计时',row.errors);
      for (const error of row.errors) errors.push('第 '+(index+1)+' 行，'+error);
      return row;
    });
    // Never silently count an empty measurement as zero or average percentages.
    const totals={};
    for (const key of [...counters,'lost']) {
      const complete=rows.length>0 && rows.every(r=>r[key]!==null);
      const sum=complete?rows.reduce((n,r)=>n+r[key],0):null;
      totals[key]=Number.isSafeInteger(sum)?sum:null;
      if (complete && totals[key]===null) errors.push((labels[key]||'丢失数')+'合计过大');
    }
    totals.lossRate=totals.sent>0 && totals.lost!==null && totals.received!==null?
      totals.lost/totals.sent:null;
    return {rows,totals,errors};
  }

  function csv(input) {
    const {rows,totals}=summarize(input);
    const columns=['阶段','仿真时刻_s','发送原报','收到原报','丢失原报','丢包率_%','生成分片数',
      '中断开始_s','业务恢复_s','中断时长_s','路由计时起点_s','路由稳定_s','路由收敛耗时_s','校验提示'];
    const values=r=>[r.stage,r.time,r.sent,r.received,r.lost,
      r.lossRate===null?null:Number((100*r.lossRate).toFixed(6)),r.fragments,
      r.outageStart,r.recovery,r.outageSeconds,r.routeStart,r.routeStable,r.convergenceSeconds,
      r.errors?.join('，')];
    function cell(value) {
      let s=String(value??'');
      if (typeof value==='string' && /^\s*[=+\-@]/.test(s)) s="'"+s;
      return '"'+s.replaceAll('"','""')+'"';
    }
    const records=[columns,...rows.map(values)];
    if (rows.length) records.push(values({stage:'合计',...totals}));
    return '\ufeff'+records.map(r=>r.map(cell).join(',')).join('\r\n')+'\r\n';
  }
  return Object.freeze({parseRoute,summarize,csv});
});
