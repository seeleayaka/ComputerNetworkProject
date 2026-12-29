// Corroborate observations in a completed replay without generating any traffic.
// The checks mirror netsim/wire/evidence.py and packets.py at the v1 boundary.
import { Issue } from './contract.js';
import { byte, ip, ipv4Header } from './frames.js';
import { checksum, equalJSON } from './report.js';

function requireEvent(ok, e, message) {
  if (!ok) throw new Issue(`事件 #${e.seq} · ${message}`, `/payload/events/${e.seq - 1}/data`);
}

function sameCall(a, b) {
  return a && a.traceId === b.traceId && a.nodeId === b.nodeId && a.portId === b.portId && a.tMs === b.tMs;
}

function localRx(e, events) {
  let parent = events[e.parentSeq - 1], joined;
  while (sameCall(parent, e)) {
    if (parent.kind === 'RX') return { rx: parent, joined };
    if (parent.kind === 'REASSEMBLED' && !joined) joined = parent;
    else if (parent.kind !== 'PROTOCOL' || ['drop', 'wait', 'ignore'].includes(parent.data.action)) break;
    parent = events[parent.parentSeq - 1];
  }
  return {};
}

function ethernet(raw, e) {
  requireEvent(typeof raw === 'string' && raw.length >= 128 && raw.length <= 3036 &&
    /^(?:[0-9a-fA-F]{2})+$/.test(raw), e, '缺少完整以太网帧');
  // Reflected Ethernet CRC-32 including the four little-endian FCS octets.
  let crc = -1;
  for (let i = 0; i < raw.length / 2; i++) {
    crc ^= byte(raw, i);
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  requireEvent((crc >>> 0) === 0xdebb20e3, e, '以太网帧校验不符');
  return raw.slice(0, -8).toLowerCase();
}

function received(rx, events) {
  requireEvent(rx.data.medium === 'ethernet' && rx.parentSeq, rx, '需要以太网收帧');
  return ethernet(events[rx.parentSeq - 1].data.frameHex, rx);
}

function readHeader(packet, e, headerOnly = false) {
  const hex = packet.slice(0, 40);
  requireEvent(hex.length === 40 && hex.startsWith('45') && checksum(hex) === 'FFFF', e, 'IPv4 首部校验失败');
  const h = ipv4Header(hex);
  requireEvent(h.len >= 20 && h.ttl && (headerOnly || h.len * 2 <= packet.length) &&
    !(byte(hex, 6) & 128) && (!(h.offset || h.mf) || (!h.df && h.len > 20)) &&
    (!h.mf || (h.len - 20) % 8 === 0) && h.offset * 8 + h.len <= 65535, e, 'IPv4 长度、寿命或分片标志无效');
  return h;
}

function headers(e, sent, reply, protocol = 1) {
  const { headerIn: original, headersOut } = e.data;
  if (e.kind === 'SPLIT') {
    requireEvent(original.src === (reply ? sent.dst : sent.src) && original.dst === (reply ? sent.src : sent.dst) &&
      original.protocol === protocol && original.ident === sent.packetId, e, '分片的方向或编号与当前阶段不符');
  }
  for (const h of [original, ...headersOut]) {
    const decoded = readHeader(h.hex, e, true);
    requireEvent(['src', 'dst', 'protocol', 'ident'].every(k => h[k] === original[k]) &&
      Object.keys(decoded).every(k => h[k] === decoded[k]), e, 'IPv4 字段与首部字节或方向不符');
  }
}

// UDP and Echo programs may choose a different send order. A re-fragmented
// input can start at a non-zero offset and have MF set on its last output.
export function splitEvidence(e) {
  const { headerIn: original, headersOut } = e.data;
  const end = original.offset * 8 + original.len - 20;
  let cursor = original.offset * 8;
  for (const h of [...headersOut].sort((a, b) => a.offset - b.offset)) {
    const next = h.offset * 8 + h.len - 20;
    requireEvent(h.offset * 8 === cursor && next > cursor && next <= end && h.len <= e.data.mtu &&
      !h.df && !original.df && h.mf === (next < end || original.mf) && (!h.mf || next % 8 === 0) &&
      ['src', 'dst', 'protocol', 'ident'].every(k => h[k] === original[k]),
    e, '输出分片重复、缺口、标识或标志不符');
    cursor = next;
  }
  requireEvent(cursor === end, e, '输出分片未覆盖输入载荷');
}

function datagram(e, events, sent, reply, previous, protocol, length) {
  const observation = localRx(e, events);
  const rx = observation.rx, joined = e.kind === 'REASSEMBLED' ? e : observation.joined;
  requireEvent(rx, e, '数据报缺少同时刻的本机收帧');
  const src = reply ? sent.dst : sent.src, dst = reply ? sent.src : sent.dst;
  const parts = new Map();
  for (const seq of new Set([rx.seq, ...(joined?.data.relatedSeq ?? [])])) {
    const item = events[seq - 1];
    requireEvent(item?.kind === 'RX' && item.nodeId === e.nodeId && item.portId === e.portId &&
      item.traceId === e.traceId && item.parentSeq > previous && item.seq <= rx.seq, e, '重组收片时序或来源不符');
    const frame = received(item, events), packet = frame.slice(28);
    const h = readHeader(packet, item);
    requireEvent(frame.slice(24, 28) === '0800' && h.protocol === protocol && h.ident === sent.packetId &&
      h.src === src && h.dst === dst, e, '收帧的方向、地址或编号不符');
    const offset = h.offset * 8;
    const part = { hex: packet.slice(40, h.len * 2), mf: h.mf };
    requireEvent(!parts.has(offset) || equalJSON(parts.get(offset), part), e, '同一偏移上分片冲突');
    parts.set(offset, part);
  }
  let body = '';
  const ranges = [];
  for (const [start, part] of [...parts].sort(([a], [b]) => a - b)) {
    const end = start + part.hex.length / 2;
    requireEvent(start === body.length / 2 && part.mf === (end < length), e, '分片不连续或末片标志不符');
    ranges.push([start, end]);
    body += part.hex;
  }
  requireEvent((parts.size > 1) === !!joined && (!joined || (joined.data.ident === sent.packetId &&
    equalJSON(joined.data.ranges, ranges) && joined.data.payloadBytes === body.length / 2)), e, '重组区间与收片证据不符');
  requireEvent(body.length === 2 * length, e, '实际数据报与业务长度不符');
  return body;
}

function echoBody(e, events, sent, reply, previous) {
  const body = datagram(e, events, sent, reply, previous, 1, sent.ipBytes - 20);
  requireEvent(body.startsWith(reply ? '0000' : '0800') &&
    checksum(body) === 'FFFF' && byte(body, 4, 2) === sent.packetId && byte(body, 6, 2) === sent.packetId,
  e, 'ICMP 回显帧类型、长度、标识或校验和不符');
  return body.slice(16);
}

// A complete reply at the source must lead to either an actual return or a
// local rejection. An incomplete group or an in-flight loss needs neither.
export function echoEvidence(history, events, send) {
  const sent = send.data;
  let start = 0, payload, reply = false, pending;
  for (const e of history) {
    if (e.kind === 'FORWARD' || e.kind === 'SPLIT') headers(e, sent, reply);
    if (e.kind === 'ECHO') {
      const phase = e.data.phase;
      if (phase === 'request' || phase === 'reply') {
        reply = phase === 'reply';
        start = e.seq;
      } else if (phase === 'received' || phase === 'returned') {
        const data = echoBody(e, events, sent, reply, start);
        if (!reply) payload = data;
        else {
          requireEvent(payload === data, e, '应答载荷与请求不符');
          pending = null;
        }
      }
    }
    if (e.kind === 'REASSEMBLED') {
      // Verify the referenced bytes even when the stack explicitly drops them.
      echoBody(e, events, sent, reply, start);
      if (reply && e.nodeId === send.nodeId) pending = e;
    } else if (reply && e.nodeId === send.nodeId) {
      if (e.kind === 'RX' && e.data.medium === 'ethernet') {
        const raw = events[e.parentSeq - 1].data.frameHex.toLowerCase();
        if (raw.length < 92 || raw.slice(24, 30) !== '080045') continue;
        const h = ipv4Header(raw.slice(28, 68));
        if (h.protocol === 1 && h.src === sent.dst && h.dst === sent.src && h.ident === sent.packetId &&
            !h.mf && !h.offset && raw.slice(68, 72) === '0000') pending = e;
      } else if (pending && pending.seq === e.parentSeq && pending.tMs === e.tMs) {
        if (e.kind === 'PROTOCOL') pending = ['drop', 'ignore'].includes(e.data.action) ? null : e;
        else if (e.kind === 'DROP' || e.kind === 'PROTOCOL_OFF') pending = null;
      }
    }
  }
  if (pending) requireEvent(false, pending, '完整应答到达后缺少接收或明确丢弃结果');
}

// Validate the DNS teaching format from the recorded fields. No resolver or
// student program is consulted while importing a recording.
const numberHex = (n, width) => n.toString(16).padStart(width, '0');
const ipv4Hex = ip => ip.split('.').map(n => numberHex(Number(n), 2)).join('');

export function dnsMessage(sent, response) {
  const { name, answerIp } = sent.traffic;
  const success = response && answerIp !== null;
  const labels = name.split('.').map(s => numberHex(s.length, 2) +
    [...s].map(c => numberHex(c.charCodeAt(0), 2)).join('')).join('');
  return numberHex(sent.packetId, 4) + (response ? success ? '8180' : '8183' : '0100') +
    '0001' + (success ? '0001' : '0000') + '00000000' + labels + '0000010001' +
    (success ? 'c00c000100010000003c0004' + ipv4Hex(answerIp) : '');
}

function dnsDatagram(e, events, sent, response, start) {
  const expected = dnsMessage(sent, response);
  const length = expected.length / 2 + 8;
  const body = datagram(e, events, sent, response, start, 17, length);
  const ports = [49152 + sent.packetId, 53];
  if (response) ports.reverse();
  const pseudo = ipv4Hex(sent.src) + ipv4Hex(sent.dst) + '0011' + numberHex(length, 4);
  requireEvent(ports.every((port, i) => byte(body, 2 * i, 2) === port) &&
    byte(body, 4, 2) === length && body.slice(16) === expected &&
    (byte(body, 6, 2) === 0 || checksum(pseudo + body) === 'FFFF'), e, 'DNS 与真实 UDP 端口、长度、校验或消息不符');
}

export function dnsEvidence(history, events, send, target, terminal) {
  const sent = send.data, versions = { query: dnsMessage(sent, false), reply: dnsMessage(sent, true) };
  let previous = send, phase = 'send', start = send.seq;
  for (const e of history) {
    const d = e.data, opposite = phase === 'reply' || phase === 'returned';
    if (e.kind === 'REASSEMBLED') dnsDatagram(e, events, sent, opposite, start);
    if (e.kind === 'SPLIT') headers(e, sent, opposite, 17);
    if (e.kind !== 'DNS' && e.kind !== 'DELIVER') continue;
    const next = e.kind === 'DELIVER' ? 'deliver' : d.phase;
    const valid = { send: ['query'], query: ['received'], received: ['deliver'],
      deliver: ['reply', 'ignored'], reply: ['returned'] };
    const source = next === 'query' || next === 'returned';
    requireEvent(valid[phase]?.includes(next) && e.nodeId === (source ? send.nodeId : target) && !d.patch?.length,
      e, 'DNS 阶段、端点或顺序不符');
    if (next === 'received' || next === 'returned') {
      dnsDatagram(e, events, sent, opposite, start);
    } else {
      requireEvent(sameCall(previous, e), e, 'DNS 调用的设备、时间或端口不符');
      let parent = events[e.parentSeq - 1];
      while (parent?.kind === 'PROTOCOL' && parent.data.protocol === 'dns' && sameCall(parent, e)) {
        parent = events[parent.parentSeq - 1];
      }
      requireEvent(parent === previous, e, 'DNS 与触发记录不符');
    }
    if (next !== 'deliver') {
      const response = next === 'reply' || next === 'returned';
      requireEvent(d.name === sent.traffic.name && d.txid === sent.packetId &&
        d.address === (response ? sent.traffic.answerIp : null) &&
        d.raw.toLowerCase() === (response ? versions.reply : versions.query), e, 'DNS 事务、名称、地址或字节不符');
    }
    if (next === 'query' || next === 'reply') start = e.seq;
    previous = e;
    phase = next;
  }
  requireEvent((terminal.kind === 'LOST' ? ['send','query'] : ['reply','returned','ignored']).includes(phase),
    terminal, 'DNS 缺少查询、交付或应答阶段');
}

function arpDecision(e, project, result, fromSend) {
  const { events, initial } = result, d = e.data, input = d.inputs;
  const port = initial.nodes[e.nodeId].ports[e.portId];
  requireEvent(port && input.local_ip === port.ip, e, 'ARP 本机地址与端口不符');
  if (d.callback === 'on_resolve') {
    const op = events[e.seq];
    requireEvent(sameCall(op, e) && op.kind === 'ARP' && op.parentSeq === e.seq && op.data.op === 'request' &&
      op.data.targetIp === input.target_ip && op.data.outcome === (d.action === 'request' ? 'sent' : 'skipped'),
    e, 'ARP 目标或动作与请求不符');
    return;
  }
  const { rx } = localRx(e, events);
  let raw;
  if (rx) raw = received(rx, events);
  else {
    requireEvent(!fromSend && !project.settings.coldArp && project.settings.warmupMs > 0, e, 'ARP 调用缺少本机收帧');
    requireEvent(!events.slice(0, e.seq - 1).some(item => item.kind === 'RX' && sameCall(item, e)),
      e, 'ARP 调用与可见收帧脱离');
    if (e.parentSeq === null && !result.captureBuiltins && !result.protocolRoles?.ethernet?.receive &&
        result.deviceRoles?.[e.nodeId]?.ethernet?.receive === undefined &&
        !result.protocolRoles?.line?.receive && result.deviceRoles?.[e.nodeId]?.line?.receive === undefined) return;
    let parent = e.parentSeq, frame;
    for (const protocol of ['ethernet', 'line']) {
      const decoded = events[parent - 1];
      if (decoded?.kind !== 'PROTOCOL' || decoded.data.protocol !== protocol) continue;
      const data = decoded.data;
      requireEvent(sameCall(decoded, e) && data.callback === 'on_decode' && data.action === 'accept' && data.inputs,
        e, '跨零点的 ARP 调用缺少解码证据');
      const bytes = protocol === 'line' ? data.outputs.payload : data.inputs.raw;
      requireEvent(typeof bytes === 'string' && (!frame || frame === bytes), e, '跨零点的物理帧与链路帧不符');
      frame = bytes;
      parent = decoded.parentSeq;
    }
    requireEvent(frame && !parent, e, '跨零点的 ARP 调用缺少解码证据');
    raw = ethernet(frame, e);
  }
  requireEvent(raw.slice(24, 28) === '0806' && byte(raw, 20, 2) === (d.callback === 'on_request' ? 1 : 2) &&
    raw.slice(12, 24) === raw.slice(44, 56) && raw.slice(44, 56).match(/../g).join(':') === input.sender_mac?.toLowerCase() &&
    ip(raw, 28) === input.sender_ip && ip(raw, 38) === input.local_ip, e, 'ARP 采集的发送方、地址或类型与收帧不符');
}

function arpSend(e, events) {
  let op = events[e.parentSeq - 1];
  for (const protocol of ['line', 'ethernet']) {
    if (op?.kind === 'PROTOCOL' && op.data.protocol === protocol && op.data.callback === 'on_encode') {
      op = events[op.parentSeq - 1];
    }
  }
  if (op?.kind !== 'ARP' || op.data.op !== 'request' || op.data.outcome !== 'sent') return;
  const query = events[op.parentSeq - 1];
  if (query?.kind !== 'PROTOCOL' || query.data.callback !== 'on_resolve') return;
  let body;
  if (e.kind === 'TX') {
    const frame = ethernet(e.data.frameHex, e);
    requireEvent(frame.slice(24, 28) === '0806', e, 'ARP 请求缺少以太网帧');
    body = frame.slice(28);
  } else {
    requireEvent(e.data.inputs?.ether_type === 0x0806, e, 'ARP 请求的以太网类型不符');
    body = e.data.inputs.payload;
  }
  requireEvent(e.nodeId === op.nodeId && e.portId === op.portId && e.traceId === op.traceId &&
    typeof body === 'string' && body.length >= 56 && body.startsWith('0001080006040001') &&
    ip(body, 14) === query.data.inputs.local_ip && ip(body, 24) === query.data.inputs.target_ip,
  query, 'ARP 查询目标与实际请求不符');
}

function routes(e, events) {
  // One response can update several prefixes. Each applied update becomes
  // the parent of the next one. Ignored entries consume no ROUTE event.
  let parent = e.seq;
  for (const row of e.data.entries) {
    if (!row.inputs || row.action === 'ignore') continue;
    const update = events[parent];
    requireEvent(sameCall(update, e) && update.kind === 'ROUTE' && update.parentSeq === parent &&
      update.data.causeSeq === parent && update.data.prefix === row.prefix, e, 'RIP 决策缺少对应的本机路由更新');
    const { before, after } = update.data;
    const current = before ? { prefix: before.prefix, metric: before.metric, via: before.via,
      port: before.portId, direct: before.direct } : null;
    requireEvent(equalJSON(current, row.inputs.current), e, 'RIP 采集与更新前的路由不符');
    const metric = row.action === 'refresh' && before ? before.metric : row.decisionMetric;
    requireEvent(after && after.prefix === row.prefix && !after.direct && after.portId === e.portId &&
      after.via === e.data.neighborIp && after.metric === metric, e, 'RIP 决策与实际安装的路由不符');
    parent = update.seq;
  }
  const next = events[parent];
  if (next?.kind === 'ROUTE' && next.parentSeq === parent && next.nodeId === e.nodeId &&
      next.traceId === e.traceId && next.tMs === e.tMs) {
    requireEvent(false, next, 'RIP 实际更新多于决策，忽略条目不能安装路由');
  }
}

export function captureEvidence(project, result) {
  if (!result.sourceDigests) return;
  const events = result.events;
  const sends = new Set();
  for (const e of events) {
    const d = e.data;
    if (e.kind === 'SEND') sends.add(e.traceId);
    if (e.kind === 'PROTOCOL' && d.protocol === 'arp' && d.inputs) arpDecision(e, project, result, sends.has(e.traceId));
    if ((e.kind === 'TX' && d.medium === 'ethernet') ||
        (e.kind === 'PROTOCOL' && d.protocol === 'ethernet' && d.callback === 'on_encode')) arpSend(e, events);
    if (e.kind === 'RIP_RX') routes(e, events);
  }
}
