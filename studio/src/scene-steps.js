import { html, svg, nothing, table } from './ui.js';
import { labels, summary } from './report.js';

const preferences = new WeakMap();
const icons = { host: '#pcIcon', switch: '#swIcon', router: '#rtIcon' };
const fault = e => ['DROP','LOST','WIRE_DROP','BLOCKED','PROTOCOL_OFF'].includes(e.kind) || (e.kind === 'LINK' && !e.data.up);

function title(e) {
  const d = e.data;
  if (e.kind === 'CONTROL' || e.kind === 'BLOCKED') return summary(e);
  if (e.kind === 'LINK') return d.linkId + (d.up ? ' 接通' : ' 断开');
  if (e.kind === 'TX') return d.from.nodeId + ' → ' + d.to.nodeId + ' · ' + d.frameBytes + ' B';
  if (e.kind === 'PROTOCOL') return e.nodeId + ' · ' + d.protocol + ' ' + d.role;
  return [e.nodeId, labels[e.kind] || e.kind].filter(Boolean).join(' · ');
}

// Read the recorded run without changing its cursor, snapshots or selection.
export function sceneFor(ui) {
  const run = ui.live;
  // The visible draft may have newer node positions without invalidating the run.
  const project = run ? { ...run.project, nodes: ui.data.nodes } : ui.data;
  const events = run?.events ?? [];
  const packets = events.filter(e => e.kind === 'SEND');
  const packetIds = new Set(packets.map(e => e.traceId));
  const changes = new Map(), drops = new Map();
  for (const e of events) {
    if (e.kind === 'LINK') {
      if (!changes.has(e.data.linkId)) changes.set(e.data.linkId, []);
      changes.get(e.data.linkId).push(e);
    }
    if (e.kind === 'WIRE_DROP') drops.set(e.parentSeq, e);
  }
  const nodes = new Map(project.nodes.map(n => [n.id, n]));
  const xs = project.nodes.map(n => n.x), ys = project.nodes.map(n => n.y);
  const bounds = [Math.min(...xs)-82, Math.min(...ys)-72,
    Math.max(...xs)-Math.min(...xs)+164, Math.max(...ys)-Math.min(...ys)+156].join(' ');
  const choices = [];
  const add = (id, label, list) => { if (list.length) choices.push({id, label, list}); };
  const current = run?.current;
  if (current && !packetIds.has(current.traceId)) {
    add('control', '当前事件链 · ' + current.traceId, run.traces.get(current.traceId) || [current]);
  }
  for (const e of packets) {
    const flow = project.flows.find(f => f.id === e.data.flowId);
    add('packet:' + e.traceId, e.data.flowId + ' · 原报 #' + e.data.ordinal +
      (flow ? '   ' + flow.source + ' → ' + flow.target : ''), run.traces.get(e.traceId));
  }
  add('links', '链路通断与异常', events.filter(e => fault(e) || e.kind === 'LINK' || e.kind === 'CONTROL'));
  add('routes', 'RIP 与路由更新', events.filter(e => ['ROUTE','RIP_RX','RIP_TX','LINK'].includes(e.kind)));
  add('all', '整网事件', events);
  if (run && !preferences.has(run)) preferences.set(run, new Map());
  const flags = run ? preferences.get(run) : new Map();
  const selected = current ? (packetIds.has(current.traceId) ? 'packet:' + current.traceId :
    current.kind === 'LINK' ? 'links' : 'control') : choices[0]?.id;
  function lesson(id = selected, anchor = run?.state.seq ?? 0, expanded) {
    const raw = choices.find(c => c.id === id)?.list || [];
    const basic = raw.filter(e => e.kind !== 'PROTOCOL');
    const optional = id !== 'all' && basic.length > 0 && basic.length < raw.length;
    const full = expanded ?? (raw.find(e => e.seq === anchor)?.kind === 'PROTOCOL');
    const list = optional && !full ? basic : raw;
    const start = Math.max(0, list.findLastIndex(e => e.seq <= anchor));
    const stages = list.map(e => ({
      event:e, name:title(e), a:e.tMs, b:e.tMs, ms:e.kind === 'TX' ? 1550 : e.kind === 'PROTOCOL' ? 600 : 1150,
      desc:summary(e)
    }));
    if (!list.length) stages.push({name:'当前拓扑', a:0, b:0, ms:0, desc:run ? '本轮没有事件。' :
      ui.stale ? '配置已修改，重新运行后可查看新步骤。' : '运行实验后可逐步查看实际报文。'});
    const focus = list[start];
    const progress = focus?.kind === 'TX' && focus.seq === run?.state.seq && focus.data.arrivalMs > focus.tMs
      ? Math.max(0, Math.min(1, (run.state.tMs - focus.tMs) / (focus.data.arrivalMs - focus.tMs))) : 0;
    return { stages, start, id, optional, full, progress, empty:!list.length, picture(i,q,full) {
      const e = list[i];
      return html`${graph(e,q)}
        ${e ? html`<div class="scene-meta"><strong>#${e.seq}　${labels[e.kind] || e.kind}</strong>
          <span>${e.traceId}</span><span>${[e.nodeId,e.portId].filter(Boolean).join(' / ')}</span></div>
          ${full ? details(e,q) : nothing}` :
          html`<div class="scene-meta">${nodes.size} 台设备　${project.links.length} 条链路　${project.flows.length} 条业务流</div>
          ${project.flows.length ? table(['业务流','源主机','目标主机','原报数'],project.flows.map(f=>[f.id,f.source,f.target,f.count])) : nothing}`}
      `;
    }};
  }
  function graph(e,q) {
    if (!nodes.size) return html`<p>当前工程还没有设备。</p>`;
    const d = e?.data, tx = e?.kind === 'TX';
    const from = nodes.get(d?.from?.nodeId), to = nodes.get(d?.to?.nodeId);
    const drop = tx && drops.get(e.seq);
    const stopAt = drop ? Math.max(0, Math.min(1, (drop.tMs - e.tMs) / Math.max(1, d.arrivalMs - e.tMs))) : 1;
    const progress = Math.min(q, stopAt);
    return html`<svg class=${e?.kind==='SPLIT'?'scene-map compact':'scene-map'} viewBox=${bounds} aria-label="当前实验拓扑">
      ${project.links.map(l => {
        const a = nodes.get(l.a.nodeId), b = nodes.get(l.b.nodeId);
        if (!a || !b) return nothing;
        const up = changes.get(l.id)?.findLast(x=>x.seq<=e?.seq)?.data.up ?? run?.result.initial.links[l.id]?.up ?? l.up;
        const active = l.id === d?.linkId || (d?.egress && [l.a,l.b].some(end =>
          end.nodeId === e.nodeId && end.portId === d.egress));
        return svg`<line x1=${a.x} y1=${a.y} x2=${b.x} y2=${b.y} data-wire=${l.id}
          stroke=${!up?'#ba3021':active?'#272727':'#cacaca'} stroke-width=${active?3:1.7}
          stroke-dasharray=${up?'none':'8 6'} vector-effect="non-scaling-stroke"/>`;
      })}
      ${project.nodes.map(n => {
        const active = e?.nodeId === n.id || from === n || to === n ||
          (e?.kind === 'LINK' && project.links.some(l=>l.id===d.linkId && [l.a.nodeId,l.b.nodeId].includes(n.id)));
        return svg`<g transform="translate(${n.x} ${n.y})"><title>${n.id}</title>
          ${active ? svg`<rect x="-40" y="-31" width="80" height="62" rx="9" fill="#f3f3f3" stroke=${fault(e)?'#ba3021':'#343434'} stroke-width="2"/>` : nothing}
          <use href=${icons[n.type]}/><text y="50" text-anchor="middle">${n.id}</text></g>`;
      })}
      ${tx && from && to ? svg`<g class="scene-frame" transform="translate(${from.x+(to.x-from.x)*progress} ${from.y+(to.y-from.y)*progress})">
        <rect x="-12" y="-8" width="24" height="16" rx="3" fill=${drop && q>=stopAt?'#ba3021':'#202020'} stroke="white" stroke-width="1.6"/>
        <path d="M-10 -6 L0 1 L10 -6" fill="none" stroke="white" stroke-width="1.5"/></g>` : nothing}
    </svg>`;
  }
  return { lesson, choices, flags, name:ui.old ? (ui.runName || ui.name) + ' · 上一轮' : ui.name,
    locate(seq) { if (run && ui.live === run) ui.seek(seq); } };
}

function details(e,q) {
  const d = e.data;
  if (e.kind === 'SPLIT' || e.kind === 'FORWARD') {
    return html`<div class="scene-meta">MTU ${d.mtu} B　TTL ${d.headerIn.ttl} → ${d.headersOut[0]?.ttl ?? '—'}　下一跳 ${d.route?.via || '直连'}</div>
      <div class="scene-parts">${d.headersOut.map((h,i)=>html`<span style="flex:${h.len}" class=${i<=q*d.headersOut.length?'shown':''}>${h.len} B</span>`)}</div>
      ${table(['输出','总长 (B)','偏移 (×8 B)','MF'],d.headersOut.map((h,i)=>[i+1,h.len,h.offset,+h.mf]))}`;
  }
  if (e.kind === 'TX') return table(['帧长','排队','发送','传播'],[[d.frameBytes+' B',d.queuedMs+' ms',d.txMs+' ms',d.delayMs+' ms']]);
  if (e.kind === 'RIP_RX' || e.kind === 'RIP_TX') return table(['通告网段','度量'],d.entries.map(r=>[r.prefix,r.metric]));
  if (e.kind === 'ROUTE') return table(['路由','下一跳','度量'],[['更新前',d.before],['更新后',d.after]].map(([name,r])=>[name,r ? r.via || '直连':'—',r?.metric ?? '—']));
  if (e.kind === 'SEND') return table(['源 IP','目的 IP','TTL','DF'],[[d.src,d.dst,d.ttl,Number(d.df)]]);
  return nothing;
}
