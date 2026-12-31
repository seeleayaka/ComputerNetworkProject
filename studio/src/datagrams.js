// Read-only measurements. The engine remains the only source of sent traffic.
import { byte, frameFields, ipv4Header } from './frames.js';
import { checksum } from './report.js';

const word = n => n.toString(16).toUpperCase().padStart(4, '0');
const octets = value => {
  const parts = value.split('.');
  if (parts.length !== 4 || parts.some(s => !/^(0|[1-9][0-9]{0,2})$/.test(s) || Number(s) > 255)) {
    throw new Error('IPv4 地址应有四段，每段为 0 到 255 的十进制整数，不带前导零');
  }
  return parts.map(Number);
};

export function subnet(ip, bits, peer) {
  if (!/^(0|[1-9][0-9]?)$/.test(String(bits)) || +bits > 32) throw new Error('前缀长度范围为 0 到 32');
  const mask = [0, 1, 2, 3].map(i => (0xff00 >> Math.max(0, Math.min(8, bits - i * 8))) & 255);
  const network = addr => octets(addr).map((v, i) => v & mask[i]).join('.');
  const localNet = network(ip), peerNet = network(peer);
  return { ip, localNet, peerNet, mask: mask.join('.'), same: localNet === peerNet };
}

// Zero just the checksum word, pad only for addition and fold end-around carries.
export function calculation(raw, offset, pseudo = '') {
  if (raw.length < 2 * offset + 4 || !/^(?:[a-f0-9]{2})+$/i.test(pseudo + raw)) return;
  const at = 2 * offset, recorded = raw.slice(at, at + 4).toUpperCase();
  const cleared = pseudo + raw.slice(0, at) + '0000' + raw.slice(at + 4);
  const padded = cleared.length % 4 !== 0;
  const groups = (cleared + (padded ? '00' : '')).toUpperCase().match(/..../g);
  let sum = groups.reduce((s, w) => s + parseInt(w, 16), 0);
  const folds = [word(sum)];
  while (sum > 65535) {
    sum = (sum & 65535) + Math.floor(sum / 65536);
    folds.push(word(sum));
  }
  const residual = checksum(pseudo + raw);
  return { recorded, groups, padded, folds, result: word(sum ^ 65535), residual, valid: residual === 'FFFF' };
}

export function parseDatagram(input) {
  const raw = input.replace(/\s+/g, '').toLowerCase();
  if (!/^(?:[a-f0-9]{2}){20,65535}$/.test(raw)) throw new Error('请提供完整 IPv4 报文，按两个十六进制字符一组输入');
  const width = (byte(raw, 0) & 15) * 4;
  if (byte(raw, 0) >> 4 !== 4 || width < 20 || width * 2 > raw.length) throw new Error('IPv4 版本或首部长度无效');
  const header = ipv4Header(raw.slice(0, width * 2));
  if (header.len * 2 !== raw.length) throw new Error('实际字节数与 IP 总长不符，请去掉帧头、填充和 FCS');
  return { header, payload: raw.slice(width * 2), width, check: calculation(header.hex, 10) };
}

export function segment(raw, src, dst) {
  if (!src || !dst || !raw || raw.length < 40 || raw.length > 131070) return;
  const width = (byte(raw, 12) >> 4) * 4;
  if (width < 20 || width * 2 > raw.length) return;
  const addresses = [...octets(src), ...octets(dst)].map(n => n.toString(16).padStart(2, '0')).join('');
  const pseudo = addresses + '0006' + word(raw.length / 2);
  const flags = ['FIN', 'SYN', 'RST', 'PSH', 'ACK', 'URG', 'ECE', 'CWR'].filter((_, i) => byte(raw, 13) & (1 << i));
  return { src, dst, pseudo, width, flags: flags.join(' ') || '无', srcPort: byte(raw, 0, 2), dstPort: byte(raw, 2, 2),
    seq: byte(raw, 4, 4), ack: byte(raw, 8, 4), window: byte(raw, 14, 2), size: raw.length / 2 - width,
    urgent: byte(raw, 18, 2), check: calculation(raw, 16, pseudo) };
}

export function sentDatagram(e) {
  if (e.kind === 'HANDOFF' && e.data.service === 'network' && e.data.phase === 'send') return e.data.raw;
  if (e.kind === 'TX') return frameFields(e.data).datagram;
}

// Count each observed egress separately. A fragment is one IPv4 datagram on that hop.
export function trafficRows(run) {
  const rows = new Map();
  for (const e of run.events) {
    if (e.seq > run.state.seq) break;
    const raw = sentDatagram(e);
    if (!raw || raw.length < 40 || !raw.startsWith('45') || byte(raw, 2, 2) * 2 !== raw.length) continue;
    const key = e.nodeId + '/' + e.portId + '/' + e.kind;
    if (!rows.has(key)) rows.set(key, { port: e.nodeId + ' / ' + e.portId, transparent: e.kind === 'HANDOFF',
      count: 0, bytes: 0, fragments: 0, first: e });
    const row = rows.get(key);
    row.count++;
    row.bytes += raw.length / 2;
    if (byte(raw, 6, 2) & 0x3fff) row.fragments++;
    row.last = e;
  }
  return [...rows.values()];
}
