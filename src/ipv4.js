'use strict';
(() => {
  const C = globalThis.Campus;
  const { check, checksum, addr, ip, view, equal, join } = C;

  function pack({src, dst, id, ttl=64, proto=17, df=false, mf=false, off=0, tos=0, data}) {
    check(data instanceof Uint8Array && data.length <= 65515, 'IPv4 载荷过长');
    check(Number.isInteger(ttl) && ttl >= 0 && ttl <= 255 && Number.isInteger(id) &&
      id >= 0 && id <= 65535 && Number.isInteger(off) && off >= 0 && off <= 8191, 'IPv4 字段超界');
    check(!(df && (mf || off)) && (!mf || (data.length && data.length % 8 === 0)) &&
      off * 8 + data.length <= 65515, '分片边界异常');
    const b = new Uint8Array(20 + data.length), d = view(b);
    b[0] = 0x45; b[1] = tos;
    d.setUint16(2,b.length); d.setUint16(4,id);
    d.setUint16(6,(df ? 0x4000 : 0) | (mf ? 0x2000 : 0) | off);
    b[8] = ttl; b[9] = proto;
    d.setUint32(12,addr(src)); d.setUint32(16,addr(dst));
    d.setUint16(10,checksum(b.subarray(0,20)));
    b.set(data,20);
    return b;
  }
  function parse(b) {
    check(b instanceof Uint8Array && b.length >= 20, 'IPv4 首部不足 20 字节');
    const d = view(b), len = d.getUint16(2), flags = d.getUint16(6);
    check((b[0] >>> 4) === 4 && (b[0] & 15) === 5, '仅支持无选项 IPv4');
    check(len >= 20 && len <= b.length, 'IPv4 总长度错误');
    check(checksum(b.subarray(0,20)) === 0, 'IPv4 首部校验错误');
    const df = !!(flags & 0x4000), mf = !!(flags & 0x2000), off = flags & 8191;
    check(!(flags & 0x8000) && !(df && (off || mf)), 'IPv4 标志异常');
    check((!mf || (len - 20) % 8 === 0) && (!(mf || off) || len > 20) &&
      off * 8 + len - 20 <= 65515, '分片边界异常');
    return { src: ip(d.getUint32(12)), dst: ip(d.getUint32(16)), id: d.getUint16(4), len,
      ttl: b[8], proto: b[9], tos: b[1], sum: d.getUint16(10), df, mf, off,
      header: b.slice(0,20), data: b.slice(20,len) };
  }
  function fields(p) {
    const {src,dst,id,len,ttl,proto,tos,sum,df,mf,off} = p;
    return {src,dst,id,len,ttl,proto,tos,sum,df,mf,off,hex:C.dump(p.header)};
  }
  // Decrement once per forwarding router, even when the input is a fragment.
  function forward(p, mtu) {
    check(Number.isInteger(mtu) && mtu >= 68 && mtu <= 65535, '出口 MTU 不合法');
    if (p.ttl <= 1) return {error: 'TTL 到期', type:11, code:0};
    if (p.len > mtu && p.df) return {error:'DF 禁止分片', type:3, code:4, mtu};
    const next = {...p, ttl:p.ttl-1};
    if (p.len <= mtu) return {packets:[pack(next)]};
    const block = Math.floor((mtu-20)/8)*8, packets = [];
    let start = 0;
    while (start < p.data.length) {
      const end = p.data.length - start <= mtu-20 ? p.data.length : start+block;
      packets.push(pack({...next, off:p.off+start/8, mf:p.mf || end < p.data.length,
        data:p.data.slice(start,end)}));
      start = end;
    }
    return {packets};
  }

  const keyOf = p => [p.src,p.dst,p.proto,p.id].join('/');
  class Reassembly {
    constructor() { this.groups = new Map(); }
    add(p) {
      const key = keyOf(p), start = p.off * 8, end = start + p.data.length;
      let g = this.groups.get(key);
      const fresh = !g;
      if (!g) {
        g = {parts:[], total:null, first:null};
        this.groups.set(key,g);
      }
      const result = (status,extra={}) => ({status, key, fresh, token:g, total:g.total,
        ranges:g.parts.map(x=>[x.start,x.end]), ...extra});
      const reject = reason => {
        this.groups.delete(key);
        return result('reject',{reason});
      };
      for (const prev of g.parts) {
        if (start === prev.start && end === prev.end && p.mf === prev.mf && equal(p.data,prev.data))
          return result('duplicate');
        if (start < prev.end && end > prev.start) return reject('分片重叠或内容冲突');
      }
      if ((!p.mf && g.total !== null) || (g.total !== null && end >= g.total) ||
          (!p.mf && g.parts.some(prev => prev.end > end))) return reject('末片边界冲突');
      if (!p.mf) g.total = end;
      if (!start) g.first = p;
      g.parts.push({start,end,mf:p.mf,data:p.data.slice()});
      g.parts.sort((a,b) => a.start-b.start);
      let cursor = 0;
      for (const part of g.parts) {
        if (part.start !== cursor) return result('waiting');
        cursor = part.end;
      }
      if (!g.first || cursor !== g.total) return result('waiting');
      const bytes = pack({...g.first, mf:false, off:0, data:join(...g.parts.map(x=>x.data))});
      this.groups.delete(key);
      return result('complete',{bytes});
    }
    expire(key,token) {
      if (this.groups.get(key) !== token) return false;
      this.groups.delete(key);
      return true;
    }
  }
  // Quote the original header and first eight payload bytes for the local unicast experiment.
  function icmpError(original,type,code,mtu=0) {
    const b=join(new Uint8Array(8),original.header,original.data.slice(0,8)), d=view(b);
    b[0]=type; b[1]=code;
    if (type===3 && code===4) d.setUint16(6,mtu);
    d.setUint16(2,checksum(b));
    return b;
  }
  function readIcmp(b) {
    check(b.length >= 28 && checksum(b) === 0 && b[8] === 0x45, 'ICMP 差错报文异常');
    return {type:b[0],code:b[1],mtu:view(b).getUint16(6),id:view(b).getUint16(12)};
  }
  Object.assign(C, {pack,parse,fields,forward,keyOf,Reassembly,icmpError,readIcmp});
})();
