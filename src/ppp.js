'use strict';
(() => {
  const C=globalThis.Campus;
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
