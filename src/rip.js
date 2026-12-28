'use strict';
(() => {
  const C=globalThis.Campus;
  const GROUP='224.0.0.9';
  const keyOf=r=>r.net+'/'+r.bits;
  const brief=r=>r ? {prefix:keyOf(r),metric:r.metric,via:r.via,peer:r.peer,port:r.port,
    source:r.direct?'直连':'RIP',updated:r.updated} : null;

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
          const reverse=!r.direct && r.port===port.name;
          entries.push({net:r.net,bits:r.bits,metric:reverse?16:r.metric,reverse});
        }
        if (!entries.length) continue;
        // Bound each response by the egress MTU and the 25-entry RIPv2 limit.
        const capacity=Math.min(25,Math.floor((port.mtu-20-8-4)/20));
        C.check(capacity>0,'MTU 无法容纳一个 RIP 路由项');
        for (let i=0;i<entries.length;i+=capacity) {
          const part=entries.slice(i,i+capacity);
          const data=C.rip(part);
          const pkt=C.pack({src:port.ip,dst:GROUP,id:this.controlId++ & 65535,ttl:1,
            data:C.udp(port.ip,GROUP,520,520,data)});
          this.log('RIP_TX',reason+'通告 → '+port.peer,{port:port.name,peer:port.peer,src:port.ip,
            dst:GROUP,reason,entries:part,hex:C.dump(data)});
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
    receiveRip(port,p) {
      let entries,bytes;
      try {
        C.check(port.peer && port.up && p.src===port.neighborIp && p.proto===17 && !p.mf && p.off===0,'RIP 邻接异常');
        const u=C.readUdp(p.src,p.dst,p.data);
        C.check(u.sport===520 && u.dport===520,'RIP 端口异常');
        bytes=u.data;
        entries=C.readRip(u.data);
      } catch(err) { this.log('INVALID',err.message); return; }
      this.log('RIP_RX','收到 '+port.peer+' 通告 '+entries.length+' 项',
        {port:port.name,peer:port.peer,src:p.src,dst:p.dst,entries,hex:C.dump(bytes)});
      const changed=new Set();
      for (const e of entries) {
        const key=keyOf(e), current=this.routes.get(key);
        if (current?.direct) continue;
        const metric=Math.min(16,e.metric+1);
        const same=current && current.via===p.src && current.port===port.name;
        if (metric===16 && (!current || current.metric===16)) continue;
        if (current && !same && metric>=current.metric) continue;
        const route={net:e.net,bits:e.bits,metric,port:port.name,peer:port.peer,via:p.src,
          direct:false,exportable:true};
        if (this.install(route,same?'原邻居更新':current?'更优通告':'首次学习',e.metric)) changed.add(key);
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
