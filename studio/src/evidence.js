// Corroborate observations in a completed replay without generating any traffic.
// The checks mirror netsim/wire/evidence.py and packets.py at the v1 boundary.
import { Issue } from './contract.js';
import { byte, ip, ipv4Header, ethernetFcs } from './frames.js';
import { checksum, equalJSON } from './report.js';

function requireEvent(ok, e, message) {
  if (!ok) throw new Issue(`事件 #${e.seq} · ${message}`, `/payload/events/${e.seq - 1}/data`);
}

function sameCall(a, b, matchPort = true) {
  return a && a.traceId === b.traceId && a.nodeId === b.nodeId && a.tMs === b.tMs &&
    (!matchPort || a.portId === b.portId);
}

function localRx(e, events) {
  let parent = events[e.parentSeq - 1], joined;
  while (sameCall(parent, e)) {
    if (parent.kind === 'RX' || parent.kind === 'HANDOFF' && parent.data.phase === 'receive') return { rx: parent, joined };
    if (parent.kind === 'REASSEMBLED' && !joined) joined = parent;
    else if (parent.kind !== 'PROTOCOL' || ['drop', 'wait', 'ignore'].includes(parent.data.action)) break;
    parent = events[parent.parentSeq - 1];
  }
  return {};
}

export function ethernet(raw, e) {
  requireEvent(typeof raw === 'string' && raw.length >= 128 && raw.length <= (raw.slice(24, 28) === '8100' ? 3044 : 3036) &&
    /^(?:[0-9a-fA-F]{2})+$/.test(raw), e, '缺少完整以太网帧');
  requireEvent(ethernetFcs(raw), e, '以太网帧校验不符');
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
  if (rx.kind === 'HANDOFF' && rx.data.service === 'datagram') {
    requireEvent(protocol === 17 && rx.data.raw?.length === 2 * length && !joined && rx.parentSeq > previous,
      e, '交接数据报的字节数或来源不符');
    return rx.data.raw;
  }
  const src = reply ? sent.dst : sent.src, dst = reply ? sent.src : sent.dst;
  const parts = new Map();
  for (const seq of new Set([rx.seq, ...(joined?.data.relatedSeq ?? [])])) {
    const item = events[seq - 1];
    const direct = item?.kind === 'HANDOFF' && item.data.phase === 'receive' && item.data.service === 'network';
    requireEvent((item?.kind === 'RX' || direct) && item.nodeId === e.nodeId && item.portId === e.portId &&
      item.traceId === e.traceId && item.parentSeq > previous && item.seq <= rx.seq, e, '重组收片时序或来源不符');
    const frame = direct ? null : received(item, events), packet = direct ? item.data.raw : frame.slice(28);
    const h = readHeader(packet, item);
    requireEvent((direct || frame.slice(24, 28) === '0800') && h.protocol === protocol && h.ident === sent.packetId &&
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

function trackReply(pending, event, events, send, protocol) {
  const { kind, data, nodeId } = event, sent = send.data;
  if (nodeId !== send.nodeId) return pending;
  if (kind === 'RX' && data.medium === 'ethernet') {
    const raw = events[event.parentSeq - 1].data.frameHex.toLowerCase();
    if (raw.length < 92 || raw.slice(24, 30) !== '080045') return pending;
    const h = ipv4Header(raw.slice(28, 68));
    if (h.protocol === protocol && h.src === sent.dst && h.dst === sent.src && h.ident === sent.packetId &&
        !h.mf && !h.offset && raw.slice(68, 72) === (protocol === 1 ? '0000' : '0035')) return event;
  }
  if (kind === 'REASSEMBLED' && data.ident === sent.packetId) return event;
  if (pending && pending.seq === event.parentSeq && pending.tMs === event.tMs) {
    if (kind === 'PROTOCOL') return ['drop', 'ignore'].includes(data.action) ? null : event;
    if (kind === 'PROTOCOL_OFF') return event;
    if (kind === 'DROP') return null;
  }
  return pending;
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
    }
    if (reply) pending = trackReply(pending, e, events, send, 1);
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

// Cross-check the recorded service boundary without running the protocol.
export function serviceEvidence(e, events, send, response, lab) {
  const parent = events[e.parentSeq - 1], d = e.data;
  if (e.kind === 'DROP') {
    if (d.reason.startsWith('disabled_')) {
      requireEvent(parent?.kind === 'PROTOCOL_OFF', e, '停用原因缺少对应的本机停用记录');
    }
    if (parent?.kind !== 'PROTOCOL_OFF') return;
    const { protocol, role } = parent.data;
    // Egress filtering may report the drop on the ingress port.
    requireEvent(sameCall(e, parent, role === 'receive') && d.reason === 'disabled_' + protocol + '_' + role,
    e, '丢弃原因或位置与本机停用的协议角色不符');
    return;
  }
  const receive = d.role === 'receive';
  if (receive && ['ethernet','ppp','ipv4','udp','rip'].includes(d.protocol)) {
    requireEvent(parent ? sameCall(parent, e) : !send, e, '协议接收与本机来源设备、端口、业务或时刻不符');
  }
  if (d.protocol !== 'udp') return;
  // A timer or link change can announce routes on several ports. RIP_TX and
  // its DROP use the triggering port (null for a timer), UDP uses the egress.
  const announce = !receive && !send && parent?.kind === 'RIP_TX';
  if (!receive) {
    if (!send && !announce) return; // A standalone startup callback has no wire exchange.
    requireEvent(sameCall(parent, e, !announce), e, 'UDP 发送与本机来源设备、端口、业务或时刻不符');
    if (send && lab && !lab.enabled.includes('ipv4')) {
      requireEvent(['SEND', 'DNS', 'EXTENSION'].includes(parent.kind), e, 'UDP 缺少本层输入');
    } else if (send) requireEvent(parent.kind === 'SUBNET' && (!d.inputs || parent.data.ip === d.inputs.src_ip),
      e, 'UDP 发送与本机子网选择不符');
  }
  const off = e.kind === 'PROTOCOL_OFF';
  if (off || d.action === 'drop') {
    const drop = events[e.seq];
    const reason = off ? 'disabled_udp_' + d.role : 'udp_' + d.role + '_drop';
    const validReason = d.builtin ? ['udp_checksum','udp_header','rip_udp'].includes(drop?.data.reason) :
      drop?.data.reason === reason;
    requireEvent(drop?.kind === 'DROP' && drop.parentSeq === e.seq && sameCall(drop, e, !announce) &&
      validReason, e, off ? '停用的协议角色缺少对应的 UDP 丢弃' :
      d.builtin ? '内置 UDP 拒绝后缺少本机丢弃' : 'UDP 拒绝后缺少本机丢弃');
  }
  if (off || !d.inputs || (!receive && d.action !== 'send')) return;
  const { src_ip: src, dst_ip: dst } = d.inputs;
  const raw = (receive ? d.inputs : d.outputs)?.raw;
  requireEvent(typeof raw === 'string' && /^(?:[a-f0-9]{2})*$/.test(raw), e, 'UDP 缺少有效的报文字节');
  if (send) {
    const sent = send.data;
    const extended = sent.traffic?.kind === 'extension';
    if (extended) response = src === sent.dst;
    requireEvent(src === (response ? sent.dst : sent.src) && dst === (response ? sent.src : sent.dst),
      e, 'UDP 调用地址与传输方向不符');
    if (receive) {
      const length = extended ? raw.length / 2 : response ? dnsMessage(sent, true).length / 2 + 8 : sent.ipBytes - 20;
      requireEvent(raw === datagram(e, events, sent, response, send.seq, 17, length),
        e, 'UDP 输入与本机收帧或重组字节不符');
    }
  }
  const size = raw.length / 2;
  const valid = size >= 8 && size <= 65535 && byte(raw, 4, 2) === size && byte(raw, 6, 2) !== 0 &&
    checksum(ipv4Hex(src) + ipv4Hex(dst) + '0011' + numberHex(size, 4) + raw) === 'FFFF';
  if (d.action === 'drop') {
    requireEvent(!d.builtin || !valid, e, '内置 UDP 解码拒绝了校验通过的完整报文');
    return;
  }
  const fields = receive ? d.outputs : d.inputs;
  requireEvent(valid && byte(raw, 0, 2) === fields?.src_port && byte(raw, 2, 2) === fields.dst_port &&
    raw.slice(16) === fields.payload, e, 'UDP 端口、校验和或载荷与报文不符');
}

function dnsDatagram(e, events, sent, response, start) {
  const expected = dnsMessage(sent, response);
  const { rx } = localRx(e, events);
  if (rx?.kind === 'HANDOFF' && rx.data.service === 'message') {
    requireEvent(rx.data.raw === expected && rx.parentSeq > start, e, 'DNS 消息交接内容不符');
    return;
  }
  const length = expected.length / 2 + 8;
  const body = datagram(e, events, sent, response, start, 17, length);
  const ports = [49152 + sent.packetId, 53];
  if (response) ports.reverse();
  const pseudo = ipv4Hex(sent.src) + ipv4Hex(sent.dst) + '0011' + numberHex(length, 4);
  requireEvent(ports.every((port, i) => byte(body, 2 * i, 2) === port) &&
    byte(body, 4, 2) === length && body.slice(16) === expected &&
    (byte(body, 6, 2) !== 0 && checksum(pseudo + body) === 'FFFF'), e, 'DNS 与真实 UDP 端口、长度、校验或消息不符');
}

function dnsDecision(e, sent, phase, previous, messages, events, start, source) {
  const d = e.data, { name, answerIp } = sent.traffic, txid = sent.packetId;
  const send = d.action === 'send';
  let valid, inputs, outputs;
  if (d.callback === 'on_query') {
    inputs = { name, txid };
    outputs = { raw: send ? messages.query : null };
    valid = phase === 'send' && previous.seq === e.parentSeq && sameCall(previous, e);
  } else if (d.callback === 'on_request') {
    inputs = { raw: messages.query, answer_ip: answerIp };
    outputs = { raw: send ? messages.reply : null };
    valid = phase === 'received' && previous.seq === e.parentSeq && sameCall(previous, e);
  } else {
    inputs = { raw: messages.reply, name, txid };
    outputs = { address: d.action === 'accept' ? answerIp : null };
    valid = phase === 'reply' && e.nodeId === source &&
      ['ignore', answerIp === null ? 'not_found' : 'accept'].includes(d.action);
    if (valid) dnsDatagram(e, events, sent, true, start);
  }
  requireEvent(valid && equalJSON(d.outputs, outputs) && (!d.inputs ||
    equalJSON(d.inputs, { ...inputs, now_ms: e.tMs })), e, 'DNS 程序的输入或返回值与实际事务不符');
}

function dnsCause(e, result, callback) {
  const role = callback === 'on_request' ? 'responder' : 'initiator';
  const local = result.deviceRoles?.[e.nodeId]?.dns?.[role];
  const version = local === undefined ? result.protocolRoles?.dns?.[role] : local;
  const parent = result.events[e.parentSeq - 1];
  requireEvent(version !== null && sameCall(parent, e), e, 'DNS 角色已关闭或缺少本机来源');
  const call = parent.kind === 'PROTOCOL' && parent.data.protocol === 'dns';
  if (version === undefined && !result.captureBuiltins) {
    requireEvent(!call, e, 'DNS 内置处理来源不符');
    return { cause: parent };
  }
  requireEvent(call && parent.data.callback === callback, e, 'DNS 缺少对应的程序调用');
  const cause = result.events[parent.parentSeq - 1];
  requireEvent(sameCall(cause, e), e, 'DNS 调用与本端记录时刻、端口不符');
  return { cause, action: parent.data.action };
}

export function dnsEvidence(history, result, send, target, terminal) {
  const { events } = result;
  let pending, responsePhase = 'reply';
  const sent = send.data, versions = { query: dnsMessage(sent, false), reply: dnsMessage(sent, true) };
  let previous = send, phase = 'send', start = send.seq;
  for (const e of history) {
    const d = e.data, opposite = phase === 'reply' || phase === 'returned';
    if (phase === 'reply') pending = trackReply(pending, e, events, send, 17);
    if (e.kind === 'PROTOCOL' && d.protocol === 'dns') {
      dnsDecision(e, sent, phase, previous, versions, events, start, send.nodeId);
    }
    if (e.kind === 'REASSEMBLED') {
      requireEvent(phase === 'query' || phase === 'reply', e, 'DNS 重组缺少对应的查询或应答');
      dnsDatagram(e, events, sent, opposite, start);
    }
    if (e.kind === 'SPLIT' || e.kind === 'FORWARD') headers(e, sent, opposite, 17);
    if (e.kind !== 'DNS' && e.kind !== 'DELIVER') continue;
    const next = e.kind === 'DELIVER' ? 'deliver' : d.phase;
    const valid = { send: ['query'], query: ['received'], received: ['deliver'],
      deliver: [responsePhase], reply: ['returned'] };
    const source = next === 'query' || next === 'returned';
    requireEvent(valid[phase]?.includes(next) && e.nodeId === (source ? send.nodeId : target) && !d.patch?.length,
      e, 'DNS 阶段、端点或顺序不符');
    if (next === 'received' || next === 'returned') {
      dnsDatagram(e, events, sent, opposite, start);
      if (next === 'returned') {
        const { action } = dnsCause(e, result, 'on_response');
        requireEvent(action !== 'ignore', e, '已忽略的 DNS 应答不能记为返回');
        pending = null;
      }
    } else if (next === 'query' || next === 'deliver') {
      const { cause, action } = dnsCause(e, result, next === 'query' ? 'on_query' : 'on_request');
      requireEvent(cause === previous && action !== 'drop', e, 'DNS 与触发记录不符');
      if (action === 'ignore') responsePhase = 'ignored';
    } else {
      requireEvent(previous.seq === e.parentSeq && sameCall(previous, e), e, 'DNS 应答与本机交付记录不符');
    }
    if (next !== 'deliver') {
      const response = next === 'reply' || next === 'returned';
      requireEvent(d.name === sent.traffic.name && d.txid === sent.packetId &&
        d.address === (response ? sent.traffic.answerIp : null) &&
        d.raw === (response ? versions.reply : versions.query), e, 'DNS 事务、名称、地址或字节不符');
    }
    if (next === 'query' || next === 'reply') start = e.seq;
    previous = e;
    phase = next;
  }
  requireEvent(!pending && (terminal.kind === 'LOST' ? ['send','query'] : ['reply','returned','ignored']).includes(phase),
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
    let parent = e.parentSeq, frame;
    for (const protocol of ['ethernet', 'line']) {
      if (result.lab && !result.lab.enabled.includes(protocol)) continue;
      const local = result.deviceRoles?.[e.nodeId]?.[protocol]?.receive;
      const selected = local === undefined ? result.protocolRoles?.[protocol]?.receive : local;
      if (selected === undefined && !result.captureBuiltins) continue;
      const decoded = events[parent - 1];
      requireEvent(selected !== null && decoded?.kind === 'PROTOCOL' && decoded.data.protocol === protocol,
        e, '跨零点的 ARP 调用缺少本机解码证据');
      const data = decoded.data;
      requireEvent(sameCall(decoded, e) && data.callback === 'on_decode' && data.action === 'accept' && data.inputs,
        e, '跨零点的 ARP 调用缺少解码证据');
      const bytes = protocol === 'line' ? data.outputs.payload : data.inputs.raw;
      requireEvent(typeof bytes === 'string' && (!frame || frame === bytes), e, '跨零点的物理帧与链路帧不符');
      frame = bytes;
      parent = decoded.parentSeq;
    }
    requireEvent(parent === null, e, '跨零点的 ARP 解码记录与来源不符');
    if (!frame) return; // Both decoders were unrecorded built-ins before the ARP call.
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

function isLine(e, role) {
  return (e?.kind === 'PROTOCOL' || e?.kind === 'PROTOCOL_OFF') &&
    e.data.protocol === 'line' && e.data.role === role;
}

// Encode may precede TX by the queue delay. Decode and an immediate local
// rejection, if present, must stay in the RX call at this port and time.
export function lineEvidence(e, result, fromSend) {
  if (result.lab && !result.lab.enabled.includes('line')) {
    requireEvent(!e.data.preheatLevels, e, '未选配的物理层不能附加编码记录');
    return;
  }
  const { events } = result, d = e.data;
  const parent = ev => events[ev.parentSeq - 1];
  const required = role => result.captureBuiltins ||
    Object.hasOwn(result.deviceRoles?.[e.nodeId]?.line || {}, role) ||
    Object.hasOwn(result.protocolRoles?.line || {}, role);
  const reject = (cause, reason) => {
    const next = events[cause.seq];
    requireEvent(next?.kind === 'DROP' && sameCall(next, cause) && next.parentSeq === cause.seq &&
      next.data.reason === reason, cause, '物理层拒绝后缺少对应的本端丢弃记录');
  };
  if (e.kind === 'TX') {
    const encode = parent(e);
    const queuedAt = e.tMs - d.queuedMs;
    const configured = result.deviceRoles?.[e.nodeId]?.line?.send;
    const selected = configured === undefined ? result.protocolRoles?.line?.send : configured;
    requireEvent(selected !== null, e, '本机已关闭物理层发送');
    const crossing = e.parentSeq === null && queuedAt < 0 && required('send');
    requireEvent(crossing === Object.hasOwn(d, 'preheatLevels'), e, '跨零点发送电平缺失或出现在非预热帧');
    if (crossing) {
      const raw = d.preheatLevels, frame = d.frameHex.toLowerCase();
      requireEvent(typeof raw === 'string' && /^[0-9a-f]+$/.test(raw) &&
        [frame.length, frame.length * 2].includes(raw.length) && (selected !== undefined || raw === frame),
      e, '跨零点的物理层样值与发送帧或码型不符');
      return;
    }
    if (encode?.kind === 'LAB_INPUT' && encode.data.body.levels) {
      requireEvent(encode.data.body.payload.toLowerCase() === d.frameHex.toLowerCase() &&
        encode.portId === e.portId && encode.nodeId === e.nodeId && encode.traceId === e.traceId, e, '样值来源不符');
      return;
    }
    if (!isLine(encode, 'send')) {
      requireEvent(!required('send'), e, '缺少物理层编码记录');
      return;
    }
    const { action, inputs, outputs } = encode.data;
    const frame = d.frameHex.toLowerCase(), raw = outputs?.raw;
    requireEvent(encode.kind === 'PROTOCOL' && action === 'send' && encode.tMs === queuedAt && encode.nodeId === e.nodeId &&
      encode.portId === e.portId && encode.traceId === e.traceId && (!inputs || inputs.payload === frame) &&
      typeof raw === 'string' && [frame.length, frame.length * 2].includes(raw.length) &&
      /^[0-9a-f]+$/.test(raw), e, '物理层编码与发送帧或端口不符');
  } else if (e.kind === 'RX') {
    const tx = parent(e), encode = parent(tx), next = events[e.seq];
    const frame = tx.data.frameHex.toLowerCase();
    const raw = isLine(encode, 'send') ? encode.data.outputs.raw :
      encode?.data?.body?.levels?.toLowerCase() ?? tx.data.preheatLevels ?? frame;
    if (required('receive')) {
      requireEvent(isLine(next, 'receive') && sameCall(next, e) && next.parentSeq === e.seq,
        e, '到达帧缺少对应的物理层接收');
      if (next.kind === 'PROTOCOL_OFF') return;
      requireEvent(!next.data.inputs || next.data.inputs.raw === raw, next, '物理层收发电平不一致');
      if (next.data.action !== 'drop' && next.data.outputs.payload !== frame) reject(next, 'line_decode_mismatch');
    } else if (frame !== raw) reject(e, 'line_decode_mismatch');
  } else if (d.protocol === 'line' && ['PROTOCOL','PROTOCOL_OFF'].includes(e.kind)) {
    const send = d.role === 'send';
    if (!send) {
      const rx = parent(e);
      requireEvent(rx ? rx.kind === 'RX' && sameCall(e, rx) && rx.seq === e.seq - 1 : !fromSend,
        e, '物理层解码与实际到达帧不符');
    }
    if (e.kind === 'PROTOCOL_OFF') reject(e, 'disabled_line_' + d.role);
    else if (d.action === 'drop') reject(e, send ? 'line_encode_drop' : 'line_decode_drop');
    else if (d.builtin) requireEvent(d.inputs[send ? 'payload' : 'raw'] === d.outputs[send ? 'raw' : 'payload'],
      e, '内置不归零码改变了比特');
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
