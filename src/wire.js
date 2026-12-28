'use strict';
(() => {
  const C = globalThis.Campus = {};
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
