'use strict';
(() => {
  const C=globalThis.Campus, {check}=C;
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
