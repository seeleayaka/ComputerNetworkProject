'use strict';
(() => {
  const C=globalThis.Campus;
  const hex=(n,width=4)=>'0x'+C.hex(n,width);
  const range=(a,b)=>a===b?String(a):a+'–'+b;
  function bytesOf(text) {
    C.check(typeof text==='string' && /^(?:[\da-f]{2} ){19}[\da-f]{2}$/i.test(text),'需要 20 字节 IPv4 首部');
    const bytes=Uint8Array.from(text.split(' '),v=>parseInt(v,16));
    C.check(bytes[0]===0x45,'仅支持无选项 IPv4');
    return bytes;
  }

  // Decode the displayed copy, including deliberately invalid checksum states.
  function read(bytes) {
    const d=C.view(bytes), word=d.getUint16(6), ihl=bytes[0]&15;
    const len=d.getUint16(2), id=d.getUint16(4), ttl=bytes[8], proto=bytes[9];
    const df=(word>>>14)&1, mf=(word>>>13)&1, off=word&0x1fff;
    const start=off*8, size=len-ihl*4, sum=d.getUint16(10);
    const src=C.ip(d.getUint32(12)),dst=C.ip(d.getUint32(16));
    const label=({1:'ICMP',6:'TCP',17:'UDP'})[proto]||'其他';
    const trace=[], blank=bytes.slice();
    blank[10]=blank[11]=0;
    const expected=C.checksum(blank,trace), folded=C.checksum(bytes)^0xffff;
    const fields=[];
    function add(key,name,bit,width,value,explain) {
      fields.push({key,name,bit,width,value,explain,first:bit>>>3,last:(bit+width-1)>>>3});
    }
    add('version','版本',0,4,bytes[0]>>>4,'首字节 0x45 的高 4 位为 0100，表示 IPv4。');
    add('ihl','IHL',4,4,ihl,'首字节低 4 位为 0101。首部长度为 '+ihl+' × 4 = '+ihl*4+' B，不含选项。');
    add('tos','服务字段',8,8,hex(bytes[1],2),'高 6 位 DSCP = '+(bytes[1]>>>2)+'，低 2 位 ECN = '+(bytes[1]&3)+'。');
    add('len','总长度',16,16,len+' B','含首部与本片载荷。载荷长度为 '+len+' − '+ihl*4+' = '+size+' B。');
    add('id','标识',32,16,hex(id),'十进制值为 '+id+'。目的端用源地址、目的地址、协议和标识定位同一组分片。');
    add('flags','标志',48,3,(word>>>13).toString(2).padStart(3,'0'),
      '从高到低为保留位 '+(word>>>15)+'、DF = '+df+'（'+(df?'禁止':'允许')+'分片）、MF = '+mf+
      '（'+(mf?'后面还有分片':off?'这是末片':'未分片')+'）。');
    add('off','片偏移',51,13,off,hex(word)+' &amp; 0x1FFF = '+off+'。起点为 '+off+' × 8 = '+start+
      ' B，覆盖原始载荷区间 ['+start+', '+(start+size)+')。');
    add('ttl','TTL',64,8,ttl,'每经一台路由器减 1，交换机不减。'+
      (ttl>1?'下一跳转发时变为 '+(ttl-1)+'，需更新首部校验和。':'TTL 已不足以继续转发，路由器应丢弃此包。'));
    add('proto','协议',72,8,proto+' · '+label,'协议号 '+proto+' 指示重组后将载荷交给'+
      (label==='其他'?'相应的上层协议。':' '+label+' 处理。'));
    add('sum','首部校验和',80,16,hex(sum),'仅校验首部。先把本字段清零，对十个 16 位字做反码求和，取反得到 '+hex(expected)+'。');
    add('src','源地址',96,32,src,'网络字节序 '+C.dump(bytes.subarray(12,16))+'。本实验逐跳转发时保留源 IP。');
    add('dst','目的地址',128,32,dst,'网络字节序 '+C.dump(bytes.subarray(16,20))+'。路由器按目的 IP 做最长前缀匹配。');
    return {fields,df,mf,off,ttl,sum,expected,folded,trace};
  }

  function explain(selected,byte,bytes) {
    const source=byte===null?'':'<div class="ip-bin">字节 '+byte+' · '+hex(bytes[byte],2)+' · '+
      bytes[byte].toString(2).padStart(8,'0')+'</div>';
    return source+selected.map(f=>'<p><b>'+f.name+'　'+f.value+'</b><span>位 '+range(f.bit,f.bit+f.width-1)+
      ' · 字节 '+range(f.first,f.last)+'</span><br>'+f.explain+'</p>').join('');
  }

  function verification(h,changed,open) {
    const valid=h.folded===0xffff;
    const rows=h.trace.map(t=>'<tr><td>'+range(t.offset,t.offset+1)+'</td><td>'+C.hex(t.word)+
      '</td><td>'+C.hex(t.raw,5)+'</td><td>'+C.hex(t.sum)+'</td></tr>').join('');
    return '<div class="ip-actions"><b>首部校验实验</b><span>仅改副本</span>'+
      '<button type="button" data-ip-act="ttl"'+(h.ttl?'':' disabled')+'>TTL − 1</button>'+
      '<button type="button" data-ip-act="sum"'+(valid?' disabled':'')+'>重算校验和</button>'+
      '<button type="button" data-ip-act="reset"'+(changed?'':' disabled')+'>还原</button></div>'+
      '<div class="ip-result'+(valid?'':' ip-invalid')+'" role="status"><b>'+(valid?'校验通过':'校验失败')+
      '</b>　字段 '+hex(h.sum)+'，应为 '+hex(h.expected)+'。含当前字段的折叠和为 '+hex(h.folded)+'。</div>'+
      '<details class="ip-trace"'+(open?' open':'')+'><summary>查看 10 个 16 位字的回卷求和</summary>'+
      '<p>字节 10、11 置零，按网络字节序相加。若出现第 17 位进位，将它加回低 16 位。</p>'+
      '<table><thead><tr><th>字节偏移</th><th>16 位字</th><th>相加结果</th><th>回卷后</th></tr></thead>'+
      '<tbody>'+rows+'</tbody></table><p>折叠和 '+hex(h.trace.at(-1).sum)+' 按位取反，得到 '+hex(h.expected)+'。</p></details>';
  }

  function content(original,bytes,field,byte,open) {
    const h=read(bytes), changed=!C.equal(bytes,original);
    const selected=h.fields.filter(f=>byte===null ? f.key===field : byte>=f.first && byte<=f.last);
    const marks=Array.from(bytes,(v,i)=>{
      const active=byte===null?selected.some(f=>i>=f.first && i<=f.last):byte===i;
      return '<button type="button" data-ip-byte="'+i+'" aria-pressed="'+active+'"'+
        (v===original[i]?'':' class="ip-edited"')+' aria-label="字节 '+i+'，'+hex(v,2)+'"><small>'+i+
        '</small>'+C.hex(v,2)+'</button>';
    }).join('');
    const cells=h.fields.map(f=>'<button type="button" data-ip-field="'+f.key+'" aria-pressed="'+selected.includes(f)+
      '" style="grid-column:span '+f.width+'"><span>'+f.name+'</span><b>'+f.value+'</b></button>').join('');
    return '<div class="ip-caption"><b>'+(changed?'试改副本':'原始首部')+' · 20 B</b><span>点击字节或字段查看对应关系</span></div>'+
      '<div class="ip-bytes" role="group" aria-label="首部十六进制字节，偏移从 0 起算">'+marks+'</div>'+
      '<div class="ip-caption"><b>每行 32 位</b><span>DF = '+h.df+'　MF = '+h.mf+'　片偏移 = '+h.off+'</span></div>'+
      '<div class="ip-scale" aria-hidden="true">'+[0,4,8,12,16,20,24,28].map(n=>'<span>'+n+'</span>').join('')+'<i>31</i></div>'+
      '<div class="ip-fields" role="group" aria-label="IPv4 首部字段布局">'+cells+'</div>'+
      '<div class="ip-explain" aria-live="polite">'+explain(selected,byte,bytes)+'</div>'+
      verification(h,changed,open);
  }

  function view(h) {
    const original=bytesOf(h.hex);
    const initial=(C.view(original).getUint16(6)&0x3fff)?'off':'sum';
    return '<section class="ip-panel" data-ip-source="'+C.dump(original)+'">'+
      content(original,original,initial,null,false)+'</section>';
  }

  function bind(root) {
    const panel=root.matches?.('.ip-panel')?root:root.querySelector('.ip-panel');
    if (!panel) return;
    const original=bytesOf(panel.dataset.ipSource), bytes=original.slice();
    panel.onclick=e=>{
      const button=e.target.closest('button');
      if (!button || button.disabled || !panel.contains(button)) return;
      const {ipByte,ipField,ipAct}=button.dataset;
      let field=ipField, byte=ipByte===undefined?null:Number(ipByte);
      if (ipAct==='ttl') {
        bytes[8]--;
        field='ttl';
      } else if (ipAct==='sum') {
        bytes[10]=bytes[11]=0;
        C.view(bytes).setUint16(10,C.checksum(bytes));
        field='sum';
      } else if (ipAct==='reset') {
        bytes.set(original);
        field='sum';
      }
      const open=panel.querySelector('.ip-trace').open;
      const selector=ipAct?'[data-ip-act="'+ipAct+'"]':byte===null?'[data-ip-field="'+field+'"]':'[data-ip-byte="'+byte+'"]';
      panel.innerHTML=content(original,bytes,field,byte,open);
      const target=panel.querySelector(selector);
      const next=target.disabled?panel.querySelector('[data-ip-act]:enabled'):target;
      next?.focus({preventScroll:true});
    };
  }
  C.Header={view,bind};
})();
