'use strict';
(() => {
  const C=globalThis.Campus;
  const {fmt,opt,table,escape,code,note}=C.UI;
  const origin='192.168.10.0/24';
  const via=r=>!r?'无表项':r.metric===16?'不可达':r.peer||'直连';
  const state=r=>r?via(r)+' · '+r.metric:'无表项';
  const matches=(r,prefix)=>r.net+'/'+r.bits===prefix;

  // Only decisions that the router has already taken appear in the timeline.
  function history(lab,router,prefix) {
    const events=lab.log.filter(e=>e.node===router && e.prefix===prefix && (e.kind==='ROUTE'||e.kind==='GC'));
    const initial=events.filter(e=>e.t<0).at(-1);
    const direct=lab.nodes[router].table().find(r=>r.prefix===prefix && r.source==='直连');
    const series=[];
    if (direct || initial?.next) series.push({t:0,route:direct||initial.next,reason:direct?'本机直连':'预热完成'});
    for (const e of events) {
      if (e.t>=0) series.push({t:e.t,route:e.next,reason:e.reason||'移除失效表项'});
    }
    return series;
  }

  function view(lab,idx,router='R1',prefix=C.DEST) {
    const names=Object.keys(lab.nodes).filter(n=>lab.nodes[n].routes);
    const records=lab.log.filter(e=>e.kind==='RIP_RX' && e.node===router).reverse();
    const related=records.filter(e=>e.entries.some(r=>matches(r,prefix)));
    const chosen=records.find(e=>e.n===idx) ||
      related.find(e=>e.decisions.some(d=>d.prefix===prefix && d.changed && d.next.metric<16)) || related[0] || records[0];
    const exit=prefix===C.DEST?'R4':'R1';
    const changes=history(lab,router,prefix);
    let html='<div class="between rip-controls"><h2>路由变化</h2><div class="group">'+
      '<select id="ripRouter" aria-label="接收路由器">'+names.map(n=>opt(n,n,n===router)).join('')+'</select>'+
      '<select id="ripPrefix" aria-label="查看的目的网段">'+[C.DEST,origin].map(p=>opt(p,p,p===prefix)).join('')+'</select></div></div>';
    html+=table(['时刻','下一跳','距 '+exit,'本地度量'],changes.map(({t,route:r})=>[fmt(t),via(r),
      !r||r.metric===16?'—':(r.metric-1)+' 跳',r?.metric??'—']));
    if (!chosen) return html+note('这台路由器尚未收到 RIP 通告。');
    const decisions=chosen.decisions;
    const focus=decisions.find(d=>d.prefix===prefix);
    html+='<div class="between rip-controls"><select id="ripChoice" aria-label="查看历史 RIP 响应">'+
      records.map(e=>opt(fmt(e.t)+'　'+e.peer+' → '+router+'　#'+e.n,e.n,e===chosen)).join('')+'</select>'+
      '<button class="compact" data-ripdetail="'+chosen.n+'">报文字节与决策 ↗</button></div>';
    html+=table(['通告前缀','通告','候选','处理结果'],decisions.map(d=>[
      d.prefix,d.reported,d.candidate,state(d.next)]));
    html+=note(focus?focus.reason:'该通告未包含所选前缀。打开报文查看本次处理的路由项。');
    return html+'<p>入链路代价为 1，上限 16 表示不可达。负时间属于预热阶段。</p>';
  }

  function message(lab,e) {
    const tx=e.tx==null?null:lab.log[e.tx];
    const dgram=e.hex.split(' ');
    const header=dgram.slice(0,4).join(' ');
    let html='<div class="message-brief"><b>'+e.peer+' → '+e.node+'</b><span>'+
      (tx?tx.reason+'通告　'+fmt(tx.t)+' 发出　':'')+fmt(e.t)+' 收到</span></div>'+
      '<p>'+e.src+' → '+e.dst+'　UDP 520　IPv4 标识 0x'+C.hex(e.id)+'</p>'+
      '<h3>RIPv2 响应　'+dgram.length+' B</h3>'+code(header+'　　命令 2，版本 2，保留位 0');
    for (const [i,d] of e.decisions.entries()) {
      const item=dgram.slice(4+i*20,24+i*20);
      const fields=[[0,2],[2,4],[4,8],[8,12],[12,16],[16,20]].map(([a,b])=>item.slice(a,b).join(' '));
      html+='<section class="decision-card"><div class="between"><h3>'+d.prefix+'</h3>'+
        '<span class="pill '+(d.changed?'alt':'')+'">'+(d.changed?'表项变化':'保留原路')+'</span></div>'+
        '<div class="rip-fields">'+fields.map((hex,j)=>'<div><small>'+
          ['地址族','标记','网络号','掩码','下一跳','度量'][j]+'</small><code>'+hex+'</code></div>').join('')+'</div>'+
        '<div class="decision-line"><span>原路由<b>'+state(d.prev)+'</b></span>'+
        '<span>候选度量<b>min(16, '+d.reported+' + 1) = '+d.candidate+'</b></span>'+
        '<span>处理后<b>'+state(d.next)+'</b></span></div><p>'+escape(d.reason)+'</p></section>';
    }
    html+=note('相邻路由器通告的是自己到目的网段的度量。下一跳字段为 0 时，接收方采用发送方的地址。'+
      (tx?'是否为毒性逆转由仿真发送端记录佐证，接收端选路只使用报文字段和本地表。':''));
    return html;
  }
  C.Control={history,view,message};
})();
