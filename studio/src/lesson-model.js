// Local teaching fixtures from demo/rip-animation 7abb05a. No workspace data is evaluated.
const sandbox = {};
'use strict';
(() => {
  const C = sandbox.Campus = {};
  const fail = (reason) => { throw new Error(reason); };
  const check = (condition, message) => { if (!condition) fail(message); };
  const view = b => new DataView(b.buffer, b.byteOffset, b.byteLength);
  const hex = (x, n = 4) => x.toString(16).toUpperCase().padStart(n, '0');
  const dump = b => [...b].map(n => hex(n, 2)).join(' ');
  const join = (...parts) => {
    const b = new Uint8Array(parts.reduce((n, a) => n + a.length, 0));
    let pos = 0;
    for (const a of parts) { b.set(a, pos); pos += a.length; }
    return b;
  };
  const equal = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

  function addr(s) {
    const octets = String(s).split('.');
    check(octets.length === 4 && octets.every(v => /^(0|[1-9]\d{0,2})$/.test(v) && +v < 256), 'IP 地址格式不合法');
    return octets.reduce((n, v) => n * 256 + Number(v), 0) >>> 0;
  }
  function ip(n) { return [24, 16, 8, 0].map(k => (n >>> k) & 255).join('.'); }
  function mask(n) {
    check(Number.isInteger(n) && n >= 0 && n <= 32, '前缀长度不合法');
    return n === 0 ? 0 : (0xffffffff << (32 - n)) >>> 0;
  }
  function prefix(m) {
    const n = Math.clz32(~m);
    check(mask(n) === (m >>> 0), '子网掩码不连续');
    return n;
  }
  const network = (s, n) => ip((addr(s) & mask(n)) >>> 0);
  const sameNet = (a, b, n) => network(a, n) === network(b, n);
  function macBytes(s) {
    check(/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(s), 'MAC 地址格式不合法');
    return Uint8Array.from(s.split(':'), h => parseInt(h, 16));
  }
  const mac = b => [...b].map(v => hex(v, 2)).join(':');
  const BROADCAST = 'FF:FF:FF:FF:FF:FF';
  const ZERO = '00:00:00:00:00:00';

  // RFC 1071: fold end-around carries, padding an odd final octet on the right.
  function checksum(bytes, trace) {
    let sum = 0;
    for (let i = 0; i < bytes.length; i += 2) {
      const word = bytes[i] * 256 + (bytes[i + 1] || 0);
      const raw = sum + word;
      sum = (raw & 65535) + (raw >>> 16);
      if (trace) trace.push({ offset: i, word, raw, sum });
    }
    return (~sum) & 65535;
  }
  // Reflected Ethernet CRC-32. No preamble, SFD or inter-frame gap on this bus.
  function crc32(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) {
      crc ^= byte;
      for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    return (~crc) >>> 0;
  }
  function ethernet(src, dst, type, payload) {
    check(payload.length <= 1500, '以太网载荷过长');
    const b = new Uint8Array(18 + Math.max(46, payload.length));
    b.set(macBytes(dst)); b.set(macBytes(src), 6);
    view(b).setUint16(12, type); b.set(payload, 14);
    view(b).setUint32(b.length - 4, crc32(b.subarray(0, -4)), true);
    return b;
  }
  function readEthernet(b) {
    check(b.length >= 64 && b.length <= 1518, '以太网帧长异常');
    const fcs = view(b).getUint32(b.length - 4, true);
    check(fcs === crc32(b.subarray(0, -4)), '以太网 FCS 错误');
    return { dst: mac(b.subarray(0,6)), src: mac(b.subarray(6,12)), type: view(b).getUint16(12),
      data: b.slice(14,-4), fcs };
  }
  function arp(op, sha, spa, tpa, tha = ZERO) {
    const b = new Uint8Array(28), d = view(b);
    d.setUint16(0,1); d.setUint16(2,0x0800); b[4] = 6; b[5] = 4; d.setUint16(6,op);
    b.set(macBytes(sha),8); d.setUint32(14,addr(spa)); b.set(macBytes(tha),18); d.setUint32(24,addr(tpa));
    return b;
  }
  function readArp(b) {
    const d = view(b);
    check(b.length >= 28 && d.getUint16(0) === 1 && d.getUint16(2) === 0x800 &&
      b[4] === 6 && b[5] === 4 && [1,2].includes(d.getUint16(6)), 'ARP 格式异常');
    return { op: d.getUint16(6), sha: mac(b.subarray(8,14)), spa: ip(d.getUint32(14)),
      tha: mac(b.subarray(18,24)), tpa: ip(d.getUint32(24)) };
  }
  function pseudo(src, dst, len) {
    const b = new Uint8Array(12), d = view(b);
    d.setUint32(0,addr(src)); d.setUint32(4,addr(dst)); b[9] = 17; d.setUint16(10,len);
    return b;
  }
  function udp(src, dst, sport, dport, payload) {
    check(payload.length <= 65507, 'UDP 载荷过长');
    const b = new Uint8Array(8 + payload.length), d = view(b);
    d.setUint16(0,sport); d.setUint16(2,dport); d.setUint16(4,b.length); b.set(payload,8);
    d.setUint16(6,checksum(join(pseudo(src,dst,b.length),b)) || 65535);
    return b;
  }
  function readUdp(src, dst, b) {
    const d = view(b);
    check(b.length >= 8 && d.getUint16(4) === b.length, 'UDP 长度错误');
    const sum = d.getUint16(6);
    check(!sum || checksum(join(pseudo(src,dst,b.length),b)) === 0, 'UDP 校验失败');
    return { sport: d.getUint16(0), dport: d.getUint16(2), sum, data: b.slice(8) };
  }
  function rip(entries) {
    check(entries.length > 0 && entries.length <= 25, 'RIP 条数错误');
    const b = new Uint8Array(4 + 20 * entries.length), d = view(b);
    b[0] = 2; b[1] = 2;
    for (const [i,e] of entries.entries()) {
      const j = 4 + i * 20;
      d.setUint16(j,2); d.setUint32(j+4,addr(e.net)); d.setUint32(j+8,mask(e.bits));
      d.setUint32(j+16,e.metric);
    }
    return b;
  }
  function readRip(b) {
    const d = view(b), entries = [];
    check(b[0] === 2 && b[1] === 2 && b.length >= 24 && b.length <= 504 &&
      (b.length - 4) % 20 === 0 && d.getUint16(2) === 0, 'RIP 响应格式错误');
    for (let j = 4; j < b.length; j += 20) {
      const bits = prefix(d.getUint32(j+8)), net = ip(d.getUint32(j+4)), metric = d.getUint32(j+16);
      check(d.getUint16(j) === 2 && d.getUint32(j+12) === 0 && net === network(net,bits) &&
        metric >= 1 && metric <= 16, 'RIP 表项不在本模型支持范围内');
      entries.push({ net, bits, metric });
    }
    return entries;
  }
  Object.assign(C, { check, view, hex, dump, join, equal, addr, ip, mask, prefix, network, sameNet,
    macBytes, mac, BROADCAST, ZERO, checksum, crc32, ethernet, readEthernet, arp, readArp,
    udp, readUdp, rip, readRip });
})();

'use strict';
(() => {
  const C = sandbox.Campus;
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

'use strict';
(() => {
  const C=sandbox.Campus;
  const FLAG=0x7e, ESC=0x7d, IPV4=0x0021;

  // RFC 1662 Appendix C: reflected polynomial, initial ones, final complement.
  function fcs16(bytes) {
    let crc=0xffff;
    for (const byte of bytes) {
      crc^=byte;
      for (let i=0;i<8;i++) crc=(crc>>>1)^((crc&1)?0x8408:0);
    }
    return crc^0xffff;
  }

  // The link is already open. Both ACCMs are zero and ACFC/PFC are disabled.
  function ppp(data,meta) {
    C.check(data instanceof Uint8Array,'PPP 载荷格式错误');
    const raw=new Uint8Array(data.length+6), d=C.view(raw);
    raw[0]=0xff; raw[1]=0x03; d.setUint16(2,IPV4);
    raw.set(data,4);
    const fcs=fcs16(raw.subarray(0,-2));
    d.setUint16(raw.length-2,fcs,true);

    // Stuff the entire frame body, including both FCS octets.
    const wire=new Uint8Array(2*raw.length+2);
    let n=0;
    wire[n++]=FLAG;
    for (const byte of raw) {
      if (byte===FLAG || byte===ESC) {
        wire[n++]=ESC; wire[n++]=byte^0x20;
      } else wire[n++]=byte;
    }
    wire[n++]=FLAG;
    const frame=wire.subarray(0,n);
    if (meta) Object.assign(meta,{frameBytes:n,frameEscapes:n-raw.length-2,
      frameProtocol:C.hex(IPV4),frameFcs:C.hex(fcs),
      frameHead:C.dump(frame.subarray(0,16)),frameTail:C.dump(frame.subarray(-8))});
    return frame;
  }

  // One bounded frame per delivery. Check the FCS before dispatching its protocol.
  function readPpp(frame) {
    C.check(frame instanceof Uint8Array && frame.length>=8,'PPP 帧过短');
    const end=frame.length-1;
    C.check(frame[0]===FLAG && frame[end]===FLAG,'PPP 帧边界错误');
    const raw=new Uint8Array(end-1);
    let n=0;
    for (let i=1;i<end;i++) {
      const byte=frame[i];
      C.check(byte!==FLAG,'PPP 帧内出现未转义标志');
      if (byte===ESC) {
        C.check(i+1<end && frame[i+1]!==FLAG,'PPP 转义序列中断');
        raw[n++]=frame[++i]^0x20;
      } else raw[n++]=byte;
    }
    C.check(n>=6,'PPP 帧过短');
    const d=C.view(raw), fcs=d.getUint16(n-2,true);
    C.check(fcs===fcs16(raw.subarray(0,n-2)),'PPP FCS 错误');
    C.check(raw[0]===0xff && raw[1]===0x03,'PPP 地址或控制字段错误');
    const protocol=d.getUint16(2);
    C.check(protocol===IPV4,'PPP 协议字段不支持');
    return {protocol,data:raw.slice(4,n-2),fcs};
  }
  Object.assign(C,{fcs16,ppp,readPpp});
})();

'use strict';
(() => {
  const C = sandbox.Campus;
  // The clock is independent of Date, timers and animation frames.
  class Clock {
    constructor(start = 0) {
      this.now = start; this.order = 0;
      this.queue = []; this.log = [];
    }
    at(t, kind, action) {
      C.check(Number.isSafeInteger(t) && t >= this.now, '仿真时间不可回退');
      const job = { t, kind, order: this.order++, action };
      let a=0, b=this.queue.length;
      while (a < b) {
        const i = (a+b) >>> 1;
        if (this.queue[i].t <= t) a=i+1; else b=i;
      }
      this.queue.splice(a,0,job);
      return job;
    }
    after(delay, kind, action) { return this.at(this.now + delay, kind, action); }
    step() {
      const job = this.queue.shift();
      if (!job) return null;
      this.now = job.t;
      job.action();
      return {t:job.t, order:job.order, kind:job.kind};
    }
    run(t) {
      C.check(Number.isSafeInteger(t) && t >= this.now, '仿真时间不可回退');
      let count = 0;
      while (this.queue.length && this.queue[0].t <= t) {
        C.check(++count < 100000, '事件数超限，请检查周期或环路');
        this.step();
      }
      this.now = t;
    }
    record(kind, node, message, details = {}) {
      const e = Object.freeze({n:this.log.length,t:this.now,kind,node,message,...details});
      this.log.push(e);
      return e;
    }
  }
  class Port {
    constructor(owner,name,config={}) {
      Object.assign(this,{owner,name,mtu:1500},config);
      this.link = null;
      owner.ports.set(name,this);
    }
    get up() { return !!this.link?.up; }
    send(bytes) { return this.link.transmit(this,bytes); }
  }
  class Device {
    constructor(clock,name) {
      this.clock=clock; this.name=name; this.ports=new Map();
    }
    port(name,config) { return new Port(this,name,config); }
    log(kind,message,details) { return this.clock.record(kind,this.name,message,details); }
  }
  // This passive tap creates metadata for the viewer. It never supplies a destination port.
  function inspect(bytes, medium) {
    const meta = {bytes:bytes.length};
    try {
      let b=bytes;
      if (medium === 'lan') {
        const f=C.readEthernet(b);
        Object.assign(meta,{smac:f.src,dmac:f.dst,fcs:C.hex(f.fcs,8),ethertype:C.hex(f.type)});
        if (f.type===0x806) return {...meta,proto:'ARP',arp:C.readArp(f.data)};
        b=f.data;
      }
      const p=C.parse(b);
      meta.header=C.fields(p);
      if (p.proto===1) return {...meta,proto:'ICMP',seq:C.readIcmp(p.data).id};
      if (p.dst==='224.0.0.9') return {...meta,proto:'RIP'};
      return {...meta,proto:'DATA',seq:p.id};
    } catch { return {...meta,proto:'INVALID'}; }
  }
  class Link {
    constructor(name,a,b,medium,up=true,delay=10) {
      C.check(!a.link && !b.link && a.owner.clock===b.owner.clock,'端口连接错误');
      Object.assign(this,{name,a,b,medium,up,delay,epoch:0,clock:a.owner.clock});
      this.kbps=0;
      this.freeAt=new Map();
      this.filter=null;
      this.frameFault=null;
      a.link=b.link=this;
    }
    set(up, source='手动') {
      if (this.up === up) return;
      this.up=up; this.epoch++;
      this.freeAt.clear();
      this.clock.record('LINK',this.name,(up?'连接建立':'链路断开')+'（'+source+'）',{up,source});
      for (const port of [this.a,this.b]) port.owner.linkChanged?.(port,up);
    }
    transmit(from, bytes) {
      C.check((from===this.a || from===this.b) && bytes instanceof Uint8Array, '链路输入错误');
      const to=from===this.a ? this.b : this.a, copy=bytes.slice(), epoch=this.epoch;
      const info={...inspect(copy,this.medium),medium:this.medium,link:this.name,from:from.owner.name,to:to.owner.name,
        out:from.name,into:to.name,delay:this.delay};
      const drop=(reason,extra)=>this.clock.record('WIRE_DROP',this.name,reason,{...info,...extra});
      if (!this.up) { drop('链路关闭'); return false; }
      if (this.filter && !this.filter(copy,info)) {
        drop(info.proto==='RIP'?'实验丢弃一次 RIP 通告':'实验注入丢片');
        return false;
      }
      // Keep the IP length for MTU inspection. Only the encoded frame crosses the serial link.
      const serial=this.medium==='p2p';
      const frame=serial ? C.ppp(copy,info).slice() : copy;
      // In the workbench each direction has its own FIFO transmitter. A bit per
      // millisecond is a decimal kilobit per second. Legacy labs use zero cost.
      const ready=this.clock.now;
      const start=Math.max(ready,this.freeAt.get(from)??ready);
      if (this.kbps) {
        const duration=Math.ceil(frame.length*8/this.kbps);
        this.freeAt.set(from,start+duration);
        Object.assign(info,{queued:start-ready,serialization:duration,delay:this.delay+duration,
          propagation:this.delay,frameBytes:frame.length,kbps:this.kbps});
      }
      const depart=()=>{
        if (!this.up || epoch!==this.epoch) { drop('排队期间链路中断'); return; }
        const tx=this.clock.record('TX',from.owner.name,info.from+' → '+info.to+'　'+info.bytes+' B',info);
        if (serial) this.frameFault?.(frame,tx);
        const arrival=this.clock.after(info.delay,'RX '+to.owner.name,()=>{
          if (!this.up || epoch!==this.epoch) { drop('传输期间链路中断',{tx:tx.n}); return; }
          let payload=frame;
          if (serial) {
            try { payload=C.readPpp(frame).data; }
            catch (err) {
              drop(err.message,{tx:tx.n,receivedHead:C.dump(frame.subarray(0,16))});
              return;
            }
          }
          to.owner.receive(to,payload);
        });
        if (this.kbps && info.proto!=='RIP') arrival.frame=info;
      };
      if (start===ready) depart();
      else {
        const queued=this.clock.at(start,'DEQUEUE '+this.name,depart);
        if (info.proto!=='RIP') queued.frame=info;
      }
      return true;
    }
  }
  Object.assign(C,{Clock,Port,Device,Link,inspect});
})();

'use strict';
(() => {
  const C = sandbox.Campus;
  class Switch extends C.Device {
    constructor(clock,name) {
      super(clock,name);
      this.fdb=new Map();
    }
    age() {
      for (const [mac,r] of this.fdb) if (this.clock.now-r.time >= 300000) this.fdb.delete(mac);
    }
    linkChanged(port,up) {
      if (!up) for (const [m,e] of this.fdb) if (e.port===port.name) this.fdb.delete(m);
    }
    receive(inPort,bytes) {
      let f;
      try { f=C.readEthernet(bytes); }
      catch (err) { this.log('INVALID',err.message); return; }
      this.age();
      if (!(parseInt(f.src.slice(0,2),16)&1)) {
        const prev=this.fdb.get(f.src);
        this.fdb.set(f.src,{port:inPort.name,time:this.clock.now});
        if (prev?.port!==inPort.name) this.log('LEARN','学习 '+f.src+' → '+inPort.name,{mac:f.src,port:inPort.name});
      }
      const known=this.fdb.get(f.dst);
      const outputs=[...this.ports.values()].filter(p=>p!==inPort && p.up && (!known || p.name===known.port));
      const action=!known?'泛洪':outputs.length?'单播':'同端口过滤';
      this.log('SWITCH',action+'　'+inPort.name+' → '+(outputs.map(p=>p.name).join('、')||'无'),
        {src:f.src,dst:f.dst,action,...(this.clock.annotate?{input:inPort.name,outputs:outputs.map(p=>p.name)}:{})});
      for (const p of outputs) p.send(bytes);
    }
  }

  class Endpoint extends C.Device {
    constructor(clock,name) {
      super(clock,name);
      this.cache=new Map();
      this.pending=new Map();
    }
    resolve(port,target,packet) {
      const key = port.name+'/'+target;
      const hit = this.cache.get(key);
      if (hit && hit.expires>this.clock.now) {
        if (packet) port.send(C.ethernet(port.mac,hit.mac,0x800,packet));
        return;
      }
      this.cache.delete(key);
      const batch=this.pending.get(key);
      if (batch) { if (packet) batch.push(packet.slice()); return; }
      const wait=packet?[packet.slice()]:[];
      this.pending.set(key,wait);
      this.log('ARP','广播请求　谁拥有 '+target+'？',{target,port:port.name});
      port.send(C.ethernet(port.mac,C.BROADCAST,0x806,C.arp(1,port.mac,port.ip,target)));
      this.clock.after(this.clock.arpTimeout??500,'ARP_TIMEOUT',()=>{
        if (this.pending.get(key)!==wait) return;
        this.pending.delete(key);
        this.log('ARP_TIMEOUT',target+' 解析超时',{target});
        for (const b of wait) {
          const p=C.parse(b);
          if (p.proto===17) this.log('DROP','ARP 解析超时',{seq:p.id});
        }
      });
    }
    learn(port,a) {
      const key=port.name+'/'+a.spa;
      this.cache.set(key,{port:port.name,ip:a.spa,mac:a.sha,expires:this.clock.now+60000});
      this.log('ARP','缓存 '+a.spa+' → '+a.sha,{port:port.name,ip:a.spa,mac:a.sha});
      const wait=this.pending.get(key);
      if (!wait) return;
      this.pending.delete(key);
      for (const b of wait) port.send(C.ethernet(port.mac,a.sha,0x800,b));
    }
    sendIp(port,target,bytes) {
      if (port.mac) this.resolve(port,target,bytes);
      else port.send(bytes);
    }
    receive(port,bytes) {
      let p;
      try {
        if (port.mac) {
          const f=C.readEthernet(bytes);
          if (f.dst!==port.mac && f.dst!==C.BROADCAST) return;
          if (f.type===0x806) {
            const a=C.readArp(f.data);
            if (a.tpa!==port.ip || a.sha!==f.src || (a.op===2 && a.tha!==port.mac)) return;
            this.learn(port,a);
            if (a.op===1) {
              this.log('ARP','单播应答　'+port.ip+' 的 MAC 为 '+port.mac,{target:a.spa});
              port.send(C.ethernet(port.mac,a.sha,0x806,C.arp(2,port.mac,port.ip,a.spa,a.sha)));
            }
            return;
          }
          if (f.type!==0x800) return;
          bytes=f.data;
        }
        p=C.parse(bytes);
      } catch (err) {
        this.log('INVALID',err.message,{port:port.name}); return;
      }
      this.handleIp(port,p);
    }
  }
  // The first four application bytes carry the business sequence, independent of IP parsing.
  function appBytes(seq,size) {
    C.check(size>=4 && size<=1472,'应用数据长度超界');
    const b=Uint8Array.from({length:size},(_,i)=>(seq*37+i*13)&255);
    C.view(b).setUint32(0,seq);
    return b;
  }
  class Host extends Endpoint {
    constructor(clock,name,config,gateway) {
      super(clock,name);
      this.nic=this.port('eth0',config);
      this.gateway=gateway;
      this.reassembly=new C.Reassembly();
      this.received=new Map();
    }
    send(seq,dst,size,ttl,df) {
      const p=this.nic;
      const local=C.network(p.ip,p.bits), remote=C.network(dst,p.bits);
      const target=local===remote?dst:this.gateway;
      const payload=C.udp(p.ip,dst,40000,9000,appBytes(seq,size-28));
      const bytes=C.pack({src:p.ip,dst,id:seq,ttl,df,data:payload});
      this.log('SEND','发送 #'+seq+'　'+size+' B，下一跳 '+target,
        {seq,header:C.fields(C.parse(bytes)),target,local,remote,mask:C.ip(C.mask(p.bits))});
      this.sendIp(p,target,bytes);
    }
    handleIp(port,p) {
      if (p.dst!==port.ip) return;
      if (p.proto===1) {
        try {
          const msg=C.readIcmp(p.data);
          this.log('ICMP_RX','收到 ICMP '+msg.type+'/'+msg.code+'，对应 #'+msg.id,
            {seq:msg.id,...msg,src:p.src});
        } catch (err) { this.log('INVALID',err.message); }
        return;
      }
      if (p.proto!==17) return;
      const seq=p.id;
      if (p.off || p.mf) {
        const r=this.reassembly.add(p);
        this.log('BUFFER','分片偏移 '+p.off+'，已缓存 '+r.ranges.length+' 段',
          {seq,header:C.fields(p),ranges:r.ranges,total:r.total,status:r.status,key:r.key});
        if (r.fresh) this.clock.after(1000,'REASSEMBLY_TIMEOUT',()=>{
          if (this.reassembly.expire(r.key,r.token)) this.log('DROP','重组超时，仍有缺片',{seq});
        });
        if (r.status==='reject') { this.log('DROP',r.reason,{seq}); return; }
        if (r.status!=='complete') return;
        p=C.parse(r.bytes);
        this.log('REASSEMBLED','按偏移重组为 '+p.len+' B',{seq,header:C.fields(p)});
      }
      let u;
      try {
        u=C.readUdp(p.src,p.dst,p.data);
        C.check(u.dport===9000 && u.data.length>=4,'应用端口或长度错误');
        const businessId=C.view(u.data).getUint32(0);
        C.check(businessId===p.id && C.equal(appBytes(businessId,u.data.length),u.data),'应用数据不匹配');
      } catch(err) {
        this.log('DROP',err.message,{seq}); return;
      }
      if (this.received.has(seq)) { this.log('DUPLICATE','重复交付已抑制',{seq}); return; }
      this.received.set(seq,u.data);
      this.log('DELIVER','交付 #'+seq+'，应用数据 '+u.data.length+' B，校验通过',
        {seq,header:C.fields(p),udpSum:u.sum,payload:u.data.length});
    }
  }
  Object.assign(C,{Switch,Endpoint,Host,appBytes});
})();

'use strict';
(() => {
  const C=sandbox.Campus;
  const GROUP='224.0.0.9';
  const keyOf=r=>r.net+'/'+r.bits;
  const brief=r=>r ? {prefix:keyOf(r),metric:r.metric,via:r.via,peer:r.peer,port:r.port,
    source:r.direct?'直连':'RIP',updated:r.updated} : null;

  // Only the sender knows why it advertised infinity. Never use this trace for route selection.
  function findReport(clock,port,p,hex) {
    const sent=clock.now-port.link.delay;
    for (let i=clock.log.length-1;i>=0;i--) {
      const m=clock.log[i];
      // A queued announcement predates both serialization and propagation.
      if (!port.link.kbps && m.t<sent) break;
      if ((port.link.kbps || m.t===sent) && m.kind==='RIP_TX' && m.node===port.peer && m.peer===port.owner.name &&
        m.src===p.src && m.id===p.id && m.hex===hex) return m;
    }
    return null;
  }

  class Router extends C.Endpoint {
    constructor(clock,name) {
      super(clock,name);
      this.routes=new Map();
      this.controlId=0x8000;
    }
    addPort(name,config) {
      const p=this.port(name,config);
      const r={net:C.network(p.ip,p.bits),bits:p.bits,port:name,direct:true,via:null,peer:null,
        metric:1,exportable:!!p.mac,updated:this.clock.now};
      this.routes.set(keyOf(r),r);
      return p;
    }
    table() {
      return [...this.routes.values()].map(r=>({...brief(r),active:r.metric<16 && this.ports.get(r.port).up}));
    }
    lookup(dst) {
      let best=null;
      for (const r of this.routes.values()) {
        if (r.metric>=16 || !this.ports.get(r.port).up || C.network(dst,r.bits)!==r.net) continue;
        if (!best || r.bits>best.bits || (r.bits===best.bits && r.metric<best.metric)) best=r;
      }
      return best;
    }
    start(period) {
      const tick=()=>{ this.announce('周期'); this.clock.after(period,'RIP_PERIOD '+this.name,tick); };
      this.announce('启动');
      this.clock.at(0,'RIP_PERIOD '+this.name,tick);
    }
    announce(reason,changed=null,onlyPort=null) {
      for (const port of this.ports.values()) {
        if (!port.peer || !port.up || (onlyPort && onlyPort!==port)) continue;
        const entries=[];
        for (const r of this.routes.values()) {
          if (!r.exportable || (changed && !changed.has(keyOf(r)))) continue;
          const reverse=r.metric<16 && !r.direct && r.port===port.name;
          entries.push({net:r.net,bits:r.bits,metric:reverse?16:r.metric,reverse});
        }
        if (!entries.length) continue;
        // Bound each response by the egress MTU and the 25-entry RIPv2 limit.
        const capacity=Math.min(25,Math.floor((port.mtu-20-8-4)/20));
        C.check(capacity>0,'MTU 无法容纳一个 RIP 路由项');
        for (let i=0;i<entries.length;i+=capacity) {
          const part=entries.slice(i,i+capacity);
          const data=C.rip(part), id=this.controlId++ & 65535;
          const pkt=C.pack({src:port.ip,dst:GROUP,id,ttl:1,
            data:C.udp(port.ip,GROUP,520,520,data)});
          this.log('RIP_TX',reason+'通告 → '+port.peer,{port:port.name,peer:port.peer,src:port.ip,
            dst:GROUP,id,reason,entries:part,hex:C.dump(data)});
          port.send(pkt);
        }
      }
    }
    install(route,reason,reported=null) {
      const key=keyOf(route), old=this.routes.get(key), now=this.clock.now;
      const next={...route,updated:now};
      this.routes.set(key,next);
      const changed=!old || old.metric!==next.metric || old.via!==next.via || old.port!==next.port;
      if (changed) {
        const action=next.metric===16?'不可达':'经 '+next.peer+'，度量 '+next.metric;
        this.log('ROUTE',key+' '+action+'（'+reason+'）',
          {prefix:key,prev:brief(old),next:brief(next),reason,reported});
      }
      if (next.metric<16) {
        this.clock.after(12000,'RIP_TIMEOUT',()=>{
          if (this.routes.get(key)!==next) return;
          this.install({...next,metric:16},'通告超时');
          this.announce('触发',new Set([key]));
        });
      } else {
        this.clock.after(8000,'RIP_GC',()=>{
          if (this.routes.get(key)!==next) return;
          this.routes.delete(key);
          this.log('GC',key+' 失效项清除',{prefix:key});
        });
      }
      return changed;
    }
    applyEntry(port,src,e) {
      const prefix=keyOf(e), current=this.routes.get(prefix), prev=brief(current);
      const reported=e.metric, candidate=Math.min(16,reported+1);
      const same=current && current.via===src && current.port===port.name;
      let action,reason,changed=false;
      if (current?.direct) {
        action='direct'; reason='保留本机直连路由。';
      } else if (candidate===16 && (!current || current.metric===16 || !same)) {
        if (!current) {
          action='unreachable'; reason='本机无该路由，不学习不可达项。';
        } else if (current.metric===16) {
          action='stale'; reason='路由已失效，重复通告不重置清理计时。';
        } else {
          action='unreachable'; reason='通告来自其他邻居，保留当前可达路由。';
        }
      } else if (current && !same && candidate>=current.metric) {
        if (candidate===current.metric) {
          action='equal'; reason='候选度量相同，保留原下一跳。';
        } else {
          action='worse'; reason='其他邻居的路径更长，保留原下一跳。';
        }
      } else {
        if (!current) {
          action='learn'; reason='首次学习该前缀，安装可达路由。';
        } else if (current.metric===16) {
          action='recover'; reason='原路由已失效，采用新收到的可达路径。';
        } else if (!same) {
          action='replace'; reason='其他邻居的路径更短，替换下一跳。';
        } else if (candidate===16) {
          action='withdraw'; reason='经当前下一跳已不可达，撤销路由并开始清理计时。';
        } else if (candidate===current.metric) {
          action='refresh'; reason='当前下一跳的度量不变，刷新超时计时。';
        } else if (candidate<current.metric) {
          action='improve'; reason='当前下一跳的路径变短，更新度量。';
        } else {
          action='worsen'; reason='当前下一跳的路径变长，按新度量更新。';
        }
        const route={net:e.net,bits:e.bits,metric:candidate,port:port.name,peer:port.peer,via:src,
          direct:false,exportable:true};
        changed=this.install(route,same?'原邻居更新':current?'更优通告':'首次学习',reported);
      }
      return {prefix,reported,candidate,prev,next:brief(this.routes.get(prefix)),action,changed,reason};
    }
    receiveRip(port,p) {
      let entries,bytes;
      try {
        C.check(this.ports.get(port.name)===port && port.peer && port.up && p.src===port.neighborIp &&
          p.dst===GROUP && p.ttl===1 && p.proto===17 && !p.mf && p.off===0,'RIP 邻接异常');
        const u=C.readUdp(p.src,p.dst,p.data);
        C.check(u.sport===520 && u.dport===520,'RIP 端口异常');
        bytes=u.data;
        entries=C.readRip(u.data);
      } catch(err) { this.log('INVALID',err.message); return; }
      const hex=C.dump(bytes), decisions=[], tx=findReport(this.clock,port,p,hex);
      this.log('RIP_RX','收到 '+port.peer+' 通告 '+entries.length+' 项',
        {port:port.name,peer:port.peer,src:p.src,dst:p.dst,id:p.id,tx:tx?.n??null,entries,hex,decisions});
      const changed=new Set();
      for (const [i,e] of entries.entries()) {
        const d=this.applyEntry(port,p.src,e);
        d.reverse=tx?.entries?.[i]?.reverse??null;
        if (d.reported===16) {
          const why=d.reverse===null?'仅从报文无法区分失效与毒性逆转。':
            d.reverse?'邻居经本机到达该前缀，向本机毒性逆转为 16。':'邻居的路由已失效，通告 16。';
          d.reason=why+d.reason;
        } else if (d.candidate===16) {
          d.reason='通告 15 加一跳达到不可达上限 16。'+d.reason;
        }
        decisions.push(d);
        if (d.changed) changed.add(d.prefix);
      }
      if (changed.size) this.announce('触发',changed);
    }
    linkChanged(port,up) {
      if (up) { this.announce('接通',null,port); return; }
      const changed=new Set();
      for (const r of this.routes.values()) {
        if (r.direct || r.port!==port.name || r.metric>=16) continue;
        this.install({...r,metric:16},'本地端口失效');
        changed.add(keyOf(r));
      }
      if (changed.size) this.announce('触发',changed);
    }
    reject(p,reason,type,code,mtu=0) {
      if (p.proto!==1) this.log('DROP',reason,{seq:p.id,header:C.fields(p),type,code,mtu});
      // Suppress recursive errors and responses to non-initial fragments.
      if (p.proto===1 || p.off>0) return;
      const back=this.lookup(p.src);
      if (!back) return;
      const out=this.ports.get(back.port);
      const err=C.pack({src:out.ip,dst:p.src,proto:1,id:this.controlId++ & 65535,
        data:C.icmpError(p,type,code,mtu)});
      this.log('ICMP_TX','发回 ICMP '+type+'/'+code+(mtu?'，下一跳 MTU '+mtu:''),
        {seq:p.id,type,code,mtu});
      this.sendIp(out,back.via||p.src,err);
    }
    handleIp(port,p) {
      if (p.dst===GROUP) { this.receiveRip(port,p); return; }
      if ([...this.ports.values()].some(x=>x.ip===p.dst)) return;
      const r=this.lookup(p.dst);
      if (!r) { this.reject(p,'无可用路由',3,0); return; }
      const out=this.ports.get(r.port);
      const result=C.forward(p,out.mtu);
      if (result.error) { this.reject(p,result.error,result.type,result.code,result.mtu); return; }
      if (p.proto===17) {
        const fragments=result.packets.map(b=>C.fields(C.parse(b)));
        const split=fragments.length>1;
        this.log(split?'SPLIT':'FORWARD',keyOf(r)+' → '+(r.peer||p.dst)+'　TTL '+p.ttl+' → '+
          (p.ttl-1)+(split?'，分为 '+fragments.length+' 片':''),
          {seq:p.id,inPort:port.name,out:out.name,route:brief(r),mtu:out.mtu,header:C.fields(p),fragments});
      }
      for (const b of result.packets) this.sendIp(out,r.via||p.dst,b);
    }
  }
  Object.assign(C,{Router,GROUP});
})();

'use strict';
(() => {
  const C=sandbox.Campus, {check}=C;
  const types=['host','switch','router'];
  const validId=id=>typeof id==='string' && /^[a-zA-Z][a-zA-Z0-9_-]{0,23}$/.test(id) &&
    !['prototype','null','undefined'].includes(id) && !(id in Object.prototype);
  const range=(v,lo,hi)=>Number.isInteger(v) && v>=lo && v<=hi;
  const base24=ip=>C.network(ip,24);
  const usable=(addr,bits)=>{
    const host=addr&~C.mask(bits);
    return host!==0 && host!==~C.mask(bits);
  };
  function address(ip,label,bits) {
    check(typeof ip==='string',label+'需要点分十进制 IPv4 地址');
    const n=C.addr(ip), first=n>>>24;
    check(first>0 && first!==127 && first<224,label+'不能使用保留、回环、组播或广播地址');
    if (bits) check(usable(n,bits),label+'不能是 /'+bits+' 的网络地址或广播地址');
    return n;
  }

  // A draft host still has an Ethernet adapter even before the first cable is drawn.
  class Host extends C.Host {
    resolve(port,target,packet) {
      if (!C.sameNet(port.ip,target,port.bits)) {
        if (packet) this.log('DROP','下一跳不在本机网段',{seq:C.parse(packet).id});
        return;
      }
      if (port.link) return super.resolve(port,target,packet);
      if (packet) this.log('DROP','主机没有接线',{seq:C.parse(packet).id});
    }
  }

  class Router extends C.Router {
    linkChanged(port,up) {
      if (!port.mac) return super.linkChanged(port,up);
      // Direct prefixes never run RIP expiry or garbage-collection timers.
      const prefix=base24(port.ip)+'/24', old=this.routes.get(prefix);
      const next={...old,metric:up?1:16,updated:this.clock.now};
      const snapshot=r=>({prefix,metric:r.metric,via:null,peer:null,port:r.port,source:'直连',updated:r.updated});
      this.routes.set(prefix,next);
      const reason=up?'直连端口恢复':'直连端口失效';
      this.log('ROUTE',prefix+' '+reason,{prefix,prev:snapshot(old),next:snapshot(next),reason,reported:null});
      this.announce('触发',new Set([prefix]));
    }
  }

  function inspectTopology(topology) {
    check(Array.isArray(topology?.nodes) && Array.isArray(topology.links),'拓扑需要设备和链路数组');
    const devices=new Map(), names=new Set(), pairs=new Set(), parent=new Map();
    const edges=[], wired=new Set();
    function register(id) {
      check(validId(id),'编号须由字母开头，仅含字母、数字、下划线或短横线，最多 24 位，且不能使用保留名');
      check(!names.has(id),'设备或链路编号重复：'+id);
      names.add(id);
    }
    function root(id) {
      while (id!==parent.get(id)) {
        parent.set(id,parent.get(parent.get(id)));
        id=parent.get(id);
      }
      return id;
    }
    for (const n of topology.nodes) {
      register(n?.id);
      check(types.includes(n.type),n.id+' 的设备类型无效');
      devices.set(n.id,n);
      if (n.type!=='router') parent.set(n.id,n.id);
    }
    // Routers terminate broadcast domains. Union only bridges and hosts, even on down links.
    for (const edge of topology.links) {
      register(edge?.id);
      const {id,a,b,up=true,delay=60,mtu=1500,backMtu=1500}=edge;
      check(devices.has(a) && devices.has(b),id+' 指向不存在的设备');
      check(a!==b,id+' 不能连接设备自身');
      const pair=[a,b].sort().join('/');
      check(!pairs.has(pair),id+' 与已有连线重复');
      pairs.add(pair);
      check(typeof up==='boolean',id+' 链路状态必须为布尔值');
      check(range(delay,10,100),id+' 时延须为 10 到 100 毫秒的整数');
      check(range(mtu,68,1500) && range(backMtu,68,1500),id+' 双向 MTU 须为 68 到 1500 的整数');
      for (const d of [a,b]) {
        check(devices.get(d).type!=='host' || !wired.has(d),d+' 是单网卡主机，只能连接一条线');
        wired.add(d);
      }
      if (parent.has(a) && parent.has(b)) {
        const x=root(a), y=root(b);
        check(x!==y,id+' 会形成二层环路，请移除重复的交换机路径');
        parent.set(x,y);
      }
      const serial=!parent.has(a) && !parent.has(b);
      edges.push({id,a,b,mtu:serial?mtu:1500,backMtu:serial?backMtu:1500,delay,up,
        medium:serial?'p2p':'lan',net:serial?edge.net:undefined});
    }
    const domains=new Map();
    for (const [id,n] of devices) {
      if (n.type==='router') continue;
      const key=root(id);
      if (!domains.has(key)) domains.set(key,{hosts:[],edges:[],router:null});
      if (n.type==='host') domains.get(key).hosts.push(n);
    }
    for (const e of edges) {
      if (e.medium==='p2p') continue;
      const group=domains.get(root(parent.has(e.a)?e.a:e.b));
      const router=[e.a,e.b].find(id=>!parent.has(id));
      if (router) {
        check(!group.router,'同一二层广播域只能接入一个路由器端口，不能同时连接 '+group.router+' 和 '+router);
        group.router=router;
      }
      group.edges.push(e);
    }
    return {devices,edges,domains:[...domains.values()]};
  }

  // Reserve explicit addresses before allocating any defaults, independent of cable order.
  function assignAddresses(domains,edges,plan) {
    const addresses=new Set(), reserved=new Set(), routed=new Set(), serial=new Set();
    const gateways=new Map();
    function reserve(ip) {
      check(!addresses.has(ip),'IPv4 地址重复：'+ip);
      addresses.add(ip);
      reserved.add(base24(ip));
    }
    for (const group of domains) {
      for (const h of group.hosts) {
        const bits=h.bits===undefined?24:h.bits;
        check(range(bits,8,30),h.id+' 的前缀长度须为 8 到 30 的整数');
        plan.nodes[h.id].bits=bits;
        if (h.ip!==undefined) {
          address(h.ip,h.id+' 的地址',bits);
          reserve(h.ip);
        }
        if (h.gateway!==undefined) {
          address(h.gateway,h.id+' 的网关',24);
          check(h.ip!==h.gateway,h.id+' 的默认网关不能是自身');
          reserved.add(base24(h.gateway));
          group.gateway??=h.gateway;
        }
      }
      const hint=group.gateway??group.hosts.find(h=>h.ip)?.ip;
      if (hint) group.net=base24(hint);
    }
    const ppp=edges.filter(e=>e.medium==='p2p');
    for (const e of ppp) {
      if (e.net===undefined) continue;
      const n=address(e.net,e.id+' 的 PPP 网络地址');
      check((n&3)===0,e.id+' 的 PPP 基址必须与 /30 网络边界对齐');
      check(!serial.has(e.net),e.id+' 的 PPP 网段重复：'+e.net+'/30');
      check(!reserved.has(base24(e.net)),e.id+' 的 PPP 地址与局域网网段重叠');
      serial.add(e.net);
    }
    for (const net of serial) reserved.add(base24(net));
    let nextPpp=1;
    for (const e of ppp) {
      if (!e.net) {
        do {
          check(nextPpp<65536,'可用 PPP 网段已用尽');
          e.net=C.ip(0x0a000000+256*nextPpp++);
        } while (reserved.has(e.net));
        reserved.add(e.net);
      }
    }

    const choices=Array.from({length:256},(_,i)=>i).sort((a,b)=>
      Number(b>0 && b%10===0)-Number(a>0 && a%10===0));
    function freeAddress(net,bits,skip,first) {
      for (let i=0;i<254;i++) {
        const n=C.addr(net)+(first-1+i)%254+1, ip=C.ip(n);
        if (ip!==skip && !addresses.has(ip) && usable(n,bits)) return ip;
      }
      throw new Error(net+'/24 没有可用的主机地址');
    }
    for (const group of domains) {
      if (!group.edges.length && !group.hosts.length) continue;
      if (!group.net) {
        const index=choices.find(i=>!reserved.has('192.168.'+i+'.0'));
        check(index!==undefined,'自动分配的局域网网段已用尽');
        group.net='192.168.'+index+'.0';
        reserved.add(group.net);
      }
      const {net,router}=group;
      const gw=group.gateway??freeAddress(net,24,null,1);
      if (router) {
        check(!routed.has(net),'不同路由器接口的局域网网段重复：'+net+'/24');
        routed.add(net);
        reserve(gw);
      }
      for (const edge of group.edges) {
        edge.net=net;
        if (router) gateways.set(edge.id,gw);
      }
      for (const h of group.hosts) {
        const entry=plan.nodes[h.id], {bits}=entry;
        const ip=h.ip??freeAddress(net,bits,gw,10), gateway=h.gateway??gw;
        if (!h.ip) reserve(ip);
        Object.assign(entry,{ip,gateway});
        if (bits!==24) plan.warnings.push(h.id+' 使用 /'+bits+'，与局域网 /24 掩码不同，可能误判 ARP 目标');
        if (base24(ip)!==net) plan.warnings.push(h.id+' 的地址与接入网段 '+net+'/24 不一致');
        if (!C.sameNet(ip,gateway,bits)) plan.warnings.push(h.id+' 的默认网关不在本机网段');
        else if (router && gateway!==gw) plan.warnings.push(h.id+' 的默认网关并非接入路由器 '+gw);
      }
    }
    return gateways;
  }

  function buildNetwork(topology,clock) {
    check(clock instanceof C.Clock,'请传入实验仿真时钟');
    const {devices,edges,domains}=inspectTopology(topology);
    const plan={nodes:{},links:{},warnings:[]};
    for (const {id,type} of devices.values()) plan.nodes[id]={id,type,ports:[]};
    const gateways=assignAddresses(domains,edges,plan);
    const nodes={}, links={}, hosts=[], routers=[], switches=[];
    let serial=0;
    const mac=()=>('0200'+C.hex(++serial,8)).match(/../g).join(':');
    for (const {id,type} of devices.values()) {
      const n=plan.nodes[id];
      if (type==='host') hosts.push(nodes[id]=new Host(clock,id,{ip:n.ip,bits:n.bits,mac:mac()},n.gateway));
      if (type==='router') routers.push(nodes[id]=new Router(clock,id));
      if (type==='switch') switches.push(nodes[id]=new C.Switch(clock,id));
    }
    function connect(e,left) {
      const id=left?e.a:e.b, peer=left?e.b:e.a, mtu=left?e.mtu:e.backMtu;
      const device=nodes[id], info=plan.nodes[id];
      let p;
      if (info.type==='host') p=device.nic;
      else if (info.type==='switch') p=device.port('p'+(device.ports.size+1),{mac:mac()});
      else {
        const name='g0/'+device.ports.size;
        if (e.medium==='p2p') {
          const net=C.addr(e.net);
          p=device.addPort(name,{ip:C.ip(net+(left?1:2)),bits:30,peer,mtu,
            neighborIp:C.ip(net+(left?2:1))});
        } else {
          p=device.addPort(name,{ip:gateways.get(e.id),bits:24,mac:mac()});
          if (!e.up) device.routes.get(e.net+'/24').metric=16;
        }
      }
      info.ports.push({name:p.name,ip:p.ip??null,bits:p.bits??null,mac:p.mac??null,mtu,link:e.id,peer});
      return p;
    }
    for (const e of edges) {
      const a=connect(e,true), b=connect(e,false);
      links[e.id]=new C.Link(e.id,a,b,e.medium,e.up,e.delay);
      plan.links[e.id]={...e,aPort:a.name,bPort:b.name};
    }
    for (const h of hosts) if (!h.nic.link) {
      const {name,ip,bits,mac,mtu}=h.nic;
      plan.nodes[h.name].ports.push({name,ip,bits,mac,mtu,link:null,peer:null});
    }
    return {nodes,links,hosts,routers,switches,plan};
  }
  C.buildNetwork=buildNetwork;
})();

'use strict';
(() => {
  const C=sandbox.Campus;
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

'use strict';
(() => {
  const C=sandbox.Campus, {check}=C;
  const defaults={size:1500,ttl:64,df:false,cold:false,lose:false,auto:true,rip:true,
    down:5000,up:11000,period:2000,interval:500,count:30,kbps:256};
  const allowedKeys=(x,list)=>Object.fromEntries(list.filter(k=>Object.hasOwn(x,k)).map(k=>[k,x[k]]));
  const plain=x=>x && typeof x==='object' && !Array.isArray(x);
  function integer(n,lo,hi,name) {
    check(Number.isSafeInteger(n) && n>=lo && n<=hi,name+' 应为 '+lo+' 至 '+hi+' 的整数');
    return n;
  }

  // Coordinates are drawing units only. Routers learn all non-local routes from packets.
  function project(preset='campus') {
    const nodes=[],links=[];
    const node=(id,type,x,y,extra={})=>nodes.push({id,type,x,y,...extra});
    const pc=(id,x,y,lan,host=10)=>node(id,'host',x,y,{ip:'192.168.'+lan+'.'+host,
      bits:24,gateway:'192.168.'+lan+'.1'});
    const wire=(a,b,n,mtu=1500)=>links.push({id:a+'-'+b,a,b,delay:50,mtu,
      ...(n?{net:'10.0.'+n+'.0'}:{})});
    const settings={...defaults,source:'PC-A',target:'PC-B',fault:'R1-R4'};
    if (preset==='dual') {
      // Three independent paths. Only topology and faults are prescribed.
      pc('PC-A',55,232,10); node('S1','switch',170,232);
      node('R1','router',297,232); node('R7','router',823,232);
      node('R2','router',403,68); node('R3','router',717,68);
      node('R4','router',381,399); node('R5','router',560,399);
      node('R6','router',739,399); node('S2','switch',950,232); pc('PC-B',1065,232,20);
      wire('PC-A','S1'); wire('S1','R1'); wire('R7','S2'); wire('S2','PC-B');
      wire('R1','R7',17); links.at(-1).warmLast=true;
      wire('R1','R2',12); wire('R2','R3',23,620); wire('R3','R7',37);
      wire('R1','R4',14); wire('R4','R5',45); wire('R5','R6',56); wire('R6','R7',67);
      Object.assign(settings,{fault:'R1-R7',down:3000,up:14000,count:32});
      return {version:1,topology:{nodes,links},settings,actions:[
        {t:7000,link:'R2-R3',up:false},{t:11000,link:'R2-R3',up:true}
      ]};
    }
    if (preset==='blank') {
      Object.assign(settings,{source:null,target:null,fault:null,auto:false});
    } else if (preset==='lan') {
      pc('PC-A',200,210,10);
      node('S1','switch',500,210);
      pc('PC-B',800,210,10,11);
      wire('PC-A','S1'); wire('S1','PC-B');
      Object.assign(settings,{fault:'S1-PC-B',auto:false,cold:true});
    } else {
      const teaching=preset==='teaching', y=teaching?102:135;
      pc('PC-A',61,y,10); node('S1','switch',192,y); node('R1','router',325,y);
      node('R2','router',348,teaching?300:329); node('R3','router',652,teaching?300:329);
      node('R4','router',675,y); node('S2','switch',808,y); pc('PC-B',939,y,20);
      wire('PC-A','S1'); wire('S1','R1'); wire('R1','R4',14);
      links.at(-1).warmLast=true;
      wire('R1','R2',12); wire('R2','R3',23,620); wire('R3','R4',34);
      wire('R4','S2'); wire('S2','PC-B');
      if (teaching) {
        node('R5','router',228,300); node('S3','switch',139,300); pc('PC-C',50,300,30);
        wire('R2','R5',25); wire('R5','S3'); wire('S3','PC-C');
      }
    }
    return {version:1,topology:{nodes,links},settings,actions:[]};
  }

  // Discard derived data on import. The execution is always reconstructed from inputs.
  function cleanProject(value) {
    check(plain(value) && value.version===1 && plain(value.topology) && plain(value.settings),
      '请打开工作台保存的版本 1 工程 JSON');
    const input=value.topology;
    check(Array.isArray(input.nodes) && input.nodes.length<=32,'一次最多放置 32 台设备');
    check(Array.isArray(input.links) && input.links.length<=48,'一次最多连接 48 条链路');
    const nodes=input.nodes.map((node,i)=>{
      check(plain(node),'设备定义无效');
      const item=allowedKeys(node,['id','type','ip','bits','gateway']);
      item.x=integer(node.x??(85+i%7*135),0,4000,'横坐标');
      item.y=integer(node.y??(85+Math.floor(i/7)*110),0,2400,'纵坐标');
      return item;
    });
    const links=input.links.map(link=>{
      check(plain(link),'连线定义无效');
      check(link.warmLast===undefined || typeof link.warmLast==='boolean','预热配置无效');
      return allowedKeys(link,['id','a','b','mtu','backMtu','net','up','delay','warmLast']);
    });
    const hosts=nodes.filter(n=>n.type==='host').map(n=>n.id);
    const s={...defaults,...allowedKeys(value.settings,[...Object.keys(defaults),'source','target','fault'])};
    for (const [name,lo,hi,label] of [
      ['size',32,1500,'IP 总长'],['ttl',1,255,'TTL'],['period',1000,4000,'RIP 周期 / ms'],
      ['interval',200,1250,'发送间隔 / ms'],['count',1,60,'发送个数'],['kbps',64,10000,'PPP 速率 / kbit/s'],
      ['down',0,85000,'断开时刻 / ms'],['up',1,89000,'接通时刻 / ms']
    ]) integer(s[name],lo,hi,label);
    for (const k of ['df','cold','auto','lose','rip']) check(typeof s[k]==='boolean','开关值无效');
    if (s.auto) check(s.down<s.up,'恢复时刻需要晚于断开时刻');
    s.source??=hosts[0]??null;
    s.target??=hosts.find(id=>id!==s.source)??null;
    s.fault??=null;
    if (s.source!==null) check(hosts.includes(s.source),'请选择存在的源主机');
    if (s.target!==null) check(hosts.includes(s.target) && s.target!==s.source,'请指定另一台目的主机');
    if (s.fault!==null) check(links.some(l=>l.id===s.fault),'故障链路不存在');
    else s.auto=false;
    const raw=value.actions??[];
    check(Array.isArray(raw) && raw.length<=64,'手动操作最多 64 次');
    const actions=raw.map(e=>{
      check(plain(e) && links.some(l=>l.id===e.link) && typeof e.up==='boolean','手动链路操作无效');
      return {t:integer(e.t,0,90000,'操作时间'),link:e.link,up:e.up};
    }).sort((a,b)=>a.t-b.t);
    return {version:1,topology:{nodes,links},settings:s,actions};
  }

  function snapshot(net) {
    const routes={},arp={},fdb={};
    for (const device of net.routers) routes[device.name]=device.table();
    for (const device of [...net.routers,...net.hosts]) {
      arp[device.name]=[...device.cache.values()].map(x=>({...x}));
    }
    for (const sw of net.switches) fdb[sw.name]=[...sw.fdb].map(([mac,row])=>({mac,...row}));
    return {routes,arp,fdb};
  }

  // Empty and partly wired experiments are valid editing states.
  function simulate(input) {
    const spec=cleanProject(input), s=spec.settings;
    const clock=new C.Clock(-5200);
    const net=C.buildNetwork(spec.topology,clock), {plan,routers,links,nodes,hosts}=net;
    const source=s.source===null?null:nodes[s.source], target=s.target===null?null:nodes[s.target];
    const ready=!!source && !!target;
    const same=ready && C.sameNet(source.nic.ip,target.nic.ip,source.nic.bits);
    const gateway=ready && !same ? routers.find(r=>[...r.ports.values()].some(p=>p.ip===source.gateway)) : null;
    if (!ready) plan.warnings.push('至少放置两台主机，再连接设备并选择通信端点');
    for (const link of Object.values(links)) link.kbps=link.medium==='p2p'?s.kbps:1000;
    const lanCount=Object.values(links).filter(l=>l.medium==='lan').length;
    clock.arpTimeout=Math.max(1500,lanCount*210);
    clock.annotate=true;
    const outstanding=new Set();
    const waiting=()=>[...routers,...hosts].flatMap(d=>[...d.pending.values()].flat());
    // A bridge cannot infer a lost datagram from one flooded branch. Finish the
    // probe only once there are no live copies or unresolved packets anywhere.
    function settle(job) {
      if (!outstanding.size || !job.frame) return;
      const active=new Set(clock.queue.filter(j=>j.frame?.proto==='DATA').map(j=>j.frame.seq));
      for (const p of waiting()) if (p[9]===17) active.add(C.view(p).getUint16(4));
      for (const key of target.reassembly.groups.keys()) active.add(Number(key.split('/').at(-1)));
      for (const seq of outstanding) if (!active.has(seq)) {
        const last=clock.log.at(-1);
        const why=last?.kind==='SWITCH' && !last.outputs.length?'交换机无可用出口':
          last?.kind==='WIRE_DROP'?last.message:'无后续可用转发路径';
        clock.record('DROP',job.frame.to,why,{seq});
      }
    }
    let visits=0;
    const step=()=>{
      check(++visits<=44000 && clock.log.length<48000,'仿真事件过多，请减少设备或发送次数');
      const job=clock.queue[0];
      clock.step();
      settle(job);
    };
    const go=t=>{
      while (clock.queue[0]?.t<=t) step();
      clock.run(t);
    };
    // Arm a one-shot drop at the first real split, even when the small MTU moves.
    let pending=null;
    const record=clock.record.bind(clock);
    clock.record=(kind,node,text,details={})=>{
      const event=record(kind,node,text,details);
      if (kind==='SEND') outstanding.add(event.seq);
      if (kind==='DELIVER' || kind==='DROP') outstanding.delete(event.seq);
      if (kind==='SPLIT' && s.lose && !pending) {
        pending={from:node,seq:details.seq,out:details.out,off:details.fragments[1].off};
      }
      return event;
    };
    if (s.lose) for (const link of Object.values(links)) {
      link.filter=(_bytes,info)=>{
        if (pending && !pending.used && info.proto==='DATA' && info.from===pending.from &&
            info.out===pending.out && info.seq===pending.seq && info.header.off===pending.off) {
          pending.used=true;
          return false;
        }
        return true;
      };
    }
    // Learn the alternative first so that equal-cost paths have a stable tie break.
    for (const edge of spec.topology.links) if (edge.warmLast && links[edge.id].up && links[edge.id].medium==='p2p') {
      const primary=links[edge.id];
      primary.up=false;
      clock.at(-2700,'WARM_PRIMARY',()=>primary.set(true,'预热'));
    }
    for (const r of routers) {
      if (s.rip) r.start(s.period);
      else r.announce=()=>{};
    }
    if (!s.cold) clock.at(-1650,'WARM_ARP',()=>{
      for (const h of hosts) {
        if (!h.nic.up) continue;
        if (h===source && same && C.network(h.nic.ip,24)===C.network(target.nic.ip,24)) {
          h.resolve(h.nic,target.nic.ip);
        } else if (routers.some(r=>[...r.ports.values()].some(p=>p.mac && p.ip===h.gateway))) {
          h.resolve(h.nic,h.gateway);
        }
      }
    });
    go(-1);
    const initial=snapshot(net);
    clock.log=[];
    const actions=s.auto?[{t:s.down,link:s.fault,up:false,source:'定时'},
      {t:s.up,link:s.fault,up:true,source:'定时'}]:[];
    for (const a of spec.actions) actions.push({...a,source:'手动'});
    actions.sort((a,b)=>a.t-b.t);
    for (const a of actions) clock.at(a.t,'ACTION',()=>links[a.link].set(a.up,a.source));
    const last=250+(s.count-1)*s.interval;
    let end=Math.min(96000,Math.ceil(Math.max(ready?last+2500:3000,(actions.at(-1)?.t??0)+s.period+500)/1000)*1000);
    if (ready) for (let i=0;i<s.count;i++) {
      const seq=i+1;
      clock.at(250+i*s.interval,'SEND #'+seq,()=>{
        source.send(seq,target.nic.ip,s.size,s.ttl,s.df);
      });
    }
    go(end);
    while (outstanding.size || clock.queue.some(job=>job.frame) || waiting().length ||
        hosts.some(h=>h.reassembly.groups.size)) {
      check(end<120000,'业务尚未排空，请提高链路速率或减少数据报数量');
      end+=500;
      go(end);
    }
    const events=clock.log;
    const context={now:end,period:s.period,source:s.source,target:s.target,fault:s.fault,
      gateway:gateway?.name??null,destination:target?.nic.ip??null,initial:initial.routes[gateway?.name]??[]};
    const metrics=C.analyzeRun(events,context);
    return {spec,plan,initial,context,end,events,metrics};
  }

  // Project state at a time cursor from recorded changes, never from the final table.
  function stateAt(run,time) {
    const t=Math.min(Math.max(Math.floor(time),0),run.end);
    const {plan,initial}=run;
    const routes={},arp={},fdb={},up={};
    for (const [id,rows] of Object.entries(initial.routes)) routes[id]=new Map(rows.map(r=>[r.prefix,r]));
    for (const [id,rows] of Object.entries(initial.arp)) arp[id]=new Map(rows.map(r=>[r.port+'/'+r.ip,r]));
    for (const [id,rows] of Object.entries(initial.fdb)) fdb[id]=new Map(rows.map(r=>[r.mac,r]));
    for (const link of Object.values(plan.links)) up[link.id]=link.up;
    const flying=[], recent=[];
    for (const e of run.events) {
      if (e.t>t) break;
      const id=e.node;
      if (e.kind==='LINK') {
        up[id]=e.up;
        const l=plan.links[id];
        if (!e.up) {
          for (let i=flying.length-1;i>=0;i--) if (flying[i].link===id) flying.splice(i,1);
          for (const [sw,port] of [[l.a,l.aPort],[l.b,l.bPort]]) if (fdb[sw]) {
            for (const [mac,row] of fdb[sw]) if (row.port===port) fdb[sw].delete(mac);
          }
        }
      }
      if (e.kind==='TX' && t<e.t+e.delay) flying.push(e);
      if (e.kind==='LEARN') fdb[id].set(e.mac,{mac:e.mac,port:e.port,time:e.t});
      if (e.kind==='SWITCH' && e.input) fdb[id].set(e.src,{mac:e.src,port:e.input,time:e.t});
      if (e.kind==='ARP' && e.mac) arp[id].set(e.port+'/'+e.ip,{port:e.port,ip:e.ip,mac:e.mac,expires:e.t+60000});
      if (e.kind==='ROUTE') routes[id].set(e.prefix,e.next);
      if (e.kind==='GC') routes[id].delete(e.prefix);
      if (e.kind==='RIP_RX') for (const d of e.decisions) {
        if (d.next && d.action==='refresh') routes[id].set(d.prefix,d.next);
      }
      if (e.t>=t-350 && ['DROP','SPLIT','REASSEMBLED','DELIVER','WIRE_DROP'].includes(e.kind)) recent.push(e);
    }
    for (const [id,entries] of Object.entries(routes)) {
      routes[id]=[...entries.values()].map(r=>{
        const port=plan.nodes[id].ports.find(p=>p.name===r.port);
        return {...r,active:r.metric<16 && !!up[port?.link]};
      });
    }
    for (const id of Object.keys(fdb)) fdb[id]=[...fdb[id].values()];
    for (const id of Object.keys(arp)) arp[id]=[...arp[id].values()].filter(r=>r.expires>t);
    const metrics=C.analyzeRun(run.events,{...run.context,now:t});
    return {t,up,flying,recent,routes,arp,fdb,metrics};
  }

  // Any later automated actions on the manually operated link are replaced.
  function toggleAt(input,link,t,up) {
    const spec=cleanProject(input),s=spec.settings;
    const actions=spec.actions.filter(a=>a.link!==link || a.t<=t);
    if (s.auto && s.fault===link) {
      if (s.down<=t) actions.push({t:s.down,link,up:false});
      if (s.up<=t) actions.push({t:s.up,link,up:true});
      s.auto=false;
    }
    actions.push({t,link,up});
    return cleanProject({...spec,actions});
  }

  function headerMath(header,ttl=header.ttl) {
    const bytes=Uint8Array.from(header.hex.split(' '),b=>parseInt(b,16));
    check(bytes.length===20,'IPv4 首部须为 20 字节');
    integer(ttl,1,255,'TTL');
    bytes[8]=ttl;
    const valid=C.checksum(bytes)===0;
    const old=C.view(bytes).getUint16(10);
    bytes[10]=bytes[11]=0;
    const steps=[],sum=C.checksum(bytes,steps);
    C.view(bytes).setUint16(10,sum);
    return {steps,sum,old,valid,bytes:C.dump(bytes),residue:C.checksum(bytes)};
  }
  Object.assign(C,{project,cleanProject,simulate,stateAt,toggleAt,headerMath});
})();

'use strict';
(() => {
  const C=sandbox.Campus;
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

'use strict';
(() => {
  const C=sandbox.Campus;
  // Walk next hops already installed by RIP. LAN tracing is only a drawing aid.
  function visiblePath(run,state) {
    const {plan,spec}=run, {source,target}=spec.settings, ids=new Map();
    const src=plan.nodes[source],dst=plan.nodes[target];
    if (!src || !dst) return ids;
    function lan(a,b,first=null) {
      if (!a || !b) return false;
      const q=[[a,[]]],seen=new Set([a]);
      for (const [current,path] of q) {
        if (current===b) {
          for (const [link,id] of path) ids.set(link,id);
          return true;
        }
        for (const p of plan.nodes[current].ports) {
          if (!state.up[p.link] || (current===a && first && p.name!==first)) continue;
          if (seen.has(p.peer) || (p.peer!==b && plan.nodes[p.peer].type!=='switch')) continue;
          seen.add(p.peer);
          q.push([p.peer,[...path,[p.link,current]]]);
        }
      }
      return false;
    }
    if (C.sameNet(src.ip,dst.ip,src.bits)) { lan(src.id,dst.id); return ids; }
    if (!C.sameNet(src.ip,src.gateway,src.bits)) return ids;
    let current=run.context.gateway;
    if (!lan(src.id,current)) return ids;
    const seen=new Set();
    while (current && !seen.has(current)) {
      seen.add(current);
      const best=state.routes[current]?.filter(r=>{
        const [net,bits]=r.prefix.split('/');
        return r.active && C.network(dst.ip,+bits)===net;
      }).sort((a,b)=>+b.prefix.split('/')[1]- +a.prefix.split('/')[1] || a.metric-b.metric)[0];
      if (!best) break;
      if (!best.peer) {lan(current,dst.id,best.port);break;}
      const out=plan.nodes[current].ports.find(p=>p.name===best.port);
      if (!out || !state.up[out.link]) break;
      ids.set(out.link,current);
      current=best.peer;
    }
    return ids;
  }
  C.visiblePath=visiblePath;
})();
'use strict';
(() => {
  const C=sandbox.Campus;
  const prefix='192.168.20.0/24';
  const colors=['#282828','#515151','#6c6c6c'];
  const sec=t=>(t/1000).toFixed(3);
  const mark=(x,y,txt,c='#242424',size=17)=>`<text x="${x}" y="${y}" text-anchor="middle" font-size="${size}" font-weight="600" fill="${c}">${txt}</text>`;
  const clamp=v=>Math.max(0,Math.min(1,v));
  const routers=['R1','R2','R3','R4','R5','R6','R7'];
  const route=(state,id)=>state.routes[id].find(r=>r.prefix===prefix);

  // Only this fixed, versioned lesson uses the annotations. Paths, packets and
  // route decisions are taken from the simulator's log, never from the captions.
  function prepare() {
    const r=C.simulate(C.project('dual'));
    const changes=r.events.filter(e=>e.kind==='ROUTE' && e.prefix===prefix);
    const split=r.events.filter(e=>e.kind==='SPLIT');
    const incoming=r.events.filter(e=>e.kind==='RIP_RX' && e.node==='R1');
    const byId=Object.fromEntries(r.spec.topology.nodes.map(n=>[n.id,n]));
    return {r,changes,split,incoming,byId};
  }
  function graph(data,state,detail) {
    const {r,byId,changes,split}=data,t=state.t;
    const path=C.visiblePath(r,state);
    let links='',nodes='',motion='';
    for(const l of r.spec.topology.links){
      const a=byId[l.a],b=byId[l.b],x=(a.x+b.x)/2,y=(a.y+b.y)/2;
      const up=state.up[l.id],from=path.get(l.id);
      const c=!up?'#ba3021':from?'#515151':'#dedede';
      const dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy),dir=from===l.a?1:-1;
      const line=`M${a.x} ${a.y}L${b.x} ${b.y}`;
      links+=`<path d="${line}" fill="none" stroke="${c}" stroke-width="${from?3:2}" stroke-dasharray="${up?'none':'10 7'}"/>`;
      if(from) {
        const fx=x+dir*dx*(.5-42/len),fy=y+dir*dy*(.5-42/len);
        links+=`<path d="M-6-6L6 0L-6 6Z" fill="${c}" transform="translate(${fx} ${fy}) rotate(${Math.atan2(dir*dy,dir*dx)*180/Math.PI})"/>`;
      }
      if(!up) links+=`<g transform="translate(${x} ${y})"><circle r="14" fill="#ba3021" stroke="white" stroke-width="3"/><path d="M-5-5L5 5M-5 5L5-5" stroke="white" stroke-width="3"/></g>`;
      if(l.id==='R1-R7'||l.id==='R2-R3'||l.id==='R4-R5'){
        const label=l.id==='R1-R7'?'直连主路':l.id==='R2-R3'?'北线 · MTU 620 B':'南线';
        links+=mark(x,l.id==='R2-R3'?y+60:y-32,label+(up?'':' · 已断开'),up&& !from?'#515151':c,17);
      }
    }
    for(const n of Object.values(byId)){
      const id=n.id,isR=n.type==='router';
      const last=changes.findLast(e=>e.t<=t&&e.node===id);
      const on=state.flying.some(e=>e.from===id&&e.proto==='DATA');
      const icon=isR?'rtIcon':n.type==='host'?'pcIcon':'swIcon';
      const top=n.y<130;
      nodes+=`<g transform="translate(${n.x} ${n.y})">`;
      if(on) nodes+='<circle r="33" fill="#f4f4f4"/>';

      nodes+=`<use href="#${icon}" transform="scale(.92)"/>`+mark(0,top?-32:48,id,'#242424',19);
      if(n.type==='host') nodes+=mark(0,70,r.plan.nodes[id].ip,'#515151',14);
      nodes+='</g>';
    }
    for(const e of state.flying){
      const rip=e.proto==='RIP',business=e.proto==='DATA';
      if(rip&&!detail.rip)continue;
      const a=byId[e.from],b=byId[e.to],q=clamp((t-e.t)/e.delay);
      const dx=b.x-a.x,dy=b.y-a.y,d=Math.hypot(dx,dy);
      const h=e.header,frag=business&&(h.mf||h.off>0);
      const parts=frag?split.find(p=>p.seq===e.seq).fragments:null;
      const index=frag?parts.findIndex(f=>f.off===h.off):0;
      const c=rip?'#515151':business?colors[index]:'#515151';
      // Separate directions and adjacent fragments, including on short LAN links.
      const lane=rip?17:frag?(index-1)*30:0;
      const point=u=>[a.x+(32+u*(d-64))*dx/d-lane*dy/d,a.y+(32+u*(d-64))*dy/d+lane*dx/d];
      const [x,y]=point(q),[px,py]=point(Math.max(0,q-.30));

      const badge=rip?'RIP':frag?String(h.off):business?'#'+e.seq:e.proto;
      motion+=`<path d="M${px} ${py}L${x} ${y}" stroke="${c}" stroke-width="7" stroke-linecap="round" opacity=".32"/>
        <g transform="translate(${x} ${y})" data-moving="${e.proto}"><title>${e.from} → ${e.to} · ${e.message}</title>
        <rect x="-22" y="-13" width="44" height="26" rx="6" fill="${c}" stroke="white" stroke-width="2"/>
        ${mark(0,5,badge,'white',14)}</g>`;
    }
    if(detail.fault){
      const broken=r.events.findLast(e=>e.kind==='LINK'&&!e.up&&e.t<=t&&t-e.t<155);
      if(broken){
        const l=r.plan.links[broken.node],a=byId[l.a],b=byId[l.b],q=(t-broken.t)/155;
        const center=`translate(${(a.x+b.x)/2} ${(a.y+b.y)/2})`;
        motion+=`<g transform="${center}" stroke="#ba3021" opacity="${1-q}" fill="none">
          <circle r="${17+q*42}" stroke-width="3"/>${Array.from({length:8},(_,i)=>`<path transform="rotate(${45*i})" d="M${20+q*43} 0h9" stroke-width="3"/>`).join('')}</g>`;
      }
    }
    const lost=state.recent.findLast(e=>e.kind==='DROP');
    if(lost && t-lost.t<270 && detail.fault) {
      const a=byId[lost.node];
      const q=(t-lost.t)/270;
      motion+=`<g transform="translate(${a.x} ${a.y+64+q*30})" opacity="${Math.min(1,2-2*q)}"><rect x="-61" y="-15" width="122" height="30" fill="#f4f4f4" rx="8"/>${mark(0,6,'× #'+lost.seq+' 丢弃','#ba3021')}</g>`;
    }
    return links+nodes+motion;
  }

  function processView(data,state,focus,detail){
    const {r,split,changes,incoming}=data,t=state.t,m=state.metrics;
    const box=(title,body,note)=>`<div class="du-title">${title}</div>${body}<div class="du-note">${note}</div>`;
    const flow=(values,index)=>'<div class="du-flow">'+values.map((v,i)=>`<span class="${i===index?'now':i<index?'done':''}">${v}</span>`).join('<i>→</i>')+'</div>';
    if(detail[focus.category] && focus.category==='ip'){
      const tx=r.events.filter(e=>e.kind==='TX'&&e.seq===1&&e.t<=t);
      const h=tx.at(-1)?.header;
      return box('原报 #1　·　逐跳更新首部',flow(['PC-A','S1','R1','R7','S2','PC-B'],m.received?5:tx.length-1),
        h?`TTL　${h.ttl}　　 首部校验和　0x${C.hex(h.sum)}　　 ${tx.at(-1).from} 发出 · 交换机不减 TTL`:'源地址与目的地址分属两个 /24 网段，首帧交给网关。');
    }
    if(detail.fault && focus.category==='fault' && !focus.seq){
      const fail=r.events.find(e=>e.kind==='DROP'&&e.seq===7);
      const tx=r.events.filter(e=>e.kind==='TX'&&e.proto==='DATA'&&e.seq===7&&e.t<=t);
      return box('R1　·　主路端口检测',flow(['端口断开','度量 16','原报 #7','丢弃'],t<3000?-1:t>=fail.t?3:tx.length?2:1),
        t<3000?'主路正常。':t<fail.t?'R1 还没有学到替代路径。':'原报 #7 到达 R1 时无可用路由。');
    }
    if(detail[focus.category] && (focus.category==='split'||focus.category==='fault'&&focus.seq===14)){
      const e=split.find(e=>e.seq===focus.seq&&e.t<=t);
      if(!e)return box('原报 #'+focus.seq+'　·　前往北线出口',flow(['PC-A','S1','R1','R2'],Math.max(0,(m.packets.find(p=>p.seq===focus.seq)?.path.length||1)-1)),'原报长 1500 B，R2 出口最多容纳 620 B。');
      const events=r.events.filter(v=>v.seq===e.seq && v.t<=t);
      const buf=events.filter(v=>v.kind==='BUFFER');
      const cut=!state.up['R2-R3'];
      const expand=clamp((t-e.t)/25);
      const cells=e.fragments.map((f,i)=>{
        const sent=events.some(v=>v.kind==='TX'&&v.node==='R2'&&v.header.off===f.off);
        const arrived=buf.some(v=>v.header.off===f.off);
        const status=arrived?'已收':cut?'中断':sent?'在途':'排队';
        const c=cut?'#ba3021':colors[i];
        return `<div style="flex:${f.len-20};transform:translateY(${(1-expand)*5}px);border-color:${c};color:${arrived?'white':c};background:${arrived?c:'#fff'}">${f.len-20} B · ${status}</div>`;
      }).join('');
      return box('原报 #'+e.seq+'　·　'+(cut?'链路中断':buf.length===3?'PC-B 重组完成':'PC-B 已收 '+buf.length+' / 3 片'),
        '<div class="du-parts" style="gap:'+(expand*9)+'px">'+cells+'</div>',cut?'前两片已发出，第三片还在排队。三片都无法抵达 R3。':'载荷按 8 B 对齐　·　片偏移 '+e.fragments.map(f=>f.off).join(' / ')+'　·　首部不计入偏移');
    }
    if(detail[focus.category] && (focus.category==='rip'||focus.category==='repair')){
      const v=changes.findLast(e=>e.node==='R1'&&e.t<=t);
      const pending=state.flying.find(e=>e.proto==='RIP'&&e.to==='R1'&&e.from===focus.peer);
      const rx=incoming.findLast(e=>e.peer===focus.peer&&e.t<=t&&e.t>=focus.start);
      const d=rx?.decisions.find(d=>d.prefix===prefix);
      const label=focus.peer+' → R1　·　距离向量更新';
      if(d) return box(label,flow(['通告 '+d.reported,'链路代价 +1','候选 '+d.candidate,'本地 '+d.next.metric],Math.min(3,Math.floor((t-rx.t)/42))),
        d.candidate===16?'度量 16 表示不可达，候选值以 16 为上限。':sec(rx.t)+' s　'+d.reason);
      return box(label,flow(['邻居通告','接收','计算度量','更新表项'],pending?0:-1),
        pending?'报文在途，R1 仍保留上一次的路由状态。':'等待邻居通告。当前度量 '+(v?.next.metric??2)+'，直连目的网段计为 1。');
    }
    const v=changes.findLast(e=>e.t<=t&&e.node==='R1');
    return box('R1　·　到目的网段的度量变化',flow([String(route({routes:r.initial.routes},'R1').metric),...changes.filter(e=>e.node==='R1'&&e.t<=t).map(e=>String(e.next.metric))],changes.filter(e=>e.node==='R1'&&e.t<=t).length),
      v?sec(v.t)+' s　'+v.message:'直连网段度量为 1，每经一个邻居加 1，16 表示不可达。');
  }
  C.dualLesson={prepare,graph,processView,route,routers,sec,prefix};
})();

'use strict';
(() => {
  const C=sandbox.Campus;
  const {prepare,graph,processView,routers,route,sec,prefix}=C.dualLesson;
  const options={ip:'逐跳首部',rip:'RIP 选路',split:'分片重组',fault:'断链丢包',repair:'恢复回切'};
  // Each pair maps a simulation-time interval to a presentation duration.
  // The clock never skips an event when a detail layer is disabled.
  const chapters=[
    [0,'ip','主路转发','PC-A 将原报交给 R1，经过 R7 到达目的网段。',[[250,700],[600,3800],[850,950]]],
    [850,'','直连主路','R1 的下一跳是 R7。交换机转发帧，路由器转发 IP 报文。',[[2950,1800]]],
    [2950,'fault','第一次断链','R1 直接连接故障端口，可以立即撤销原路由。',[[3000,450],[3260,1350],[3376,1080],[3600,1200],[3880,500]]],
    [3880,'rip','第一次改道','R1 等待可达的邻居通告，比较到达目的 LAN 的代价。',[[4000,600],[4053,2000],[4250,1850]],'R2'],
    [4250,'split','北线分片','报文经过 R2 的小 MTU 出口，观察三片依次发送和重组。',[[4474,1550],[4514,1750],[4544,1200],[4726,2400],[4746,780],[4750,650],[5060,1480]],9],
    [5060,'','北线转发','备用路径经 R2、R3 到达 R7，原报在 R2 才分成三片。',[[6750,1550]]],
    [6750,'fault','第二次断链','注意 R2 出口。此时 R1 与 R2 的链路仍然正常。',[[6974,1100],[7000,1330],[7052,2200],[7064,500],[7400,1150]],14],
    [7400,'rip','第二次改道','R1 改从南线学习路径。比较 R4 通告的距离和 R1 的本地度量。',[[8000,1100],[8053,1900],[8250,1800],[8820,3100]],'R4'],
    [8820,'','南线转发','R1 经 R4、R5、R6 到达 R7。路径更长，沿途无需分片。',[[10950,1900]]],
    [10950,'repair','北线恢复','R2 与 R3 重新连通，R1 收到更短的路径后切回北线。',[[11000,400],[11105,1750],[11250,1450],[11760,1800]],'R2'],
    [11760,'','等待主路','北线已恢复，R1 继续使用 R2，直到主路给出更低的度量。',[[13950,1350]]],
    [13950,'repair','主路回切','R7 重新通告直连目的网段，R1 恢复经 R7 转发。',[[14000,420],[14053,1500],[14250,1450],[14600,1400]],'R7'],
    [14600,'','结果核对','检查交付数与丢失数；每份原报只统计一次。',[[16100,1500],[19000,2300]]]
  ].map(([start,category,name,note,points,arg])=>({start,category,name,note,points,peer:typeof arg==='string'?arg:null,seq:typeof arg==='number'?arg:null}));
  function timeline(detail){
    let elapsed=0;
    const rows=[{t:0,at:0}];
    for(const chapter of chapters){
      let t0=chapter.start;
      for(const [t,ms] of chapter.points){
        elapsed+=!chapter.category||detail[chapter.category]?ms:Math.min(ms,(t-t0)*1.25);
        rows.push({t,at:elapsed});t0=t;
      }
    }
    function lerp(v,a,b){
      const j=rows.findIndex(k=>k[a]>=v);
      if(j<0)return rows.at(-1)[b];
      if(!j)return 0;
      const l=rows[j-1],h=rows[j];
      return l[b]+(v-l[a])*(h[b]-l[b])/(h[a]-l[a]);
    }
    return {duration:elapsed,toTime:v=>lerp(v,'at','t'),toPlay:t=>lerp(t,'t','at')};
  }
  Object.assign(C.dualLesson,{timeline,chapters,options});
})();
'use strict';
(() => {
  const C=sandbox.Campus,L=C.lessons;
  const names=['IPv4 数据报封装','首部校验和','子网掩码','ARP 地址解析','RIP 路由学习','RIP 故障恢复','逐跳转发','分片与重组','出口拥塞','综合仿真'];
  const num=i=>String(i+1).padStart(2,'0');
  const hex=n=>'0x'+C.hex(n);
  const table=(heads,rows,highlight=-1)=>`<div class="cl-scroll"><table><thead><tr>${heads.map(h=>'<th>'+h+'</th>').join('')}</tr></thead><tbody>${rows.map((row,i)=>`<tr class="${i===highlight?'hi':''}">${row.map(v=>'<td>'+v+'</td>').join('')}</tr>`).join('')}</tbody></table></div>`;
  const formula=(txt,sub='')=>`<div class="cl-form"><b>${txt}</b><span>${sub}</span></div>`;
  const svg=(content,h=210)=>`<svg class="cl-diagram" viewBox="0 0 940 ${h}" role="img" aria-label="网络事件动画">${content}</svg>`;
  const text=(x,y,label,color='#242424',size=17)=>`<text x="${x}" y="${y}" text-anchor="middle" font-weight="600" font-size="${size}" fill="${color}">${label}</text>`;
  const icon=(x,y,id,active=false)=>`<g transform="translate(${x} ${y})">${active?'<circle r="36" fill="#f4f4f4"/>':''}<use href="#${id.startsWith('PC')?'pcIcon':id[0]==='R'?'rtIcon':'swIcon'}" transform="scale(.91)"/>${text(0,51,id)}</g>`;
  const line=(a,b,color='#dedede',broken=false)=>`<path d="M${a.join(' ')} L${b.join(' ')}" stroke="${color}" stroke-width="2.5" stroke-dasharray="${broken?'8 6':'none'}"/>`;
  function packet(a,b,q,label,c,lane=0){
    const dx=b[0]-a[0],dy=b[1]-a[1],d=Math.hypot(dx,dy);
    const p=(Math.min(62,d*.43)+q*(d-2*Math.min(62,d*.43)))/d;
    return `<g transform="translate(${a[0]+dx*p} ${a[1]+dy*p+lane})"><rect x="-35" y="-14" width="70" height="28" rx="7" fill="${c}" stroke="#fff" stroke-width="2"/>${text(0,5,label,'white',15)}</g>`;
  }
  const stage=(name,desc,a=0,b=a,ms=2600)=>({name,desc,a,b,ms});
  const choose=(label,key,list)=>({label,key,list});
  const ttlControl=choose('初始 TTL','ttl',[[64,64],[8,8],[2,2],[1,1]]);
  const sizeControl=choose('总长','size',[[1500,'1500 B'],[620,'620 B'],[500,'500 B']]);
  function rip(o){
    const data=L.learn(o.reverse),{changes,prefix,at,reports}=data;
    const ids=['R1','R2','R3','R4'], x=n=>134+224*ids.indexOf(n);
    const stages=[stage('只有直连路由','观察目的网段。空白项表示尚未学到路径，只有连接该网段的路由器知道距离。',-1,-1,2100)];
    for(const r of changes){
      const d=r.decision;
      stages.push(stage(r.from+' 通告给 '+r.to,`${r.from} 把自己到目的网段的度量 ${d.reported} 发给相邻路由器。向学习来源回告 16，表示这条路径不可达。`,r.start,r.end-1,2350));
      stages.push(stage(r.to+' 写入路由表',`${r.to} 第一次收到这条可达路由，把 ${r.from} 记为下一跳。路由变化立即触发新通告，无需等待下一个周期。`,r.end,r.end,2600));
    }
    const last=changes.at(-1).end;
    stages.push(stage('毒性逆转','沿来路回告度量 16，避免邻居把自己提供的路径再学回来。本地仍保留真实的可达路由。',last,last+52));
    stages.push(stage('周期复核','启动两秒后再次交换距离向量。比较两个方向的通告度量。',2000,2052,2800));
    stages.push(stage('路由已经稳定','没有更短的候选路径。当前下一跳的相同度量通告只刷新计时器，不会重复新增路由。',2053,2053,3000));
    const hops=data.probe.filter(e=>e.kind==='TX'&&e.from.startsWith('R')&&e.to.startsWith('R'));
    const delivered=data.probe.find(e=>e.kind==='DELIVER');
    for(const hop of hops){
      const a=at(hop.t).table[hop.from];
      stages.push(stage('验证 '+hop.from+' → '+hop.to,hop.from+' 查找目的网段，按刚学到的路由从 '+a.port+' 发往 '+a.peer+'。传播方向与路由学习相反。',hop.t,hop.t+hop.delay-1,1800));
    }
    stages.push(stage('目的主机交付',delivered.node+' 收到原报。4 台路由器各减一次 TTL，两端交换机不改变它。',delivered.t));
    return {question:'路由器一开始只知道直连网段，最远端怎么学到路径？',controls:[choose('目的网段','reverse',[[false,'右侧 LAN · 20'],[true,'左侧 LAN · 10']])],stages,
      draw(i,t,q,detail){
        const live=at(t),lastRx=changes.findLast(e=>e.end<=t);
        let s=line([43,99],[897,99]);
        for(const [j,id] of ids.entries()){
          const r=live.table[id],xx=x(id);
          s+=icon(xx,99,id,!!r)+text(xx,39,r?'度量 '+r.metric:'未学习',r?'#242424':'#515151',19);
          if(j===0||j===3)s+=text(j?895:45,129,j?'LAN B':'LAN A','#515151',14);
        }
        for(const f of live.flying){
          const d=f.decision;
          if(!detail&&d.reverse&&live.flying.some(f=>!f.decision.reverse))continue;
          const dir=x(f.to)>x(f.from)?1:-1;
          s+=packet([x(f.from),99],[x(f.to),99],(t-f.start)/(f.end-f.start),(dir<0?'← ':'')+d.reported+(dir>0?' →':''),d.reverse?'#515151':'#515151',dir*21);
        }
        const probe=hops.find(h=>h.t<=t&&t<h.t+h.delay);
        if(probe)s+=packet([x(probe.from),99],[x(probe.to),99],(t-probe.t)/probe.delay,'IP #1','#515151');
        const r=i%2===0&&i>0&&i<=6?lastRx:null;
        const note=probe?formula('500 B　·　TTL '+probe.header.ttl+'　·　'+hex(probe.header.sum),'数据报查表转发'):t>=delivered.t?formula(delivered.node+'　·　收到 '+delivered.payload+' B 应用数据','最终 TTL '+delivered.header.ttl):r?formula(r.to+'　'+r.decision.reported+' + 1 = '+r.decision.candidate,'下一跳 '+r.from+'　·　'+r.packet.src):
          formula('目标 '+prefix,t<0?'启动前 · 只看直连项':t>=2000?'周期通告 · 直连网段计为 1':'度量 16 表示不可达');
        const rows=ids.map(id=>{
          const a=live.table[id];
          return [id,a?a.peer||'直连':'—',a?.metric??'—',a?.port??'—',a?a.via||'本地接口':'尚未学习'];
        });
        const report=r||live.flying.find(f=>!f.decision.reverse)||live.flying[0]||reports.findLast(f=>!f.decision.reverse&&f.end<=t);
        const label=r?'刚收到':live.flying.includes(report)?'发送中':'最近收到';
        const entry=report?.packet;
        const bytes=entry&&detail?`<div class="cl-raw">${label}　${report.from} → ${report.to}　${report.reason}通告　·　RIPv2 Response　·　UDP 520　·　4 B 首部 + ${entry.entries.length} × 20 B 路由项<br><code>${entry.hex.slice(0,11)}　${entry.hex.slice(12)}</code></div>`:'';
        const evidence=t>2053?'<div class="cl-raw">实际发送路径　'+data.probe.filter(e=>e.kind==='TX'&&e.t<=t).map(e=>e.from).concat(t>=delivered.t?[delivered.node]:[]).join(' → ')+'</div>':bytes;
        return svg(s,175)+note+table(['路由器','下一跳','度量','出接口','下一跳地址'],rows,ids.indexOf(probe?.from||r?.to))+evidence;
      }};
  }
  function header(o,check){
    const h=L.run({size:o.size,ttl:o.ttl,count:1,auto:false}).events.find(e=>e.kind==='SEND').header;
    const math=C.headerMath(h),w=math.steps;
    const fields=[[4,'版本',4,0],[4,'IHL',5,0],[8,'DS / ECN',h.tos,0],[16,'总长度',h.len+' B',0],
      [16,'标识',h.id,1],[3,'标志','000',1],[13,'片偏移',0,1],[8,'TTL',h.ttl,2],[8,'协议','17',2],[16,'校验和',hex(h.sum),5],[32,'源 IP',h.src,3],[32,'目的 IP',h.dst,4]];
    const stages=check?[stage('清零校验字段','把第 10、11 字节置零。每次取两个字节，按网络字节序组合成一个 16 位字。'),
      ...w.map((x,j)=>stage('累加第 '+(j+1)+' 个字',x.raw>65535?'出现第 17 位进位。把它加回低 16 位，得到折叠和。':'本次相加没有溢出，保留低 16 位作为下一次累加的输入。',0,0,x.raw>65535?3100:1550)),
      stage('取反并写回','将最终的 16 位折叠和逐位取反，填回首部。'),stage('接收方验算','保留校验字段再计算一次，折叠和应为 0xFFFF。首部校验不覆盖 UDP 载荷。')]:
      [stage('写入版本和长度','版本 4，IHL 为 5，表示 5 × 4 = 20 字节。总长度包括首部和载荷。'),
       stage('填写分片信息','标识用于区分原报。当前允许分片，原报尚未分片，所以标志和片偏移均为零。'),
       stage('设置 TTL 与协议','TTL 限制转发次数，协议号 17 表示 UDP。'),
       stage('填入源地址','从发送端 PC-A 的网卡取得 IPv4 地址。'),
       stage('填入目的地址','目的地址是 PC-B 的 IP。即使第一帧发往网关，该字段仍指向 PC-B。'),
       stage('写回校验和','首部填好后计算反码校验和，再将其写回。可切换到实验 02 复算。'),
       stage('封装完成','UDP 首部占 8 B。加上 IPv4 首部和应用数据，就得到本次 IP 总长度。')];
    return {question:check?'16 位累加产生的第 17 位进位，应该放在哪里？':'一份 UDP 数据怎样装入 IPv4 数据报？',controls:[sizeControl,ttlControl],stages,
      draw(i,t,q,detail){
        let bit=0;
        const cells=fields.map(([n,label,value,k])=>{
          const start=bit;bit+=n;
          const hot=check?(i===0||i>10?k===5:start<i*16&&bit>(i-1)*16):i===k;
          const v=check&&k===5&&i<11?'0x0000':!check&&i<k?'—':value;
          return `<div class="${hot?'cl-hot':''}" style="grid-column:span ${n}">${label}<b>${v}</b></div>`;
        }).join('');
        const grid='<div class="cl-scroll"><div class="cl-bits">'+Array.from({length:32},(_,j)=>'<small>'+j+'</small>').join('')+cells+'</div></div>';
        if(!check)return grid+formula('20 B　+　8 B　+　'+(h.len-28)+' B　=　'+h.len+' B','IPv4 首部　＋　UDP 首部　＋　应用数据')+(detail&&i>=5?'<div class="cl-raw">网络字节序　<code>'+h.hex+'</code></div>':'');
        const v=w[i-1];
        let line=i===0?formula('0x0000','累加器初始值'):i===11?formula('~'+hex(w.at(-1).sum)+' = '+hex(math.sum),'按位取反'):i===12?formula('折叠和 '+hex((~math.residue)&65535),math.valid?'校验通过':'校验失败'):
          formula(hex(w[i-2]?.sum||0)+' + '+hex(v.word)+' = 0x'+C.hex(v.raw,5),'低 16 位 '+hex(v.raw&65535)+'　＋　进位 '+(v.raw>>>16)+'　＝　'+hex(v.sum));
        const words=w.map((x,j)=>`<span class="${i-1===j?'cl-hot':''}">${C.hex(j===5&&i>=11?math.sum:x.word)}</span>`).join('');
        return grid+line+(detail?'<div class="cl-words">'+words+'</div>':'');
      }};
  }
  function mask(o){
    const src='192.168.10.10',dst='192.168.20.10',m=C.ip(C.mask(o.bits));
    const a=C.network(src,o.bits),b=C.network(dst,o.bits);
    const bin=ip=>ip.split('.').map(x=>(+x).toString(2).padStart(8,'0')).join('');
    const list=[['源地址',src],['掩码',m],['源网络',a],['目的地址',dst],['目的网络',b]];
    return {question:'发给对方，还是先交给网关？',controls:[choose('试算前缀','bits',[16,20,24,28].map(n=>[n,'/'+n]))],
      stages:[stage('展开两个地址','每个 IPv4 地址共 32 位。青色底纹标出由前缀长度决定的网络位。'),stage('展开子网掩码','掩码前 '+o.bits+' 位是 1，剩余位是 0。'),
      stage('源地址按位与','掩码为 1 时保留原位，为 0 时结果为 0。',0,0,3600),stage('目的地址按位与','使用主机 A 配置的相同掩码，计算目的网络号。',0,0,3600),
      stage('比较网络号',a===b?'源主机会直接 ARP 查询 PC-B。若两者仍隔着路由器，广播无法到达，错误的掩码会导致超时。':'网络号不同，PC-A 应解析网关 192.168.10.1 的 MAC 地址。')],
      draw(i,t,q,detail){
        const rows=list.map(([label,ip],j)=>{
          const step=[0,1,2,0,3][j],active=step===i&&i>=2;
          const n=step>i?0:active?Math.min(32,Math.floor(q*43)+1):32;
          return `<div class="cl-binary"><b>${label}</b>${[0,8,16,24].map(k=>'<div>'+bin(ip).slice(k,k+8).split('').map((v,l)=>`<i class="${l+k<o.bits?'network':''} ${active&&l+k===n-1?'cl-hot':''}">${l+k<n?v:'·'}</i>`).join('')+'</div>').join('')}<code>${n===32?ip:'…'}</code></div>`;
        });
        return '<div class="cl-scroll">'+rows.join('')+'</div>'+formula(i===4?a+(a===b?' = ':' ≠ ')+b:'地址 AND 掩码 → 网络号',i===4?a===b?'尝试直达':'经默认网关转发':detail?'逐位计算　·　1 AND 1 = 1，其余组合均为 0':'试算不会修改工作台工程');
      }};
  }



  function arp(){
    const r=L.run({cold:true,count:1,auto:false},true);
    const coords={'PC-A':[96,109],S1:[404,109],R1:[808,62],'PC-C':[808,205]};
    const names=['广播请求','交换机泛洪','网关单播应答','查 MAC 表转发','缓存命中并发包'];
    const notes=['PC-A 只知道网关的 IP，先广播查询网关的 MAC。','S1 学习源 MAC，然后从另外两个端口各转发一份。','只有 R1 拥有被查询的地址。PC-C 收到广播，但不应答。','S1 学到网关的 MAC，按先前记录的端口单播给 PC-A。','PC-A 保存网关地址映射，释放等待的 IP 报文。目的 IP 仍为 PC-B。'];
    const tx=r.events.filter(e=>e.kind==='TX'&&e.t>=250&&e.t<517);
    const times=[...new Set(tx.map(e=>e.t))];
    return {question:'跨网段发送时，为什么要先广播寻找网关？',
      stages:times.map((a,i)=>stage(names[i],notes[i],a,(times[i+1]||517)-1)),
      draw(i,t,q,detail){
        const frames=tx.filter(e=>e.t<=t&&t<e.t+e.delay);
        const f=frames[0]||tx.findLast(e=>e.t<=t)||tx[0];
        let s=['PC-A','R1','PC-C'].map(id=>line(coords[id],coords.S1)).join('');
        for(const [id,p] of Object.entries(coords))s+=icon(...p,id,frames.some(e=>e.from===id));
        for(const e of frames)s+=packet(coords[e.from],coords[e.to],(t-e.t)/e.delay,e.arp?.op===1?'请求':e.arp?'应答':'IP #1',e.arp?.op===1?'#515151':e.arp?'#515151':'#515151');
        const live=C.stateAt(r,t);
        return svg(s,275)+formula(f.smac+' → '+f.dmac,detail?'源 MAC　→　目的 MAC　·　'+(f.arp?'ARP':'IPv4 封装在以太网帧内'):'以太网帧')+
          table(['设备','当前记录'],[['S1 转发表',live.fdb.S1.map(x=>x.mac+' / '+x.port).join('　')||'尚未学习'],['PC-A 的 ARP 缓存',live.arp['PC-A'].map(x=>x.ip+' → '+x.mac).join('　')||'等待应答']]);
      }};
  }
  function forward(o){
    const events=L.run({count:1,ttl:o.ttl,auto:false}).events.filter(e=>e.seq===1);
    const tx=events.filter(e=>e.kind==='TX');
    const end=events.at(-1);
    const ids=['PC-A','S1','R1','R4','S2','PC-B'],point=id=>[64+ids.indexOf(id)*162,87];
    const stages=tx.map(e=>stage(e.from+' → '+e.to,
      e.proto==='ICMP'?'原报的 TTL 已耗尽，路由器生成新的 ICMP 超时报文，沿回程路径通知 PC-A。':
      e.from[0]==='R'?'路由器查表、递减 TTL 并重算校验和。下一跳是 '+e.to+'。':
      e.from[0]==='S'?'交换机查 MAC 地址表，只转发帧，IP 首部保持不变。':'主机把第一帧交给网关。观察 IP 目的地址和 TTL。',e.t,e.t+e.delay-1,2000));
    stages.push(stage(end.kind==='DELIVER'?'完整交付':'收到差错通知',end.message,end.t));
    return {question:'什么设备会让 TTL 减 1？把初始值设为 2 会发生什么？',controls:[ttlControl],stages,
      draw(i,t,q,detail){
        const f=tx[i],rr=tx.slice(0,i+1),last=rr.at(-1);
        let s=line(point('PC-A'),point('PC-B'));
        for(const id of ids)s+=icon(...point(id),id,f?f.from===id:id===end.node);
        if(f)s+=packet(point(f.from),point(f.to),q,f.proto==='ICMP'?'ICMP':'#1',f.proto==='ICMP'?'#ba3021':'#515151');
        return svg(s,165)+formula('TTL '+last.header.ttl+'　·　'+hex(last.header.sum),last.header.src+' → '+last.header.dst)+
          table(['发送方','下一跳','报文','TTL','校验和',...(detail?['链路封装']:[])],rr.map(e=>[e.from,e.to,e.proto==='ICMP'?'ICMP 11/0':'UDP',e.header.ttl,hex(e.header.sum),...(detail?[e.medium==='p2p'?'PPP':'以太网']:[])]),rr.length-1);
      }};
  }
  function failover(){
    const r=L.run(),{routes}=r.metrics;
    const points={R1:[195,63],R4:[745,63],R2:[195,229],R3:[745,229]};
    const stages=[stage('主路可用','R1 根据 R4 的直连网段通告，选择度量为 2 的路径。',4500,4999),
      stage('主链路断开','R1 的直连端口失效，撤销经 R4 的路由，向 R2 通告不可达。',5000,5052),
      stage('无路由窗口','第 11、12 号原报先后到达 R1。由于此时尚无可用下一跳，两报均丢失。',5053,5999,3500),
      stage('邻居周期通告','R2 的通告仍在链路上传输，R1 还不能据此转发。',6000,6052),
      stage('改走备用路径','R2 通告 3，R1 加 1 得到 4。此时路由已经恢复，但要等下一份原报发出。',6053,6249),
      stage('验证数据通路','第 13 号原报经 R2、R3 绕行。小 MTU 出口的细节见实验 08。',6250,6750,4400),
      stage('主路接通','端口恢复后，R1 仍要等 R4 的路由通告才能切回。',11000,11052),
      stage('选择更短的路径','R4 通告 1，候选度量 2 优于现用的 4，R1 切回主路。',11053,11600,3000)];
    return {question:'为什么链路恢复的时刻和路由切回的时刻不同？',stages,
      draw(i,t,q,detail){
        const live=C.stateAt(r,t),path=C.visiblePath(r,live);
        let s='';
        for(const l of r.spec.topology.links.filter(e=>points[e.a]&&points[e.b])){
          const u=live.up[l.id],via=path.get(l.id);
          s+=line(points[l.a],points[l.b],!u?'#ba3021':via?'#515151':'#dedede',!u);
          if(!u)s+=text(470,45,'× 主链路断开','#ba3021');
          if(via){
            const a=points[via],b=points[l.a===via?l.b:l.a],angle=Math.atan2(b[1]-a[1],b[0]-a[0]);
            s+=`<path d="M-8-7L7 0L-8 7Z" fill="#515151" transform="translate(${(a[0]+b[0])/2} ${(a[1]+b[1])/2}) rotate(${angle*180/Math.PI})"/>`;
          }
        }
        for(const [id,p] of Object.entries(points))s+=icon(...p,id,id==='R1');
        for(const e of live.flying){
          if(!points[e.from]||!points[e.to]||e.proto==='ICMP')continue;
          const rip=e.proto==='RIP';
          if(rip&&!detail&&e.to!=='R1')continue;
          const lane=e.from<e.to?-19:19;
          s+=packet(points[e.from],points[e.to],(t-e.t)/e.delay,rip?'RIP':'#'+e.seq,rip?'#515151':'#515151',rip?lane:(e.header.off/75-1)*26);
        }
        const rows=routes.filter(e=>e.t<=t),a=rows.at(-1);
        s+=text(470,132,a.metric===16?'R1 无可用路由':'R1 → '+a.peer+'　度量 '+a.metric,a.metric===16?'#ba3021':'#242424',21);
        s+=text(470,168,'已交付 '+live.metrics.received+' 份　·　丢失 '+live.metrics.lost+' 份','#515151');
        return svg(s,300)+table(['R1 更新时间','目的网络','下一跳','度量'],rows.map(v=>[v.t+' ms',L.dest,v.peer||'不可达',v.metric]),rows.length-1);
      }};
  }
  function fragments(o){
    const events=L.run({lose:o.lose}).events.filter(e=>e.seq===13);
    const split=events.find(e=>e.kind==='SPLIT'),pieces=split.fragments;
    const receives=events.filter(e=>e.kind==='BUFFER'),end=events.at(-1);
    const stages=[stage('原报到达 R2','1500 B 超过出口 MTU。每片都需要 20 B 首部，非末片的载荷必须按 8 B 对齐。',6376,split.t-1),
      stage('切分载荷','1480 B 载荷按 600、600、280 B 切开。偏移量以 8 B 为单位，标识在各片中保持一致。',split.t),
      stage('按序发送',o.lose?'在 R2 出口丢弃第二片，观察末片到达后留下的空洞。':'三片独立转发，在不同的时刻到达目的主机。',split.t,receives[0].t-1,4400)];
    for(const [j,e] of receives.entries())stages.push(stage('PC-B 收到第 '+(pieces.findIndex(f=>f.off===e.header.off)+1)+' 片','偏移 '+e.header.off+' × 8 = '+e.header.off*8+' B，从这个位置写入缓冲区。',e.t,(receives[j+1]?.t??e.t+1)-1,1850));
    if(o.lose)stages.push(stage('等待缺片','从首片到达起等待 1 秒。末片只能确定结束位置，不能填补中间空洞。',receives.at(-1).t,end.t-1));
    stages.push(stage(o.lose?'重组超时':'完整交付',o.lose?'缺少字节 600 至 1199，接收端释放缓存，无法交付。':'三个区间连续覆盖 1480 B。去掉 UDP 首部后交付 1472 B。',end.t));
    return {question:'收到末片能否立刻重组？试着丢弃第二片。',controls:[choose('实验条件','lose',[[false,'完整传输'],[true,'丢第二片']])],stages,
      draw(i,t,q,detail){
        const cols=['#515151','#515151','#242424'];
        const nodes=['R2','R3','R4','S2','PC-B'],pt=id=>[74+198*nodes.indexOf(id),66];
        let s=line(pt('R2'),pt('PC-B'));
        for(const id of nodes)s+=icon(...pt(id),id);
        for(const e of events.filter(e=>e.kind==='TX'&&e.t<=t&&e.t+e.delay>t&&nodes.includes(e.from)&&i>=2)){
          const k=pieces.findIndex(f=>f.off===e.header.off);
          s+=packet(pt(e.from),pt(e.to),(t-e.t)/e.delay,'偏移 '+e.header.off,cols[k],(k-1)*30);
        }
        const bars=pieces.map((p,k)=>{
          const ok=receives.some(e=>e.header.off===p.off&&e.t<=t);
          const lost=o.lose&&k===1&&i>=2;
          const expired=o.lose&&t>=end.t;
          return `<div style="flex:${p.len-20};background:${expired?'#f4f4f4':lost?'#f4f4f4':ok||i===1?cols[k]:'#f4f4f4'};color:${expired?'#515151':lost?'#ba3021':ok||i===1?'white':'#515151'}">${p.len-20} B　${expired?'释放':lost?'缺失':ok?'已收':i===1?'':'待收'}</div>`;
        }).join('');
        return svg(s,142)+(i===0?formula('1500 − 20 = 1480 B','8 × ⌊(620 − 20) / 8⌋ = 600 B'):
          '<div class="cl-pieces" style="gap:'+(i===1?q*12:8)+'px">'+bars+'</div>')+(i>0?table(['片号','总长 B','字节范围','片偏移','MF',...(detail?['R2 校验和']:[])],pieces.map((f,k)=>[k+1,f.len,f.off*8+' – '+(f.off*8+f.len-21),f.off,+f.mf,...(detail?[hex(f.sum)]:[])]),pieces.findIndex(f=>f.off===receives.find(v=>v.t===stages[i].a)?.header.off)):'');
      }};
  }
  function congestion(o){
    const r=L.fifo(o.rate,o.capacity,o.gap);
    const times=[...new Set(r.snapshots.map(s=>s.t))];
    const stages=times.map((a,i)=>{
      const v=r.at(a);
      return stage(v.text,a===r.end?'所有已接纳的报文均已发完。平均排队时间只统计已发送的报文。':v.text.includes('丢弃')?'等待位全部占满，新到报文在队尾被丢弃。':'发送中的报文不占等待位。同一时刻先完成发送，再处理到达。',a,times[i+1]??a,i===times.length-1?2600:950);
    });
    const pairs=ns=>ns.map(n=>[n,n]);
    return {question:'增大缓存能减少丢包，也能缩短等待吗？',controls:[choose('带宽 Mbps','rate',pairs([1,2,4])),choose('等待位','capacity',pairs([2,4,8])),choose('间隔 ms','gap',pairs([3,6,12]))],stages,
      draw(i,t,q,detail){
        const a=stages[i].a,v=r.at(a);
        const x=k=>568-k*67;
        const sent=v.id?Math.min(1,(t-v.start)/r.service):0;
        let s=text(278,39,'等待队列 · '+v.waiting.length+' / '+o.capacity)+text(772,39,'出口 · '+o.rate+' Mbps');
        for(let j=0;j<o.capacity;j++){
          const id=v.waiting[j];
          s+=`<rect x="${x(j)-29}" y="83" width="58" height="58" rx="9" fill="${id?'#f4f4f4':'#f4f4f4'}" stroke="#dedede"/>`;
          if(id)s+=text(x(j),119,'#'+id,'#242424',19);
        }
        s+=line([626,112],[904,112],'#515151')+text(568,175,'队首','#515151',15);
        if(v.id)s+=packet([626,112],[904,112],sent,'#'+v.id,'#242424');
        if(v.text.includes('丢弃'))s+=text(186,167+q*29,'× '+v.text,'#ba3021');
        return svg(s,218)+formula('发送 '+v.sent+'　·　丢弃 '+v.lost+'　·　平均等待 '+v.mean.toFixed(2)+' ms','独立 FIFO 出口　·　每报 1500 B　·　发送耗时 '+r.service+' ms')+
          (detail?'<div class="cl-words">'+r.rows.map(row=>`<span class="${row.t>a?'':row.drop?'cl-loss':'cl-hot'}">#${row.id}</span>`).join('')+'</div>':'');
      }};
  }



  const experiments=[o=>header(o,false),o=>header(o,true),mask,arp,rip,failover,forward,fragments,congestion];
  C.lessons.experiments=experiments;
  C.lessons.names=names;
})();
export default sandbox.Campus;
