'use strict';
(() => {
  const C = globalThis.Campus;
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
