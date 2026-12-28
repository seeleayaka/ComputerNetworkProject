'use strict';
(() => {
  const C = globalThis.Campus;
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
