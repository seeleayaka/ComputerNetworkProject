import { Issue, checkLibrary } from './contract.js';
import { isResult, specFor } from './library.js';
import { equalJSON } from './report.js';

function versions(p) {
  return [...(p.protocols?.programs ?? []), ...(p.programs ?? []), ...(p.extensions || []).flatMap(x => x.programs)];
}

// File import and live messages share the browser's UTF-8 / SHA-256 implementation.
// This detects mismatched source text. It never grants execution permission.
export async function verifySources(project, result) {
  const digests = result.sourceDigests;
  if (!digests) return;
  await Promise.all(versions(project).map(async v => {
    const bytes = new TextEncoder().encode(v.source);
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    const hex = Array.from(hash, b => b.toString(16).padStart(2, '0')).join('');
    if (hex !== digests[v.id]) throw new Issue('采集源码与实际版本不符 · ' + v.id, '/payload/sourceDigests/' + v.id);
  }));
}

export function checkCapture(project, result) {
  const digests = result.sourceDigests, list = versions(project);
  if (!!project.settings.captureInputs !== !!digests ||
      (digests && (Object.keys(digests).length !== list.length || list.some(v => !Object.hasOwn(digests, v.id))))) {
    throw new Issue('采集设置或程序清单与回放不符', '/payload/sourceDigests');
  }
}

export function parts(e, row) {
  const { programId, inputs, reason, action } = row;
  let { protocol, role, callback } = row;
  let result;
  if (e.kind === 'RIP_RX') {
    protocol = 'rip'; role = 'receive'; callback = 'on_entry';
    result = { action, metric: row.decisionMetric, reason };
  } else if (e.kind === 'SWITCH') {
    protocol = 'bridge'; role = 'forward'; callback = 'on_frame';
    result = { learn: row.learn, outputs: row.outputs, reason };
  } else {
    result = { action, reason, ...row.outputs };
  }
  return { protocol, role, callback, programId, inputs, result };
}

export function checkRecord(e, digests) {
  const d = e.data, rip = e.kind === 'RIP_RX';
  for (const [index, row] of (rip ? d.entries : [d]).entries()) {
    const path = `/payload/events/${e.seq - 1}/data` + (rip ? '/entries/' + index : '');
    const expect = (ok, message) => {
      if (!ok) throw new Issue('事件 #' + e.seq + ' · ' + message, path + '/inputs');
    };
    const i = row.inputs;
    if (!digests || (row.programId === null && !row.builtin)) {
      expect(i == null && row.decisionMetric == null, '未采集或停用的程序不能附加输入');
      continue;
    }
    const data = parts(e, row);
    const spec = specFor(data);
    expect(e.nodeId && i && i.now_ms === e.tMs && (row.builtin || Object.hasOwn(digests, data.programId)) &&
      spec && spec.inputs.length === Object.keys(i).length && spec.inputs.every(k => Object.hasOwn(i, k)) &&
      isResult(data, data, data.programId, row.builtin), '采集输入、时刻、程序或返回值不符');
    if (rip) {
      expect(Object.hasOwn(row, 'decisionMetric') && e.portId === i.ingress && d.neighborIp === i.neighbor_ip &&
        equalJSON(i.entry, { prefix: row.prefix, metric: row.advertised }) && row.candidate === Math.min(16, row.advertised + 1),
      '采集输入与 RIP 条目不符');
    } else if (e.kind === 'SWITCH') {
      expect(e.portId === i.ingress && d.ingress === i.ingress && d.srcMac === i.frame?.src &&
        d.dstMac === i.frame?.dst && Array.isArray(i.ports) && equalJSON(i.ports, [...i.ports].sort()),
      '采集输入与交换决策不符');
    }
  }
}

export function captureAt(run, event, entry) {
  if (!event || run.unverified || event.seq > run.state.seq || run.events[event.seq - 1] !== event ||
      !run.result.sourceDigests || !['PROTOCOL', 'SWITCH', 'RIP_RX'].includes(event.kind)) {
    throw new Issue('请选择已核验回放中游标可见的真实调用');
  }
  const rip = event.kind === 'RIP_RX';
  if (rip ? !Number.isInteger(entry) : entry !== undefined) throw new Issue('请明确选择 RIP 条目');
  const row = rip ? event.data.entries[entry] : event.data;
  if (!row?.inputs || !row.programId || row.builtin) throw new Issue('这条记录没有可复测的程序');
  const { protocol, role, callback, inputs, result, programId } = parts(event, row);
  const protocols = singleRole(protocol, role, versions(run.project).find(v => v.id === programId));
  const { seq, tMs, nodeId, traceId, portId } = event;
  return structuredClone({ seq, tMs, nodeId, portId, traceId, entry, runId: run.runId, programId, protocols,
    case: { protocol, role, callback, inputs }, result });
}

export function singleRole(protocol, role, { id, name, source, revision }) {
  const programs = [{ id, name, source, revision, protocol }];
  return checkLibrary({ format: 'python-lab-protocols', version: 1, programs, roles: { [protocol]: { [role]: id } } });
}

export const trialLibrary = ui => ui.lab.preview?.protocols ??
  (ui.lab.original ? (ui.lab.device || ui.lab.record).protocols : ui.draft.data.protocols);
