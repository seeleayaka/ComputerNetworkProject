import { addressPair, trackControl } from './runtime-evidence.js';
import { checkDraft, checkMessage, Issue } from './contract.js';
import { ends, same, keyOf, problems } from './project.js';
import { frameFields } from './frames.js';
import { equalJSON } from './report.js';
import { checkEcho } from './traffic.js';
import { checkCapture, checkRecord } from './capture.js';
import { captureEvidence, echoEvidence, dnsEvidence, lineEvidence, serviceEvidence, splitEvidence } from './evidence.js';
import { effectiveId, sameRoles, validDecision } from './library.js';
import { checkReadings, checkFault } from './signals.js';
import { overrides } from './roles.js';
import { labSchedule, participating } from './lab-evidence.js';

export function upperBound(items, tMs) {
  let a = 0, b = items.length;
  while (a < b) {
    const mid = (a + b) >>> 1;
    if (items[mid].tMs <= tMs) a = mid + 1;
    else b = mid;
  }
  return a;
}

function requireAt(condition, message, e) {
  if (!condition) throw new Issue(e ? `事件 #${e.seq} · ${message}` : message);
}

function assertKeys(dict, items, label) {
  requireAt(Object.keys(dict).length === items.length && items.every(x => Object.hasOwn(dict, x.id)),
    `${label}与提交工程不符`);
}

function checkTables(node, key, rows, e) {
  if (key === 'reassembly') {
    for (const row of rows) requireAt(row.ranges.every(([a, b]) => a < b), '重组范围无效', e);
  } else {
    for (const row of rows) requireAt(Object.hasOwn(node.ports, row.portId), '表项端口不存在', e);
  }
}

// Each ROUTE replaces the entire table but may change only its own prefix.
// Keep the independently derived rows, never the order supplied by the file.
function checkRouteUpdate(table, e) {
  const { prefix, before, after, patch = [] } = e.data;
  const changes = patch.filter(item => item.path === `/nodes/${e.nodeId}/routes`);
  requireAt(table && e.data.causeSeq === e.parentSeq, '路由更新的原因与父事件不符', e);
  requireAt(equalJSON(table.get(prefix) ?? null, before), '更新前的路由与上一时刻不符', e);
  requireAt(!after || after.prefix === prefix, '更新后的路由前缀不符', e);
  if (!changes.length && equalJSON(before, after)) return;
  requireAt(changes.length === 1, '路由更新缺少唯一的整表补丁', e);
  if (after) table.set(prefix, after);
  else table.delete(prefix);
  const rows = changes[0].value;
  requireAt(rows.length === table.size && new Set(rows.map(r => r.prefix)).size === table.size &&
    rows.every(r => equalJSON(r, table.get(r.prefix))), '路由表补丁与本次更新不符或改动了其他前缀', e);
}

function checkActions(project, { initial, events }) {
  const links = new Map(project.links.map(l => [l.id, { up: l.up, epoch: 0 }]));
  const starts = new Map(project.links.map(l => [l.id, -project.settings.warmupMs]));
  const changes = events.filter(e => e.kind === 'LINK');
  const actions = [...project.actions].sort((a, b) => a.tMs - b.tMs);
  for (const action of actions) {
    if (action.tMs >= 0) break;
    const link = links.get(action.linkId);
    if (link.up !== action.up) {
      link.up = action.up;
      link.epoch++;
      starts.set(action.linkId, action.tMs);
    }
  }
  for (const [id, { up, epoch }] of links) {
    requireAt(initial.links[id].up === up && initial.links[id].epoch === epoch, '链路初态与预热计划不符');
  }
  let pos = 0;
  for (const action of actions) {
    if (action.tMs < 0) continue;
    const link = links.get(action.linkId);
    if (link.up === action.up) continue;
    link.up = action.up;
    const e = changes[pos++];
    requireAt(e && e.tMs === action.tMs && e.data.linkId === action.linkId && e.data.up === action.up &&
      (!project.lab || e.parentSeq === action.parent),
      '链路事件与工程计划不符', e);
  }
  requireAt(changes.length === pos, '回放中存在工程未配置的通断动作');
  return starts;
}

function checkInjection(project, result, traces) {
  const spec = project.settings.dropOnce;
  const dropped = result.events.filter(e => ['WIRE_DROP', 'HANDOFF'].includes(e.kind) && e.data.reason === 'injected');
  const missed = result.warnings.some(w => w.includes('dropOnce') && w.includes('未命中'));
  if (!dropped.length && !!spec === missed) return;
  if (spec && !missed && dropped.length === 1) {
    const tx = result.events[dropped[0].parentSeq - 1];
    const trace = traces.get(tx.traceId);
    const send = trace.find(e => e.kind === 'SEND')?.data;
    const header = tx.kind === 'HANDOFF'
      ? (tx.data.service === 'network' && tx.data.raw?.slice(0, 40).toLowerCase()) : frameFields(tx.data).header?.hex;
    const split = trace.findLast(e => e.seq < tx.seq && e.kind === 'SPLIT' &&
      e.nodeId === tx.nodeId && e.data.egress === tx.portId);
    const expected = split?.data.headersOut[spec.fragmentIndex - 1];
    if (send?.flowId === spec.flowId && send.ordinal === spec.ordinal && tx.nodeId === spec.nodeId &&
        tx.portId === spec.portId && expected && expected.hex.toLowerCase() === header) return;
  }
  throw new Issue('丢片记录与工程指定的原报、出口或片序不符', '/settings/dropOnce');
}

// Each hop must have a matching TX/RX after the previous arrival. Flood copies
// and fragments can share a trace. Control traffic must not prove a data hop.
function checkHops(packet, history, send, terminal, control, index) {
  let hop = 1, previous = send.seq;
  for (const e of history) {
    if (e.seq <= send.seq) continue;
    if (e.seq >= terminal.seq || hop === packet.path.length) break;
    const incoming = e.kind === 'RX' ? e.data.from : e.kind === 'HANDOFF' && e.data.phase === 'receive' ? e.data.peer : null;
    if (incoming && !control.has(e.seq) && e.parentSeq > previous &&
        incoming.nodeId === packet.path[hop - 1] && e.nodeId === packet.path[hop]) {
      previous = e.seq;
      hop++;
    }
  }
  if (hop !== packet.path.length) {
    throw new Issue('逐包路径缺少同一原报按顺序发送和接收的帧', `/payload/metrics/packets/${index}/path/${hop}`);
  }
}

function checkLossEndpoint(packet, terminal, events, control, index) {
  if (terminal.kind !== 'LOST' || packet.fragments || terminal.parentSeq === null ||
      packet.path.at(-1) === terminal.nodeId) return;
  let cause = events[terminal.parentSeq - 1];
  if (cause.kind !== 'DROP' || cause.data.reason !== packet.reason ||
      packet.reason === 'mac_filter' || packet.reason === 'duplicate') return;

  // Only a local data RX proves arrival. Protocol decisions may separate it from DROP.
  while (cause.traceId === packet.traceId && cause.nodeId === terminal.nodeId && !control.has(cause.seq)) {
    if (cause.kind === 'RX') {
      throw new Issue('未分片原报的路径缺少已收帧并丢弃该报的设备', `/payload/metrics/packets/${index}/path`);
    }
    if (cause.parentSeq === null) return;
    cause = events[cause.parentSeq - 1];
  }
}

// A complete schema check precedes this pass. Only existing, whitelisted
// pointers can be replaced. Validation finishes before a run is published.
function verify(project, result) {
  const { initial, events, endMs, metrics } = result;
  checkCapture(project, result);
  const actual = labSchedule(project, result);
  const local = Object.fromEntries(Object.entries(overrides(project)).map(([id, choices]) =>
    [id, participating(project, choices)]).filter(([, choices]) => Object.keys(choices).length));
  const native = ['link', 'physical'].includes(project.lab?.layer);
  requireAt(sameRoles(participating(project, project.protocols?.roles), result.protocolRoles), '协议角色与本轮工程不符');
  if (!equalJSON(local, result.deviceRoles ?? {})) {
    throw new Issue('本机协议选择与本轮工程不符', '/payload/deviceRoles');
  }
  if (!!project.settings.captureBuiltins !== !!result.captureBuiltins) {
    throw new Issue('内置处理记录设置与本轮工程不符', '/payload/captureBuiltins');
  }
  assertKeys(initial.nodes, project.nodes, '设备');
  assertKeys(initial.links, project.links, '链路');
  const starts = checkActions(actual, result);
  const states = structuredClone(initial.links);
  const links = new Map(project.links.map(l => [l.id, l]));
  const nodes = new Map(project.nodes.map(n => [n.id, n]));
  const frames = new Map(), busy = new Map(), sends = new Map(), done = new Map();
  const traces = new Map(), control = new Set(), routeTables = new Map();
  const dnsReplies = new Set();
  for (const n of project.nodes) {
    const node = initial.nodes[n.id];
    assertKeys(node.ports, n.ports, n.id + ' 的端口');
    for (const port of n.ports) {
      const resolved = node.ports[port.id];
      requireAt(['medium', 'mtu', 'ip', 'mac', 'bits', 'gateway'].every(key =>
        native && ['ip', 'bits', 'gateway'].includes(key) ? resolved[key] == null :
        port[key] == null || String(resolved[key]).toLowerCase() === String(port[key]).toLowerCase()),
      `${n.id} · ${port.id} 配置不符`);
    }
    for (const table of ['fdb', 'arp', 'routes', 'reassembly']) checkTables(node, table, node[table]);
    const routes = new Map(node.routes.map(row => [row.prefix, row]));
    requireAt(routes.size === node.routes.length, n.id + ' 初始路由前缀重复');
    routeTables.set(n.id, routes);
  }
  for (const link of project.links) {
    for (const end of ends(link)) {
      requireAt(initial.nodes[end.nodeId].ports[end.portId].up === states[link.id].up, '初态链路与端口不符');
    }
  }

  const plan = actual.flows.flatMap(flow => Array.from({ length: flow.count }, (_, index) =>
    ({ flow, ordinal: index + 1, tMs: flow.startMs + index * flow.intervalMs })))
    .sort((a, b) => a.tMs - b.tMs || (a.flow.parent ?? 0) - (b.flow.parent ?? 0) || (a.flow.id < b.flow.id ? -1 : a.flow.id > b.flow.id ? 1 : 0));
  const lastAction = project.actions.reduce((t, a) => Math.max(t, a.tMs), 0);
  if (!project.lab) requireAt(endMs >= Math.max(lastAction, plan.at(-1)?.tMs ?? 0) + Math.max(2500, project.settings.periodMs + 500),
    '回放未达到工程的最短观察窗口');
  const stops = new Map();
  let last = 0, fragments = 0, delivered = 0, attempted = 0;
  for (const [index, e] of events.entries()) {
    const { kind, seq, tMs, data: d, nodeId, portId, traceId: trace, parentSeq } = e;
    const expect = (ok, message) => requireAt(ok, message, e);
    expect(seq === index + 1 && last <= tMs && tMs <= endMs, '事件序号或时间无效');
    last = tMs;
    expect(parentSeq === null || parentSeq < seq, '原因不是更早的事件');
    // Classify the entire trace even when the claimed path stops early.
    // An ARP lookup or reply can resume the original data branch.
    if (sends.has(trace) && !done.has(trace) && (['ICMP', 'RIP_TX', 'RIP_RX'].includes(kind) ||
        (kind === 'ARP' ? d.outcome === 'sent' : control.has(parentSeq)))) {
      control.add(seq);
    }
    const node = nodes.get(nodeId);
    const hasPort = id => !!node && Object.hasOwn(initial.nodes[nodeId].ports, id);
    expect(nodeId === null || node, '引用了未知设备');
    expect(portId === null || hasPort(portId), '引用了未知端口');
    if (kind === 'HANDOFF') checkFault(e, sends.get(trace), expect);
    if (kind === 'EXTENSION' || kind === 'RIP_RX' || d.observations) {
      checkReadings(project, e, sends.get(trace), expect, events[parentSeq - 1]);
    }
    if (kind === 'CONTROL') trackControl(stops, e);
    const stop = stops.get('protocol/' + nodeId + '/' + d.protocol);
    const patch = d.patch ?? [];
    if (kind !== 'LINK') {
      for (const { path, value } of patch) {
        const [, group, key, field] = path.split('/');
        expect(node && group === 'nodes' && key === nodeId &&
          ['arp', 'routes', 'fdb', 'reassembly'].includes(field), '无效的协议表补丁 ' + path);
        expect(field !== 'routes' || kind === 'ROUTE', '路由表只能由 ROUTE 事件更新');
        checkTables(initial.nodes[key], field, value, e);
      }
    }
    if (kind === 'LINK') {
      const link = links.get(d.linkId);
      const state = states[d.linkId];
      expect(link && d.epoch === state.epoch + 1 && state.up !== d.up, '链路或代际无效');
      const updates = new Map(patch.map(item => [item.path, item.value]));
      expect(patch.length === 4 && updates.get(`/links/${link.id}/up`) === d.up &&
        updates.get(`/links/${link.id}/epoch`) === d.epoch && ends(link).every(end =>
          updates.get(`/nodes/${end.nodeId}/ports/${end.portId}/up`) === d.up), '链路补丁不完整');
      states[d.linkId] = { epoch: d.epoch, up: d.up };
      starts.set(d.linkId, tMs);
    } else if (['TX', 'RX', 'WIRE_DROP'].includes(kind)) {
      checkFault(e, sends.get(trace), expect);
      const link = links.get(d.linkId);
      const state = states[d.linkId];
      expect(link && !same(d.from, d.to) &&
        [d.from, d.to].every(end => ends(link).some(item => same(item, end)) &&
          initial.nodes[end.nodeId].ports[end.portId].medium === d.medium), '帧端点或介质不符');
      expect(d.epoch <= state.epoch && (kind === 'WIRE_DROP' || (state.up && d.epoch === state.epoch)), '链路断开或帧已过期');
      const actor = { nodeId, portId };
      const tx = frames.get(d.frameId);
      if (kind === 'TX') {
        const key = [link.id, d.epoch, nodeId, portId].join('/');
        const ready = tMs - d.queuedMs, start = starts.get(link.id), prior = busy.get(key);
        expect(ready >= start && (!parentSeq || ready >= events[parentSeq - 1].tMs), '排队早于链路起点或父事件');
        if (prior) {
          expect(ready >= prior.ready && Math.max(ready, prior.free) === tMs, '发送口排队顺序或等待时间不符');
        } else {
          expect(start < 0 || !d.queuedMs, '冷启动或重连后首帧不能继承排队时间');
        }
        expect(d.txMs === Math.ceil(8 * d.frameBytes / link.rateKbps) && d.delayMs === link.delayMs,
          '帧时序与链路参数不符');
        expect(same(actor, d.from) && !frames.has(d.frameId) && d.frameHex.length === 2 * d.frameBytes &&
          d.arrivalMs === tMs + d.txMs + d.delayMs, '发送帧或发送时间无效');
        busy.set(key, { ready, free: tMs + d.txMs });
        frames.set(d.frameId, e);
      } else {
        if (tx) {
          expect(parentSeq === tx.seq && tx.traceId === trace && tx.data.arrivalMs === tMs &&
            same(actor, d.to) && same(tx.data.from, d.from) && same(tx.data.to, d.to) &&
            ['medium', 'linkId', 'epoch', 'frameBytes'].every(k => tx.data[k] === d[k]), '收帧与发送记录不符');
        } else {
          expect(kind === 'WIRE_DROP' && !frames.has(d.frameId) && d.reason !== 'injected' &&
            (same(actor, d.from) || same(actor, d.to)), '帧未发送或已处理');
        }
        frames.set(d.frameId, null);
      }
    } else if (kind === 'BLOCKED') {
      const entry = plan[attempted++];
      expect(entry && entry.flow.id === d.flowId && entry.ordinal === d.ordinal && entry.tMs === tMs &&
        entry.flow.parent === parentSeq && d.reason === 'missing_ipv4' && !patch.length, '阻塞事件与输入计划不符');
      const missing = addressPair(initial, entry.flow).find(p => p.ip == null);
      expect(missing && missing.nodeId === nodeId && missing.portId === portId, '阻塞位置与缺少 IPv4 的端口不符');
    } else if (kind === 'SEND') {
      const entry = plan[attempted++];
      expect(!sends.has(trace) && d.packetId === sends.size + 1 && entry?.flow.id === d.flowId &&
        entry.ordinal === d.ordinal && entry.tMs === tMs && entry.flow.source === nodeId &&
        (!project.lab || entry.flow.parent === parentSeq) &&
        ['ipBytes', 'ttl', 'df'].every(k => d[k] === entry.flow[k]), '原报与实验输入不符');
      expect(equalJSON(d.traffic, entry.flow.traffic), '业务类型或参数与实验输入不符');
      sends.set(trace, { event: e, fragments: 0, target: entry.flow.target });
      const [source, target] = addressPair(initial, entry.flow);
      expect(source.ip != null && target.ip != null && source.ip === d.src && target.ip === d.dst &&
        (entry.flow.sourcePortId == null || source.portId === portId) &&
        (entry.flow.dstMac ?? null) === (d.dstMac ?? null), '原报源地址或目标地址不符');
    } else if (kind === 'DNS') {
      expect(sends.get(trace)?.event.data.traffic?.kind === 'dns', '缺少对应的 DNS 业务');
      if (d.phase === 'reply') dnsReplies.add(trace);
    } else if (kind === 'ECHO') {
      expect(sends.get(trace)?.event.data.traffic?.kind === 'echo', '缺少对应的回显业务');
    } else if (kind === 'PROTOCOL_OFF') {
      const disabled = stop ? stop.seq === d.controlSeq :
        d.controlSeq == null && node?.protocolRoles?.[d.protocol]?.[d.role] === null;
      expect(node && disabled && !d.patch?.length,
        '角色未在本机关闭，或关闭事件修改了协议表');
    } else if (kind === 'PROTOCOL') {
      if (d.protocol === 'dns') expect(sends.get(trace)?.event.data.traffic?.kind === 'dns', 'DNS 调用缺少对应业务');
      expect(!stop && node && validDecision(project, node, d), '协议决策与本轮角色、版本或回调不符');
    } else if (kind === 'SWITCH') {
      expect(node?.type === 'switch' && effectiveId(project, node, 'bridge') === d.programId &&
        [d.ingress, ...d.outputs].every(hasPort), '交换程序或端口不符');
    } else if (kind === 'RIP_RX') {
      expect(node?.type === 'router' && effectiveId(project, node, 'rip') != null && d.entries.every(entry =>
        entry.programId === effectiveId(project, node, 'rip')), 'RIP 程序与绑定不符');
    } else if (kind === 'ROUTE') {
      expect((d.causeSeq === null || d.causeSeq < seq) &&
        [d.before, d.after].every(row => !row || hasPort(row.portId)), '路由原因或端口无效');
      checkRouteUpdate(routeTables.get(nodeId), e);
    } else if (kind === 'SPLIT' || kind === 'FORWARD') {
      expect(hasPort(d.egress) && hasPort(d.ingress), '转发端口不存在');
      if (kind === 'SPLIT') {
        expect(sends.has(trace) && d.headersOut.length > 1, '分片缺少原报或输出');
        splitEvidence(e);
        sends.get(trace).fragments += d.headersOut.length;
        fragments += d.headersOut.length;
      }
    } else if (kind === 'REASSEMBLED') {
      const related = d.relatedSeq ?? [];
      expect(sends.has(trace) && new Set(related).size === related.length &&
        related.every(id => id < seq && (events[id - 1].kind === 'RX' || events[id - 1].kind === 'HANDOFF' && events[id - 1].data.phase === 'receive') &&
          events[id - 1].traceId === trace && events[id - 1].nodeId === nodeId),
      '重组事件归属无效');
    } else if (kind === 'DELIVER' || kind === 'LOST') {
      const sent = sends.get(trace);
      expect(sent && !done.has(trace), '原报不存在或重复终结');
      if (kind === 'DELIVER') {
        expect(sent.target === nodeId && sent.event.data.dst === d.dst && sent.event.data.ipBytes === d.ipBytes, '交付目标或长度不符');
        if (d.ipBytes === null) {
          const prev = events[parentSeq - 1];
          expect(prev?.kind === 'EXTENSION' && prev.traceId === trace && prev.nodeId === nodeId && prev.tMs === tMs &&
            prev.data.protocol === sent.event.data.traffic.protocol && prev.data.action === 'up' && !prev.data.opened,
          '交付缺少接收端的顶层协议输出');
        }
        delivered++;
      }
      done.set(trace, e);
    }
    if (isDecision(e) && e.kind !== 'PROTOCOL_OFF') checkRecord(e, result.sourceDigests);
    if (kind === 'PROTOCOL' || kind === 'PROTOCOL_OFF' || kind === 'DROP') {
      serviceEvidence(e, events, sends.get(trace)?.event, dnsReplies.has(trace), project.lab);
    }
    if (kind === 'TX' || kind === 'RX' || d.protocol === 'line') lineEvidence(e, result, sends.has(trace));
    if (!traces.has(trace)) traces.set(trace, []);
    traces.get(trace).push(e);
  }
  for (const tx of frames.values()) if (tx) requireAt(tx.data.arrivalMs > endMs, '到期帧未处理', tx);
  requireAt(attempted === plan.length && sends.size === done.size && sends.size === metrics.sent &&
    metrics.packets.length === sends.size && metrics.delivered === delivered &&
    metrics.lost === sends.size - delivered && metrics.fragments === fragments, '整轮统计与事件不一致');
  let i = 0;
  for (const [trace, { event, fragments: count, target }] of sends) {
    const p = metrics.packets[i++], terminal = done.get(trace);
    if (event.data.traffic?.kind === 'echo') {
      checkEcho(traces.get(trace), event, target, terminal);
      echoEvidence(traces.get(trace), events, event);
    } else if (event.data.traffic?.kind === 'dns') {
      dnsEvidence(traces.get(trace), result, event, target, terminal);
    }
    requireAt(p.traceId === trace && p.flowId === event.data.flowId && p.ordinal === event.data.ordinal &&
      p.sentMs === event.tMs && p.doneMs === terminal.tMs && p.fragments === count &&
      p.status === (terminal.kind === 'LOST' ? 'lost' : 'delivered') &&
      p.reason === (terminal.data.reason ?? null) && p.path[0] === event.nodeId &&
      p.path.every(id => nodes.has(id)) && (p.status !== 'delivered' || p.path.at(-1) === terminal.nodeId),
    '逐包统计与事件不一致', event);
    checkHops(p, traces.get(trace), event, terminal, control, i - 1);
    checkLossEndpoint(p, terminal, events, control, i - 1);
  }
  checkInjection(project, result, traces);
  captureEvidence(project, result);
  return traces;
}

// Offline, the v1 MAC allocator is deterministic even when an Ethernet port
// omits its address. Leave automatic IP plans to the local planning service.
function offlinePorts(project) {
  const reserved = new Set(project.nodes.flatMap(n => n.ports.map(p => p.mac?.toLowerCase())));
  const ordered = rows => [...rows].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const nodes = Object.create(null);
  let serial = 0, complete = true;
  const hasRouter = project.nodes.some(n => n.type === 'router');
  for (const n of ordered(project.nodes)) {
    const ports = Object.create(null);
    nodes[n.id] = { ports };
    for (const port of ordered(n.ports)) {
      const p = ports[port.id] = { ...port };
      if (n.type === 'switch') continue;
      if (p.medium === 'ethernet' && p.mac == null) {
        do {
          p.mac = '02:' + (++serial).toString(16).padStart(10, '0').match(/../g).join(':');
        } while (reserved.has(p.mac));
      }
      if (['link', 'physical'].includes(project.lab?.layer)) p.ip = p.bits = p.gateway = null;
      else if (p.ip == null || p.bits == null || (hasRouter && n.type === 'host' && p.gateway == null)) complete = false;
    }
  }
  return complete ? nodes : null;
}

export function verifyAssembly(replay, plan = null) {
  const { initial } = replay.result;
  const nodes = plan ? plan.nodes : offlinePorts(replay.project);
  if (!nodes && !plan) return false;
  const fields = ['medium', 'ip', 'bits', 'mac', 'gateway', 'mtu'];
  if (plan) fields.push('up');
  for (const node of replay.project.nodes) {
    for (const port of node.ports) {
      const expected = nodes?.[node.id]?.ports?.[port.id];
      const actual = initial.nodes[node.id].ports[port.id];
      for (const key of fields) {
        const normalize = value => key === 'mac' && value ? value.toLowerCase() : value;
        if (!expected || normalize(expected[key]) !== normalize(actual[key])) {
          throw new Issue(`${node.id} · ${port.id} 的 ${key} 与工程装配不符`,
            `/payload/initial/nodes/${node.id}/ports/${port.id}/${key}`);
        }
      }
    }
  }
  if (plan) for (const { id } of replay.project.links) {
    const expected = plan.links?.[id]?.initial, actual = initial.links[id];
    if (!expected || expected.up !== actual.up || expected.epoch !== actual.epoch) {
      throw new Issue(`${id} 链路初态与工程装配不符`, '/payload/initial/links/' + id);
    }
  }
  return true;
}

function start(initial) {
  return { ...structuredClone(initial), seq: 0, tMs: 0, controls: new Map(), blocked: [], flights: new Map(), packets: new Map(),
    frames: { TX: 0, RX: 0, WIRE_DROP: 0 }, advertisements: { RIP_TX: 0, RIP_RX: 0 },
    counts: { sent: 0, delivered: 0, lost: 0, pending: 0, fragments: 0 } };
}

// Tables and event objects are immutable. Copy the mutable containers only.
function copy(s) {
  return {
    ...s, controls: new Map(s.controls), blocked: s.blocked.slice(), counts: { ...s.counts }, frames: { ...s.frames }, advertisements: { ...s.advertisements },
    flights: new Map(s.flights), packets: new Map(s.packets),
    nodes: { ...s.nodes }, links: { ...s.links },
  };
}

function apply(s, e) {
  const { data: d, kind, traceId, tMs, seq } = e;
  s.seq = seq;
  s.tMs = tMs;
  if (kind === 'CONTROL') trackControl(s.controls, e);
  if (kind === 'BLOCKED') s.blocked.push(e);
  if (Object.hasOwn(s.frames, kind)) s.frames[kind]++;
  if (Object.hasOwn(s.advertisements, kind)) s.advertisements[kind]++;
  for (const { path, value } of d.patch ?? []) {
    const [, group, id, key, portId] = path.split('/');
    const prev = s[group][id];
    if (key === 'ports') {
      const ports = { ...prev.ports, [portId]: { ...prev.ports[portId], up: value } };
      s.nodes[id] = { ...prev, ports };
    } else {
      s[group][id] = { ...prev, [key]: value };
    }
  }
  if (kind === 'TX') s.flights.set(d.frameId, e);
  if (kind === 'RX' || kind === 'WIRE_DROP') s.flights.delete(d.frameId);
  if (kind === 'LINK') {
    for (const [id, tx] of s.flights) {
      if (tx.data.linkId === d.linkId && tx.data.epoch < d.epoch) s.flights.delete(id);
    }
  }
  const packet = s.packets.get(traceId);
  if (kind === 'SEND') {
    s.counts.sent++;
    s.counts.pending++;
    s.packets.set(traceId, { traceId, flowId: d.flowId, ordinal: d.ordinal, sentMs: tMs, seq,
      doneMs: null, status: 'pending', reason: null, fragments: 0 });
  } else if (kind === 'SPLIT') {
    s.counts.fragments += d.headersOut.length;
    s.packets.set(traceId, { ...packet, fragments: packet.fragments + d.headersOut.length });
  } else if (kind === 'DELIVER' || kind === 'LOST') {
    const status = kind === 'DELIVER' ? 'delivered' : 'lost';
    s.counts.pending--;
    s.counts[status]++;
    s.packets.set(traceId, { ...packet, doneMs: tMs, status, reason: d.reason ?? null });
  }
}

export const isDecision = e => ['PROTOCOL', 'PROTOCOL_OFF', 'SWITCH', 'RIP_RX'].includes(e.kind);

export class Replay {
  constructor(project, message) {
    checkDraft(project);
    const [issue] = problems(project);
    if (issue) throw issue;
    checkMessage(message);
    requireAt(message.type === 'run.completed', '需要已完成的 v1 回放');
    this.project = structuredClone(project);
    this.key = keyOf(project);
    this.message = message;
    this.runId = message.runId;
    this.result = message.payload;
    this.events = this.result.events;
    this.traces = verify(this.project, this.result);
    this.decisions = this.events.filter(isDecision);
    this.snapshots = new Map([[0, start(this.result.initial)]]);
    this.state = copy(this.snapshots.get(0));
  }

  get current() { return this.events[this.state.seq - 1] ?? null; }
  get decision() {
    if (!this.current) return null;
    if (isDecision(this.current)) return this.current;
    return this.history(this.current.traceId).findLast(isDecision) ?? null;
  }

  stepDecision(direction) {
    const index = this.state.seq;
    return direction > 0 ? this.decisions.find(e => e.seq > index) : this.decisions.findLast(e => e.seq < index);
  }

  get atEnd() { return this.state.seq === this.events.length && this.state.tMs === this.result.endMs; }

  seek(seq, time = null) {
    const index = Math.max(0, Math.min(this.events.length, Math.floor(seq)));
    let base = this.state;
    if (base.seq > index || index - base.seq > 256) {
      let point = index - index % 256;
      while (!this.snapshots.has(point)) point -= 256;
      if (base.seq > index || base.seq < point) base = this.snapshots.get(point);
    }
    const state = copy(base);
    for (let i = state.seq; i < index; i++) {
      apply(state, this.events[i]);
      if (state.seq % 256 === 0 && state.flights.size < 512 && !this.snapshots.has(state.seq)) {
        this.snapshots.set(state.seq, copy(state));
      }
    }
    state.tMs = time ?? this.events[index - 1]?.tMs ?? 0;
    this.state = state;
    return state;
  }

  seekTime(time) {
    const ms = Math.min(this.result.endMs, Math.max(0, Math.round(time)));
    return this.seek(upperBound(this.events, ms), ms);
  }

  history(traceId) {
    const list = this.traces.get(traceId) || [];
    const visible = [];
    for (const event of list) {
      if (event.seq > this.state.seq) break;
      visible.push(event);
    }
    return visible;
  }

  causes(event) {
    const chain = [];
    while (event?.parentSeq && event.seq <= this.state.seq) {
      event = this.events[event.parentSeq - 1];
      chain.push(event);
    }
    return chain;
  }
}
