'use strict';
// Offline IPv4 subnet and next-hop selection for a single Ethernet interface.
(function (root,factory) {
  if (typeof module==='object' && module.exports) module.exports=factory();
  else if (typeof define==='function' && define.amd) define([],factory);
  else root.PTSubnet=factory();
})(typeof window!=='undefined'?window:globalThis,function () {
  function octets(ip,label) {
    const parts=typeof ip==='string' && ip.length<=15?ip.split('.'):[];
    if (parts.length!==4 || parts.some(s=>!/^(0|[1-9]\d{0,2})$/.test(s) || Number(s)>255)) {
      throw new TypeError(label+'应为四段点分十进制数，每段 0 到 255，不能有多余的前导零');
    }
    return parts.map(Number);
  }

  function bits(ip) {
    return octets(ip,'IPv4 地址').map(n=>n.toString(2).padStart(8,'0')).join('.');
  }

  function dotted(n) {
    return [24,16,8,0].map(shift=>(n>>>shift)&255).join('.');
  }

  function host(ip,label,mask) {
    const bytes=octets(ip,label);
    if (bytes[0]===0 || bytes[0]===127 || bytes[0]>=224) {
      throw new RangeError(label+'不能使用保留、回环、组播或受限广播地址');
    }
    const value=bytes.reduce((n,b)=>n*256+b,0);
    const suffix=value&~mask;
    if (suffix===0) throw new RangeError(label+'是当前前缀下的网络地址，请填写单播主机地址');
    if (suffix===~mask) throw new RangeError(label+'是当前前缀下的广播地址，请填写单播主机地址');
    return value;
  }

  function decide(options={}) {
    if (!options || typeof options!=='object' || Array.isArray(options)) {
      throw new TypeError('请提供源地址、目的地址、前缀长度和默认网关组成的参数对象');
    }
    const {src='192.168.10.10',dst='192.168.20.10',prefix=24,gw='192.168.10.1'}=options;
    if (!Number.isInteger(prefix) || prefix<8 || prefix>30) {
      throw new RangeError('本实验的前缀长度需为 8 到 30 的整数');
    }
    // Apply the sender's mask to both operands, also when the sender is misconfigured.
    const mask=(0xffffffff<<(32-prefix))>>>0;
    const source=host(src,'源地址',mask), target=host(dst,'目的地址',mask);
    const gateway=host(gw,'默认网关',mask);
    if (source===target) throw new RangeError('目的地址与源地址相同，本机通信无需 ARP');
    if (source===gateway) throw new RangeError('默认网关不能是源主机自身的地址');
    const srcNet=dotted(source&mask), dstNet=dotted(target&mask);
    const local=srcNet===dstNet;
    const offLink=!local && (source&mask)!==(gateway&mask);
    const arpTarget=local?dst:offLink?null:gw;
    const warning=offLink?'默认网关不在源主机所在网段，无法通过该网关转发。请检查网关和前缀长度。':'';
    return {src,dst,prefix,mask:dotted(mask),srcNet,dstNet,local,arpTarget,warning};
  }

  return Object.freeze({decide,bits});
});
