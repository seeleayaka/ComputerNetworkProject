import { Issue } from './contract.js';
import { keyOf } from './project.js';

export const statuses = { delivered: '已交付', pending: '待决', lost: '已判失' };
export const labels = {
  PROTOCOL: '程序决策',
  SEND: '发出原报', SUBNET: '子网判断', ARP: '地址解析', SWITCH: '交换决策',
  RIP_RX: '接收通告', RIP_TX: '发送通告', ROUTE: '路由更新', LINK: '链路变化',
  TX: '发送帧', RX: '接收帧', WIRE_DROP: '链路丢帧', FORWARD: '路由转发',
  SPLIT: '分片', REASSEMBLED: '重组完成', ICMP: '差错通知', DROP: '局部丢弃',
  DELIVER: '交付', LOST: '原报判失',
};

export function summary({ kind, data: d }) {
  switch (kind) {
    case 'PROTOCOL': return `${d.protocol}.${d.role} · ${d.action} · ${d.reason}`;
    case 'SEND': return `${d.src} → ${d.dst} · ${d.ipBytes} B · TTL ${d.ttl}`;
    case 'SUBNET': return `${d.localNet} / ${d.targetNet} · 下一跳 ${d.nextHop ?? '未记录'}`;
    case 'ARP': return `${d.op} · ${d.targetIp} · ${d.outcome}`;
    case 'SWITCH': return `${d.ingress} → ${d.outputs.join('、') || '不转发'} · ${d.reason}`;
    case 'RIP_RX': case 'RIP_TX': return `${d.neighborIp} · ${d.entries.length} 条路由`;
    case 'ROUTE': return `${d.prefix} · ${d.before?.metric ?? '—'} → ${d.after?.metric ?? '—'} · ${d.reason}`;
    case 'LINK': return `${d.linkId} · ${d.up ? '接通' : '断开'} · 代际 ${d.epoch}`;
    case 'TX': case 'RX': case 'WIRE_DROP':
      return `${d.from.nodeId} → ${d.to.nodeId} · ${d.medium.toUpperCase()} · ${d.frameBytes} B${d.reason ? ' · ' + d.reason : ''}`;
    case 'FORWARD': case 'SPLIT':
      return `${d.ingress} → ${d.egress} · MTU ${d.mtu} · ${d.headersOut.map(h => h.len).join(' + ')} B`;
    case 'REASSEMBLED': return `ID ${d.ident} · 载荷 ${d.payloadBytes} B`;
    case 'ICMP': return `${d.type}/${d.code} · ${d.phase}`;
    case 'DROP': case 'LOST': return d.reason;
    case 'DELIVER': return `${d.dst} · ${d.ipBytes} B`;
    default: return kind;
  }
}

export function dropCondition(replay, event, index) {
  if (event.kind !== 'SPLIT' || !event.data.headersOut[index] || event.seq > replay.state.seq) {
    throw new Issue('请选择游标之前的有效分片');
  }
  const packet = replay.state.packets.get(event.traceId);
  return { flowId: packet.flowId, ordinal: packet.ordinal, nodeId: event.nodeId,
    portId: event.data.egress, fragmentIndex: index + 1 };
}

export function displayHex(hex) {
  return hex.match(/.{1,2}/g)?.join(' ').toUpperCase() || '';
}

export function checksum(hex) {
  let sum = 0;
  for (let i = 0; i < hex.length; i += 4) {
    sum += parseInt(hex.slice(i, i + 4), 16);
    sum = (sum & 0xffff) + (sum >>> 16);
  }
  return sum.toString(16).toUpperCase().padStart(4, '0');
}

export function packetsCSV(result) {
  const keys = ['traceId', 'flowId', 'ordinal', 'sentMs', 'doneMs', 'status', 'reason', 'fragments', 'path'];
  const field = data => {
    const value = Array.isArray(data) ? data.join(' -> ') : String(data ?? '');
    const safe = /^[\s\uFEFF]*[+=@-]|^[\t\r\n]/.test(value) ? "'" + value : value;
    return /[",\r\n]/.test(safe) ? '"' + safe.replaceAll('"', '""') + '"' : safe;
  };
  const rows = result.metrics.packets.map(p => keys.map(k => field(p[k])).join(','));
  return [keys.join(','), ...rows, ''].join('\r\n');
}

export function pairPackets(a, b) {
  const rows = new Map();
  for (const [i, run] of [a, b].entries()) {
    for (const p of run.result.metrics.packets) {
      const key = p.flowId + ' · ' + p.ordinal;
      if (!rows.has(key)) rows.set(key, { key, pair: [null, null] });
      rows.get(key).pair[i] = p;
    }
  }
  return [...rows.values()];
}

export function differences(a, b) {
  const rows = [];
  function walk(left, right, path) {
    if (left === right) return;
    if (left && right && typeof left === 'object' && typeof right === 'object') {
      const keyed = Array.isArray(left) && [...left, ...right].every(v => v?.id);
      const index = arr => Object.fromEntries(arr.map(v => [v.id, v]));
      if (keyed) return walk(index(left), index(right), path);
      const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
      for (const k of keys) walk(left[k], right[k], path + '/' + k);
    } else {
      rows.push([path, left, right]);
    }
  }
  walk(JSON.parse(keyOf(a)), JSON.parse(keyOf(b)), '');
  return rows;
}

export function firstDifference(a, b) {
  if (JSON.stringify(a.result.initial) !== JSON.stringify(b.result.initial)) return '初始状态不同';
  const count = Math.max(a.events.length, b.events.length);
  for (let i = 0; i < count; i++) {
    if (JSON.stringify(a.events[i]) !== JSON.stringify(b.events[i])) return `首个不同事件 #${i + 1}`;
  }
  return JSON.stringify(a.result.metrics) === JSON.stringify(b.result.metrics) ? '事件与统计一致' : '统计不同';
}
