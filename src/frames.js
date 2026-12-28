'use strict';
(() => {
  const C=globalThis.Campus;
  const {fmt,escape,table,code,note}=C.UI;

  function metric(label,value) {
    return '<div><small>'+label+'</small><b>'+value+'</b></div>';
  }
  function frameView(e,bad) {
    const serial=e.medium==='p2p', ip=e.header;
    const layer=serial?'PPP':'Ethernet II';
    let html='<div class="message-brief"><b>'+layer+'　'+e.from+'.'+e.out+' → '+e.to+'.'+e.into+'</b>'+
      '<span>'+fmt(e.t)+'　事件 #'+e.n+'</span></div>';
    if (serial) {
      html+='<div class="frame-summary">'+metric('IP 长度',e.bytes+' B')+metric('封装开销','8 B')+
        metric('转义增加',e.frameEscapes+' B')+metric('链路帧长',e.frameBytes+' B')+'</div>';
      html+='<p class="frame-equation">'+e.bytes+' + 8 + '+e.frameEscapes+' = '+e.frameBytes+' B</p>'+
        '<p>首尾标志各 1 B，地址和控制各 1 B，协议与 FCS 各 2 B。IP 的出口 MTU 检查不包含这些字节。</p>'+
        '<div class="frame-format" aria-label="PPP 逻辑帧">'+
        ['7E','FF','03','00 21','IPv4 · '+e.bytes+' B',e.frameFcs.slice(2)+' '+e.frameFcs.slice(0,2),'7E']
          .map((text,i)=>'<div><small>'+['标志','地址','控制','协议','信息','FCS','标志'][i]+'</small>'+
            '<code>'+text+'</code></div>').join('')+'</div>'+
        '<p>发送前帧体中 7E 替换成 7D 5E，7D 替换成 7D 5D。FCS 为 0x'+e.frameFcs+'，低字节先发。</p>'+
        '<h3>线上字节 · 前 16 B 与后 8 B</h3>'+code(e.frameHead+' … '+e.frameTail);
      if (bad?.receivedHead) {
        const before=e.frameHead.split(' '), after=bad.receivedHead.split(' ');
        const i=before.findIndex((value,index)=>after[index]!==value);
        html+='<h3>接收时的帧头</h3><div class="code">'+after.map((v,j)=>j===i?'<mark>'+v+'</mark>':v).join(' ')+'</div>'+
          note((i>=0?'线上偏移 '+i+' 的字节由 '+before[i]+' 变为 '+after[i]+'。':'')+
            e.to+' 入口检测到'+escape(bad.message)+'，在交给 IP 层之前已丢弃。','bad');
      }
    } else {
      const payload=ip?.len??(e.proto==='ARP'?28:e.bytes-18);
      const padding=Math.max(0,e.bytes-18-payload);
      html+='<div class="frame-summary">'+metric('帧头','14 B')+metric(e.proto==='ARP'?'ARP 长度':'IP 长度',payload+' B')+
        metric('填充与 FCS',padding+' + 4 B')+metric('链路帧长',e.bytes+' B')+'</div>'+
        table(['目的 MAC','源 MAC','类型','FCS'],[[e.dmac,e.smac,'0x'+e.ethertype,'0x'+e.fcs]])+
        '<p>以太网帧从目的 MAC 开始，类型字段为 '+(e.proto==='ARP'?'ARP':'IPv4')+
          '。FCS 校验覆盖帧头、载荷和必要填充，不含前导码。</p>';
      if (e.arp) html+=note((e.arp.op===1?'解析请求':'地址应答')+'　'+e.arp.spa+' → '+e.arp.tpa+'。');
    }
    if (ip) {
      html+='<p class="frame-foot">'+ip.src+' → '+ip.dst+'　TTL '+ip.ttl+'　标识 0x'+C.hex(ip.id)+
        '　偏移 '+ip.off+'　MF '+Number(ip.mf)+'</p>';
    }
    return html;
  }

  // The browser inspects a trace and never synthesizes a second network packet.
  function view(row,n) {
    const list=row.hops;
    if (!list.length) return note('首个业务帧尚未发出。');
    const split=row.events.find(e=>e.kind==='SPLIT');
    const drops=row.events.filter(e=>e.kind==='WIRE_DROP' && e.receivedHead);
    const tx=list.find(e=>e.n===n) || list.find(e=>e.n===drops[0]?.tx) ||
      list.find(e=>e.from===split?.node) || list.find(e=>e.medium==='p2p') || list[0];
    const bad=drops.find(e=>e.tx===tx.n);
    const i=list.indexOf(tx);
    const options=list.map(e=>'<option value="'+e.n+'"'+(e===tx?' selected':'')+'>#'+e.n+'　'+e.from+' → '+e.to+
      '　'+e.header.len+' B'+(e.header.off || e.header.mf?'　偏移 '+e.header.off:'')+'</option>').join('');
    const buttons='<button class="compact" data-frame="'+(list[i-1]?.n??'')+'"'+(i===0?' disabled':'')+'>上一帧</button>'+
      '<button class="compact" data-frame="'+(list[i+1]?.n??'')+'"'+(i===list.length-1?' disabled':'')+'>下一帧</button>';
    let html='<div class="between frame-selector"><select id="frameChoice" aria-label="链路帧">'+options+'</select>'+
      '<div class="group">'+buttons+'<button class="compact" data-trace>逐跳记录</button></div></div>';
    html+=frameView(tx,bad);
    html+='<h3>业务发送记录　'+list.length+' 帧</h3><div class="frame-log">'+
      table(['链路','协议','IP 总长','偏移','帧长','FCS'],list.map(e=>[
        '<button data-frame="'+e.n+'" aria-pressed="'+(e===tx)+'">'+e.from+' → '+e.to+'</button>',
        e.medium==='p2p'?'PPP':'Ethernet II',e.header.len+' B',e.header.off,(e.frameBytes??e.bytes)+' B',
        '0x'+(e.frameFcs??e.fcs)]))+'</div>';
    return html;
  }
  C.Frames={view,frameView};
})();
