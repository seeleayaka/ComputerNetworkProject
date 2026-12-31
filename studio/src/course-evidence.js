import { calculation, sentDatagram } from './datagrams.js';
import { ipv4Header } from './frames.js';
import { broadcast } from './lab-model.js';
import { portAt } from './project.js';
import { actualEdge, teachingRoles } from './course-catalog.js';

// Inspect a completed local run once. Each proof is revealed only when the
// student's cursor reaches its last contributing event.
const cache = new WeakMap();
const proof = (event, text) => ({ seq: event.seq, text });

function switching(events, roles) {
  const frames = new Map();
  let first;
  for (const e of events) {
    if (e.kind === 'LAB_INPUT' && e.data.body.kind === 'ethernet') frames.set(e.traceId, { source: e.nodeId });
    const frame = frames.get(e.traceId);
    if (!frame) continue;
    if (e.kind === 'SWITCH' && e.nodeId === roles.S1.id) frame.decision = e.data;
    const d = frame.decision;
    if (e.kind !== 'LAB_OUTPUT' || !d?.learn) continue;
    if (frame.source === roles.H1.id && e.nodeId === roles.H2.id && d.dstMac !== broadcast && d.outputs.length === 2) {
      first = { ...proof(e, '首次泛洪到 ' + d.outputs.join('、')), port: d.ingress, mac: d.srcMac, target: d.dstMac };
    }
    if (first && frame.source === roles.H2.id && e.nodeId === roles.H1.id &&
      d.srcMac === first.target && d.dstMac === first.mac && d.outputs.length === 1 && d.outputs[0] === first.port) {
      return { first, result: proof(e, first.text + '，回复只从 ' + first.port + ' 转出。') };
    }
  }
  return { first };
}

function routes(course, run, roles) {
  const { project, events } = run;
  const find = key => {
    const [from, to] = key.split('-');
    return actualEdge(project, roles, { from, to });
  };
  const hops = course.via.map(neighbor => {
    const edge = find('R1-' + neighbor);
    return edge && { id: roles[neighbor].id, port: edge.from.portId, ip: portAt(project, edge.to)?.ip };
  });
  const faults = (course.actions || []).map(a => ({ ...a, linkId: find(a.edge)?.link.id }));
  const learned = [], fragments = new Set();
  let delivered = false, changed = 0;
  for (const e of events) {
    const d = e.data;
    if (course.mtu && e.kind === 'SPLIT' && d.mtu === 620 && e.nodeId === roles.R2.id) fragments.add(e.traceId);
    if (e.kind === 'REASSEMBLED' && fragments.has(e.traceId) && e.nodeId === roles.H2.id) delivered = true;
    const action = faults[changed];
    if (action && e.kind === 'LINK' && d.linkId === action.linkId && e.tMs === action.ms && d.up === action.up) changed++;
    const next = hops[learned.length];
    if (next && e.kind === 'ROUTE' && e.nodeId === roles.R1.id && d.prefix === '192.168.20.0/24' &&
        d.after?.metric < 16 && changed === learned.length &&
        d.after.portId === next.port && d.after.via === next.ip) learned.push(next.id);
    if (learned.length === hops.length && (!course.mtu || delivered)) {
      return proof(e, roles.R1.id + ' 到 192.168.20.0/24 的下一跳为 ' + learned.join(' → ') +
        (course.mtu ? '。北线分片在目的端重组。' : '。'));
    }
  }
}

function packets(course, events, roles) {
  const sent = events.find(e => e.kind === 'SEND' && e.nodeId === roles.H1.id);
  if (!sent) return;
  if (course.id === 'queue') {
    const queued = events.find(e => e.kind === 'TX' && e.nodeId === sent.nodeId &&
      e.data.queuedMs > 0 && sentDatagram(e));
    return queued && proof(queued, '这帧排队 ' + queued.data.queuedMs + ' ms，发送耗时 ' + queued.data.txMs + ' ms。');
  }
  const trace = events.filter(e => e.traceId === sent.traceId);
  const end = trace.find(e => e.kind === 'DELIVER' && e.nodeId === roles.H2.id);
  if (!end) return;
  const find = kind => trace.find(e => e.kind === kind);
  if (course.id === 'mask') {
    const request = trace.find(e => e.kind === 'ARP' && e.nodeId === sent.nodeId && e.data.op === 'request');
    if (request?.data.targetIp === '192.168.10.1' && find('FORWARD')) {
      return proof(end, '先解析网关 ' + request.data.targetIp + '，最终交付给 ' + end.data.dst + '。');
    }
  } else if (course.id === 'forward') {
    const hop = find('FORWARD')?.data;
    const out = hop?.headersOut[0];
    if (find('SWITCH') && out && hop.headerIn.ttl === sent.data.ttl && out.ttl === hop.headerIn.ttl - 1) {
      return proof(end, '经过交换机时 TTL 仍为 ' + hop.headerIn.ttl + '，经路由器转发后为 ' + out.ttl + '。');
    }
  } else if (course.id === 'fragments') {
    const split = find('SPLIT')?.data, joined = find('REASSEMBLED')?.data;
    if (split?.mtu === 620 && split.headersOut.length === 3 && joined?.payloadBytes === sent.data.ipBytes - 20) {
      return proof(end, '三片载荷分别为 ' + split.headersOut.map(h => h.len - 20).join('、') +
        ' B。重组得到 ' + joined.payloadBytes + ' B。');
    }
  } else {
    const tx = trace.find(e => e.kind === 'TX' && e.nodeId === sent.nodeId && sentDatagram(e));
    const raw = tx && sentDatagram(tx)?.slice(0, 40);
    if (!raw) return;
    const h = ipv4Header(raw);
    if (course.id === 'checksum') {
      const check = calculation(raw, 10);
      if (check?.valid) return proof(end, '首部校验和 0x' + check.recorded + '，验算得到 0x' + check.residual + '。');
    } else if (h.protocol === 17 && h.len === sent.data.ipBytes) {
      return proof(end, '首部 20 B，总长 ' + h.len + ' B，TTL ' + h.ttl + '，协议号 ' + h.protocol + '。');
    }
  }
}

function inspect(course, run) {
  const { events } = run, roles = teachingRoles(run.project);
  if (course.id === 'lan') return switching(events, roles);
  if (course.id === 'arp') {
    const request = events.find(e => e.kind === 'ARP' && e.nodeId === roles.H1.id &&
      e.data.op === 'request' && e.data.outcome === 'sent' && e.data.targetIp === '192.168.10.1');
    const trace = request && events.filter(e => e.traceId === request.traceId);
    const reply = trace?.find(e => e.kind === 'ARP' && e.nodeId === roles.H1.id &&
      e.data.op === 'reply' && e.data.outcome === 'learned');
    const entry = reply?.data.patch?.flatMap(p => p.value).find(row => row.ip === request.data.targetIp);
    if (entry && trace.some(e => e.kind === 'SWITCH' && e.nodeId === roles.S1.id && e.data.outputs.length === 2) &&
        trace.some(e => e.kind === 'ARP' && e.nodeId === roles.R1.id && e.data.op === 'reply' && e.data.outcome === 'sent')) {
      return { result: proof(reply, '广播后收到应答。' + entry.ip + ' 对应 ' + entry.mac + '。') };
    }
    return {};
  }
  return { result: course.via ? routes(course, run, roles) : packets(course, events, roles) };
}

export function courseEvidence(course, run) {
  if (!run?.state.seq) return {};
  if (cache.get(run)?.course !== course) cache.set(run, { course, ...inspect(course, run) });
  const { first, result } = cache.get(run);
  return { first: first?.seq <= run.state.seq ? first : null, result: result?.seq <= run.state.seq ? result : null };
}
