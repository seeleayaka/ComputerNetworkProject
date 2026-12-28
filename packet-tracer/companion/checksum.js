'use strict';
(function (root,factory) {
  if (typeof module==='object' && module.exports) module.exports=factory();
  else if (typeof define==='function' && define.amd) define([],factory);
  else root.PTChecksum=factory();
})(typeof window!=='undefined'?window:globalThis,function () {
  function run(bytes,{ttl}={}) {
    if (!ArrayBuffer.isView(bytes) || Object.prototype.toString.call(bytes)!=='[object Uint8Array]') {
      throw new TypeError('IPv4 首部需要 Uint8Array 字节数组');
    }
    if (bytes.length<20) throw new RangeError('IPv4 首部不足 20 字节');
    if ((bytes[0]>>>4)!==4) throw new RangeError('版本字段应为 IPv4');
    const size=(bytes[0]&15)*4;
    if (size<20 || size>bytes.length) throw new RangeError('IHL 过小或首部被截断');
    if (ttl!==undefined && (!Number.isInteger(ttl) || ttl<0 || ttl>255)) {
      throw new RangeError('TTL 需要 0 到 255 的整数');
    }

    // Copy only the IP header. Buffer.slice() may alias its source in Node.
    const copy=new Uint8Array(bytes.subarray(0,size));
    const header=new DataView(copy.buffer);
    if (header.getUint16(2)<size) throw new RangeError('IPv4 总长度小于首部长度');
    const original=header.getUint16(10);
    header.setUint16(10,0);
    if (ttl!==undefined) copy[8]=ttl;

    const steps=[];
    let before=0;
    for (let i=0;i<size;i+=2) {
      const word=header.getUint16(i);
      const sum=before+word;
      const carry=sum>>>16;
      const after=(sum&0xffff)+carry;
      steps.push({word,before,sum,carry,after});
      before=after;
    }
    // One's-complement addition is associative, so add the saved field last.
    const full=before+original;
    const valid=(full&0xffff)+(full>>>16)===0xffff;
    return {steps,computed:before^0xffff,original,valid,ttl:copy[8]};
  }
  return Object.freeze({run});
});
