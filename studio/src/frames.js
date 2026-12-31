import { displayHex } from './report.js';
import { direction } from './traffic.js';

export const byte = (h, at, n = 1) => parseInt(h.slice(2 * at, 2 * (at + n)), 16);
export const ip = (h, at) => [0, 1, 2, 3].map(i => byte(h, at + i)).join('.');
export const mac = h => h.match(/../g)?.join(':') || '未记录';

// Unescape the recorded line octets once for both display and evidence checks.
export function pppFrame(raw) {
  if (raw.length < 16 || !raw.startsWith('7e') || !raw.endsWith('7e')) return;
  const escapes = [];
  let body = '', residue = 0xffff;
  for (let i = 1; i < raw.length / 2 - 1; i++) {
    let next = byte(raw, i);
    if (next === 126) return;
    if (next === 125) {
      escapes.push(i);
      if (++i >= raw.length / 2 - 1 || byte(raw, i) === 126) return;
      next = byte(raw, i) ^ 32;
    }
    body += next.toString(16).padStart(2, '0');
    residue ^= next;
    for (let bit = 0; bit < 8; bit++) residue = (residue >>> 1) ^ ((residue & 1) ? 0x8408 : 0);
  }
  return { body, escapes, valid: body.startsWith('ff030021') && residue === 0xf0b8 };
}

// Reflected CRC-32 including the four little-endian FCS octets.
export function ethernetFcs(raw) {
  let crc = -1;
  for (let i = 0; i < raw.length / 2; i++) {
    crc ^= byte(raw, i);
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc >>> 0) === 0xdebb20e3;
}

function linkFields(tag, data) {
  const length = parseInt(tag, 16);
  if (length > 1500) return [['类型', tag + (tag === '0800' ? ' · IPv4' : tag === '0806' ? ' · ARP' : '')]];
  const rows = [['帧格式', 'IEEE 802.3'], ['长度字段', length + ' B']];
  if (data.length < length * 2) return [...rows, ['载荷', '长度字段超过可用字节']];
  rows.push(['填充', data.length / 2 - length + ' B']);
  if (length >= 3 && !data.startsWith('ffff')) {
    rows.push(['LLC · DSAP / SSAP', data.slice(0, 2) + ' / ' + data.slice(2, 4)]);
    const size = (byte(data, 2) & 3) === 3 ? 3 : 4;
    if (length >= size) rows.push(['控制字段', data.slice(4, size * 2)]);
    if (length >= 8 && data.startsWith('aaaa03')) {
      rows.push(['SNAP · OUI', data.slice(6, 12)], ['SNAP · PID', data.slice(12, 16)]);
      if (data.slice(6, 16) === '00000c2000' && length >= 12) {
        rows.push(['CDP · 版本', byte(data, 8)], ['CDP · TTL', byte(data, 9) + ' s'],
          ['CDP · 校验和', data.slice(20, 24)]);
      }
    }
  }
  return rows;
}

// Read only bytes actually recorded by a TX event. No packet is generated here.
export function frameFields(d) {
  const raw = d.frameHex?.toLowerCase();
  if (!raw) return {};
  let payload = '', fields = [], fcs;
  if (d.medium === 'ethernet' && raw.length >= 28) {
    const tag = raw.slice(24, 28);
    fields = [['源 MAC', mac(raw.slice(12, 24))], ['目的 MAC', mac(raw.slice(0, 12))],
      ...linkFields(tag, raw.slice(28, -8))];
    if (raw.length >= 128) {
      fields.push(['FCS（线上顺序）', displayHex(raw.slice(-8))]);
      fcs = ethernetFcs(raw);
    }
    if (tag === '0800') payload = raw.slice(28);
    if (tag === '8100' && raw.length >= 36) {
      const type = raw.slice(32, 36);
      const tci = byte(raw, 14, 2);
      fields.push(['VLAN ID', tci & 4095], ['优先级 / DEI', (tci >> 13) + ' / ' + ((tci >> 12) & 1)], ['内层类型', type]);
      if (type === '0800') payload = raw.slice(36);
    }
  }
  if (d.medium === 'ppp' && raw.startsWith('7e') && raw.endsWith('7e')) {
    const decoded = pppFrame(raw);
    if (!decoded) return {};
    const { body, escapes } = decoded;
    if (body.startsWith('ff030021')) {
      fields = [['地址 / 控制', 'FF 03'], ['协议', '0021 · IPv4'], ['FCS（线上顺序）', displayHex(body.slice(-4))]];
      fcs = decoded.valid;
      payload = body.slice(8, -4);
      fields.push(['转义开销', escapes.length + ' B'], ['线上转义位置（从 0 起，B）', escapes.join('、') || '无'],
        ['PPP 封装及转义开销', (raw.length - payload.length) / 2 + ' B']);
    }
  }
  if (!payload.startsWith('45') || payload.length < 40) return { fields, fcs };
  const header = ipv4Header(payload.slice(0, 40));
  return { fields, fcs, header, datagram: payload.slice(0, header.len * 2) };
}

export function ipv4Header(h) {
  const flags = byte(h, 6, 2);
  return {
    hex: h, src: ip(h, 12), dst: ip(h, 16), ttl: byte(h, 8), protocol: byte(h, 9),
    ident: byte(h, 4, 2), len: byte(h, 2, 2), df: !!(flags & 0x4000), mf: !!(flags & 0x2000),
    offset: flags & 8191, checksum: byte(h, 10, 2),
  };
}

// Destination RX demonstrates reception, not acceptance into a reassembly buffer.
export function receipts(run, traceId, side = 'request') {
  const history = run.history(traceId);
  const send = history.find(e => e.kind === 'SEND')?.data;
  if (!send) return null;
  const dns = send.traffic?.kind === 'dns';
  const extension = send.traffic?.kind === 'extension';
  const echo = send.traffic?.kind === 'echo' || extension || dns;
  const dst = side === 'request' ? send.dst : send.src;
  const matches = e => e.kind === 'SPLIT' &&
    (echo ? direction(e.data.headerIn, send, run.project) === side : side === 'request');
  // Select the most recent datagram in this direction, then its first split.
  const latest = extension ? history.findLast(matches) : null;
  if (extension && !latest) return null;
  const split = history.find(e => matches(e) && (!latest || e.data.headerIn.ident === latest.data.headerIn.ident));
  if (!split) return null;
  const length = (send.ipBytes ?? split.data.headerIn.len) - 20 + (dns && side === 'reply' && send.traffic.answerIp ? 16 : 0);
  const pieces = [];
  for (const e of history) {
    if (e.kind !== 'RX' || e.data.medium !== 'ethernet' ||
        run.state.nodes[e.nodeId].ports[e.portId].ip !== dst) continue;
    const tx = run.events[e.parentSeq - 1];
    const h = frameFields(tx.data).header;
    if (extension && (e.seq < split.seq || h?.ident !== split.data.headerIn.ident)) continue;
    if (direction(h, send, run.project) !== side || (!h.offset && !h.mf) ||
        h.len <= 20 || h.len + 14 > tx.data.frameBytes) continue;
    const first = h.offset * 8, last = first + h.len - 20;
    if (last <= length) pieces.push({ seq: e.seq, txSeq: tx.seq, tMs: e.tMs, nodeId: e.nodeId,
      offset: h.offset, mf: h.mf, range: [first, last] });
  }
  let cursor = 0;
  const gaps = [];
  for (const [left, right] of pieces.map(p => p.range).sort((a, b) => a[0] - b[0])) {
    if (cursor < left) gaps.push([cursor, left]);
    cursor = Math.max(cursor, right);
  }
  if (cursor < length) gaps.push([cursor, length]);
  const local = e => !echo || Object.values(run.state.nodes[e.nodeId]?.ports ?? {}).some(p => p.ip === dst);
  const joined = history.find(e => e.kind === 'REASSEMBLED' && local(e) &&
    (!extension || e.seq > split.seq && e.data.ident === split.data.headerIn.ident));
  const timeout = history.find(e => e.kind === 'DROP' && e.data.reason === 'reassembly_timeout' && local(e) &&
    (!extension || e.seq > split.seq && e.data.relatedSeq?.includes(split.seq)));
  return { pieces, gaps, length, joined, timeout, split, side, echo };
}
