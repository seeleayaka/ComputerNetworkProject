import { names } from './lab-model.js';
import { Issue } from './contract.js';
import { stack } from './extension-model.js';

export const phaseNames = {
  pending: '等待请求', request: '发起请求', received: '收到请求', reply: '已发起应答',
  ignored: '对端静默', returned: '收到回执', lost: '去程判失',
};

export function service(traffic) {
  if (!traffic) return '默认 UDP';
  if (traffic.kind === 'ipv4') return 'IPv4 · 协议号 ' + traffic.protocol;
  if (traffic.kind === 'extension') return names[traffic.protocol] ?? traffic.protocol;
  if (traffic.kind === 'dns') return 'DNS A · ' + traffic.name;
  return traffic.kind === 'udp' ? `UDP ${traffic.srcPort} → ${traffic.dstPort}` : 'ICMP Echo';
}

// Callers pass the visible trace. Only the explicitly labelled whole-run comparison
// may pass all events. A reply decision does not establish receipt at the sender.
export function echoStatus(history, complete = false) {
  const sent = history.find(e => e.kind === 'SEND');
  if (sent?.data.traffic?.kind !== 'echo') return null;
  const events = history.filter(e => e.kind === 'ECHO');
  const last = events.at(-1);
  const phase = history.some(e => e.kind === 'LOST') ? 'lost' : last?.data.phase ?? 'pending';
  const label = phase === 'reply' && complete ? '未收到回执' : phaseNames[phase];
  const rttMs = phase === 'returned' ? last.tMs - sent.tMs : null;
  return { phase, label, events, rttMs, text: label + ' · RTT ' + (rttMs === null ? '—' : rttMs + ' ms') };
}

export const dnsNames = { query: '发起查询', received: '服务端收到查询', reply: '发出应答',
  returned: '客户端收到应答', ignored: '服务端忽略', client_ignored: '客户端忽略应答',
  pending: '尚未查询', lost: '查询判失' };

export function dnsStatus(history, complete = false) {
  const sent = history.find(e => e.kind === 'SEND');
  if (sent?.data.traffic?.kind !== 'dns') return null;
  const events = history.filter(e => e.kind === 'DNS'), last = events.at(-1);
  const ignored = last?.data.phase === 'reply' && history.some(e => e.kind === 'PROTOCOL' &&
    e.nodeId === sent.nodeId && e.seq > last.seq && e.data.protocol === 'dns' &&
    e.data.callback === 'on_response' && e.data.action === 'ignore');
  const phase = history.some(e => e.kind === 'LOST') ? 'lost' :
    ignored ? 'client_ignored' : last?.data.phase ?? 'pending';
  const rttMs = phase === 'returned' ? last.tMs - sent.tMs : null;
  const label = phase === 'returned' ? last.data.address ?? '名称不存在' :
    complete && phase === 'reply' ? '未收到应答' : dnsNames[phase];
  return { phase, label, events, rttMs, text: label + ' · RTT ' + (rttMs === null ? '—' : rttMs + ' ms') };
}

export function direction(h, send, project) {
  if (!h) return null;
  if (send.traffic?.kind === 'extension') {
    // The caller has already selected this trace. Its datagrams may have
    // distinct IP identifiers, including one per retransmission.
    const carrier = project && stack(project, send.traffic.protocol).at(-1);
    const number = carrier?.lower === 'udp' ? 17 : carrier?.lower === 'ipv4' ? carrier.number : null;
    if (h.protocol !== number) return null;
    if (h.src === send.src && h.dst === send.dst) return 'request';
    if (h.src === send.dst && h.dst === send.src) return 'reply';
    return null;
  }
  const echo = send.traffic?.kind === 'echo';
  if (h.ident !== send.packetId || h.protocol !== (echo ? 1 : 17)) return null;
  if (h.src === send.src && h.dst === send.dst) return 'request';
  if ((echo || send.traffic?.kind === 'dns') && h.src === send.dst && h.dst === send.src) return 'reply';
  return null;
}

export function checkEcho(history, send, target, terminal) {
  let previous = send;
  const d = send.data;
  const next = { SEND: 'request', request: 'received', received: 'DELIVER',
    DELIVER: d.traffic.reply ? 'reply' : 'ignored', reply: 'returned' };
  for (const e of history) {
    if (!['ECHO', 'DELIVER'].includes(e.kind)) continue;
    const phase = e.kind === 'ECHO' ? e.data.phase : e.kind;
    const expect = (ok, message) => {
      if (!ok) throw new Issue(`事件 #${e.seq} · ${message}`, `/payload/events/${e.seq - 1}`);
    };
    expect(e.seq > previous.seq && phase === next[previous.data.phase ?? previous.kind], '回显阶段与应答配置或顺序不符');
    const source = phase === 'request' || phase === 'returned';
    expect(e.nodeId === (source ? send.nodeId : target), '回显端点不符');
    if (e.kind === 'ECHO') {
      expect(e.data.identifier === d.packetId && e.data.sequence === d.packetId &&
        e.data.payloadBytes === d.ipBytes - 28 && !e.data.patch?.length, '回显标识、序号或长度不符');
    }
    if (!['received', 'returned'].includes(phase)) {
      expect(e.parentSeq === previous.seq && e.tMs === previous.tMs && e.portId === previous.portId,
        '回显与发起或交付事件不符');
    }
    previous = e;
  }
  const allowed = terminal.kind === 'LOST' ? ['request'] : ['reply', 'ignored', 'returned'];
  if (!allowed.includes(previous.data.phase)) throw new Issue('回显阶段与去程结果不符', `/payload/events/${terminal.seq - 1}`);
}
