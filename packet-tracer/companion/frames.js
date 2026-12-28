'use strict';
// Offline synthetic packets only. No traffic is captured or transmitted.
(function (root,factory) {
  if (typeof module==='object' && module.exports) module.exports=factory();
  else if (typeof define==='function' && define.amd) define([],factory);
  else root.CampusFrames=factory();
})(typeof window!=='undefined'?window:globalThis,function () {
  const notice='离线合成的 IPv4 数据报，非 Packet Tracer 或真实网络抓包。';
  const HEADER=20, DF=0x4000, MF=0x2000, OFFSET=0x1fff;
  const view=b=>new DataView(b.buffer,b.byteOffset,b.byteLength);
  function integer(name,value,min,max) {
    if (!Number.isInteger(value) || value<min || value>max) {
      throw new RangeError(name+' 需要 '+min+' 到 '+max+' 的整数');
    }
  }
  function address(text) {
    const parts=typeof text==='string'?text.split('.'):[];
    if (parts.length!==4 || parts.some(v=>!/^(0|[1-9]\d{0,2})$/.test(v) || +v>255)) {
      throw new TypeError('IPv4 地址应为四段十进制数，每段 0 到 255');
    }
    return Uint8Array.from(parts,Number);
  }
  function checksum(bytes) {
    let sum=0;
    for (let i=0;i<bytes.length;i+=2) sum+=(bytes[i]<<8)+(bytes[i+1]||0);
    while (sum>0xffff) sum=(sum&0xffff)+(sum>>>16);
    return sum^0xffff;
  }
  function echo(size) {
    const icmp=new Uint8Array(size), d=view(icmp);
    icmp[0]=8;
    d.setUint16(4,1); d.setUint16(6,1);
    // A classic PCAP has no comment field. Label the generated payload itself.
    const label='CampusFrames SYNTHETIC ICMP ';
    for (let i=8;i<size;i++) {
      const col=(i-8)%64;
      icmp[i]=col<label.length ? label.charCodeAt(col) : (i*37+(i>>>6))&255;
    }
    d.setUint16(2,checksum(icmp));
    return icmp;
  }
  function packet(header,payload,flags) {
    const bytes=new Uint8Array(HEADER+payload.length), d=view(bytes);
    bytes.set(header); bytes.set(payload,HEADER);
    d.setUint16(2,bytes.length); d.setUint16(6,flags);
    d.setUint16(10,0);
    const sum=checksum(bytes.subarray(0,HEADER));
    d.setUint16(10,sum);
    return {bytes,total:bytes.length,offset:flags&OFFSET,mf:!!(flags&MF),checksum:sum};
  }
  function create({total=1500,mtu=620,src='192.168.10.10',dst='192.168.20.10',
    id=13,ttl=126,df=false}={}) {
    integer('IPv4 总长',total,28,65535);
    integer('MTU',mtu,68,65535);
    integer('标识',id,0,65535);
    integer('出口 TTL',ttl,1,255);
    if (typeof df!=='boolean') throw new TypeError('DF 必须使用布尔值');
    const header=new Uint8Array(HEADER), d=view(header);
    header[0]=0x45; header[8]=ttl; header[9]=1;
    d.setUint16(4,id);
    header.set(address(src),12); header.set(address(dst),16);
    // TTL is the chosen egress value for both the pre-split template and all output pieces.
    const data=echo(total-HEADER), original=packet(header,data,df?DF:0).bytes;
    const blocked=df && total>mtu, fragments=[];
    if (!blocked) {
      const capacity=mtu-HEADER, block=Math.floor(capacity/8)*8;
      let start=0;
      while (start<data.length) {
        const more=data.length-start>capacity;
        const end=more?start+block:data.length;
        fragments.push(packet(header,data.subarray(start,end),(df?DF:0)|(more?MF:0)|(start/8)));
        start=end;
      }
    }
    return {original,fragments,blocked};
  }

  function validIPv4(bytes) {
    if (!(bytes instanceof Uint8Array) || bytes.length<HEADER || bytes.length>65535) return false;
    const ihl=(bytes[0]&15)*4;
    return (bytes[0]>>>4)===4 && ihl>=HEADER && ihl<=bytes.length && view(bytes).getUint16(2)===bytes.length &&
      checksum(bytes.subarray(0,ihl))===0;
  }
  // Verify bytes independently of order. Refuse gaps, overlaps and inconsistent metadata.
  function verify(fragments,original) {
    if (!Array.isArray(fragments) || !fragments.length || !validIPv4(original) ||
      original[0]!==0x45 || original[9]!==1 || original.length<28 ||
      original[20]!==8 || original[21]!==0 || checksum(original.subarray(HEADER))!==0) return false;
    const ref=view(original), baseFlags=ref.getUint16(6);
    if ((baseFlags&~DF) || (baseFlags&DF && fragments.length!==1)) return false;
    const pieces=[];
    for (const f of fragments) {
      const bytes=f instanceof Uint8Array?f:f?.bytes;
      if (!validIPv4(bytes) || bytes.length===HEADER) return false;
      const d=view(bytes), flags=d.getUint16(6), offset=flags&OFFSET, mf=!!(flags&MF);
      if ((flags&0xc000)!==baseFlags || (mf && (bytes.length-HEADER)%8)) return false;
      if (d.getUint16(0)!==ref.getUint16(0) || d.getUint16(4)!==ref.getUint16(4) ||
        d.getUint16(8)!==ref.getUint16(8) || d.getUint32(12)!==ref.getUint32(12) ||
        d.getUint32(16)!==ref.getUint32(16)) return false;
      if (!(f instanceof Uint8Array) && (f.total!==bytes.length || f.mf!==mf ||
        f.offset!==offset || f.checksum!==d.getUint16(10))) return false;
      pieces.push({start:offset*8,mf,payload:bytes.subarray(HEADER)});
    }
    pieces.sort((a,b)=>a.start-b.start);
    const result=new Uint8Array(original.length-HEADER);
    let cursor=0;
    for (const p of pieces) {
      const end=cursor+p.payload.length;
      if (p.start!==cursor || end>result.length || p.mf!==(end<result.length)) return false;
      result.set(p.payload,cursor);
      cursor=end;
    }
    return cursor===result.length && checksum(result)===0 && result.every((v,i)=>v===original[i+HEADER]);
  }

  // Classic PCAP 2.4, little-endian, LINKTYPE_RAW (101). Synthetic time starts at zero.
  function pcap(packets) {
    if (!Array.isArray(packets) || !packets.every(validIPv4)) throw new TypeError('PCAP 需要完整且首部有效的 IPv4 字节数组');
    const bytes=new Uint8Array(packets.reduce((n,b)=>n+16+b.length,24)), d=view(bytes);
    d.setUint32(0,0xa1b2c3d4,true);
    d.setUint16(4,2,true); d.setUint16(6,4,true);
    d.setUint32(16,65535,true); d.setUint32(20,101,true);
    let pos=24;
    for (const [i,b] of packets.entries()) {
      d.setUint32(pos,Math.floor(i/1000),true);
      d.setUint32(pos+4,(i%1000)*1000,true);
      d.setUint32(pos+8,b.length,true); d.setUint32(pos+12,b.length,true);
      bytes.set(b,pos+16);
      pos+=16+b.length;
    }
    return bytes;
  }
  return Object.freeze({create,verify,pcap,notice});
});
