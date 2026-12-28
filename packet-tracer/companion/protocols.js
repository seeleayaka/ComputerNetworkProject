'use strict';
(function () {
  const $=id=>document.getElementById(id);
  const hex=n=>'0x'+n.toString(16).toUpperCase().padStart(4,'0');
  const group=values=>values.map(([label,num])=>'<div><small>'+label+'</small><code>'+num+'</code></div>').join('');
  const form=$('subnet-form');
  function decide() {
    const output=$('arp');
    let r;
    try {
      const values=Object.fromEntries(new FormData(form));
      r=window.PTSubnet.decide({...values,prefix:Number(values.prefix)});
    } catch (err) {
      $('decisions').replaceChildren();
      output.className='warn';
      output.textContent=err.message;
      return;
    }
    const cut=r.prefix+Math.floor((r.prefix-1)/8);
    const addresses=[['源地址',r.src],['目的地址',r.dst],['源掩码 /'+r.prefix,r.mask],['源地址 AND 掩码',r.srcNet],['目的地址 AND 掩码',r.dstNet]];
    $('decisions').innerHTML=addresses.map(([title,ip])=>{
      const bits=window.PTSubnet.bits(ip);
      return '<tr><th>'+title+'</th><td>'+ip+'</td><td><b class="ok">'+bits.slice(0,cut)+'</b>'+bits.slice(cut)+'</td></tr>';
    }).join('');
    const wrong=r.src==='192.168.10.10'&&r.dst==='192.168.20.10'&&r.local;
    output.className=wrong||r.warning?'warn':'math';
    output.textContent=r.warning||(wrong?
      '掩码过宽，PC-A 误把图书馆的 PC-B 当成邻居，会直接 ARP 查询 '+r.arpTarget+'。两台主机实际处在不同广播域，普通 ARP 广播不会穿过路由器。代理 ARP 可能掩盖错误，应恢复 /24。':
      (r.local?'网络号相同，若 ARP 缓存未命中，直接查询目标 '+r.arpTarget+' 的 MAC。':
        '网络号不同，若 ARP 缓存未命中，查询网关 '+r.arpTarget+' 的 MAC。以太网帧发给网关，IP 目的地址仍为 '+r.dst+'。'));
  }
  form.onsubmit=e=>e.preventDefault();
  form.oninput=decide;
  [...$('subnet-presets').children].forEach((btn,i)=>btn.onclick=()=>{
    form.reset();
    if (i===1) form.elements.namedItem('dst').value='192.168.10.100';
    if (i===2) form.elements.namedItem('prefix').value='16';
    decide();
  });

  const rip=window.PTRip;
  const explanations=[
    'Response 中的 192.168.20.0/24 度量为 16，R1 正向 R2 宣告图书馆网段不可达。16 在 RIP 中表示无穷大。',
    'R2 向 R1 通告图书馆网段，给出的度量为 3。按本版 Packet Tracer 的显示，R1 稳定后显示 [120/3]。120 是管理距离，3 是 RIP 跳数。',
    '命令 1 是 Request。唯一一项地址族为 0，度量为 16，表示请求完整路由表。这里的 16 没有宣告某个校园网段故障。',
    '命令 2 是 Response。R4 通告 192.168.20.0/24 的度量为 1。对相同前缀的可用 RIP 路由，1 跳优于 3 跳。'
  ];
  function showRip(i) {
    const p=rip[i],count=p.entries.length;
    [...$('rip-options').children].forEach((btn,n)=>{
      btn.classList.toggle('chosen',n===i);
      btn.setAttribute('aria-pressed',String(n===i));
    });
    $('rip-time').textContent=(p.phase==='down'?'断链':'恢复')+' '+(p.ms/1000).toFixed(3)+' s　'+p.from+' → '+p.to;
    $('rip-summary').innerHTML=group([['IPv4 ID',p.id],['源地址',p.src],['组播目的',p.dst],['UDP 端口',p.sport+' → '+p.dport],
      ['命令 · 8 位',p.cmd===1?'1 · Request':'2 · Response'],['版本 · 8 位',p.version],['保留 · 16 位','0']]);
    $('rip-items').innerHTML=p.entries.map(row=>'<tr class="'+(row[2]==='192.168.20.0'||count===1?'focus-route':'')+'">'+
      row.map(v=>'<td>'+v+'</td>').join('')+'</tr>').join('');
    $('rip-detail').textContent=explanations[i];
    $('rip-length').textContent='RIP 首部 4 B，每项 20 B（2 + 2 + 4 + 4 + 4 + 4）。IP 总长 = 20 + 8 + 4 + '+count+' × 20 = '+p.tl+' B。参考本次 Inbound PDU Details。';
  }
  $('rip-options').innerHTML=['通告不可达','收到三跳','请求全表','收到一跳'].map(s=>'<button class="btn minor compact">'+s+'</button>').join('');
  [...$('rip-options').children].forEach((b,i)=>b.onclick=()=>showRip(i));
  decide();
  showRip(1);

  let basis=null,report=null;
  const words=['版本、IHL、DSCP/ECN','总长','标识','标志与片偏移','TTL 与协议','校验和置零','源 IP 高 16 位','源 IP 低 16 位','目的 IP 高 16 位','目的 IP 低 16 位'];
  function showWord(idx) {
    const i=Math.max(0,Math.min(idx,report.steps.length-1));
    const step=report.steps[i];
    $('sum-index').value=i;
    $('sum-prev').disabled=i===0;
    $('sum-next').disabled=i+1===report.steps.length;
    $('sum-values').innerHTML=group([['第 '+(i+1)+' 个字',words[i]],['前次和',hex(step.before)],['加数',hex(step.word)],
      ['相加',hex(step.sum)],['进位',step.carry],['回加后',hex(step.after)]]);
    $('sum-work').textContent=hex(step.before)+' + '+hex(step.word)+' = '+hex(step.sum)+'。低 16 位 '+hex(step.sum&65535)+' 加上进位 '+step.carry+
      '，得到 '+hex(step.after)+'。'+(i===report.steps.length-1?'最后取反，校验和为 '+hex(report.computed)+'。':'');
    $('sum-rows').innerHTML=report.steps.map((v,n)=>'<tr class="'+(n===i?'focus-route':'')+'">'+
      [n+1,words[n],hex(v.before),hex(v.word),hex(v.sum),v.carry,hex(v.after)].map(x=>'<td>'+x+'</td>').join('')+'</tr>').join('');
  }
  function evaluate(changed) {
    report=window.PTChecksum.run(basis,changed?{ttl:basis[8]-1}:{});
    const result=$('sum-results');
    result.className=report.valid?'math':'warn';
    result.textContent='TTL '+report.ttl+'　·　原校验和 '+hex(report.original)+'　·　重算 '+hex(report.computed)+
      (report.valid?'　·　首部校验通过。':'　·　原值已失效，路由器转发时应更新校验和。');
    $('subtract-ttl').disabled=basis[8]<=1||changed;
    $('subtract-ttl').title=basis[8]<=1?'TTL 已为 1，下一跳不能继续转发':'';
    $('sum-reset').disabled=!changed;
    showWord(4);
  }
  window.PTInspectHeader=bytes=>{
    basis=bytes;
    $('checksum-panel').hidden=!basis;
    if (basis) evaluate(false);
  };
  $('subtract-ttl').onclick=()=>evaluate(true);
  $('sum-reset').onclick=()=>evaluate(false);
  $('sum-prev').onclick=()=>showWord(+$('sum-index').value-1);
  $('sum-next').onclick=()=>showWord(+$('sum-index').value+1);
  $('sum-index').oninput=e=>showWord(+e.target.value);
})();
