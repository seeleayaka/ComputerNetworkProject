import { Draft, byId, problems } from './project.js';
import { Issue, checkDraft } from './contract.js';
import { recall, snapshot } from './lab-model.js';
import { equalJSON } from './report.js';

// Both kinds remain v1 projects. A wiring export is built from an allow-list:
// new fields introduced by future protocol releases are private by default.
export function wiring(project) {
  const out = new Draft().data;
  out.nodes = project.nodes.map(({ id, type, x, y, ports }) => ({
    id, type, x, y, bindings: {},
    ports: ports.map(({ id, medium, mtu }) => ({ id, medium, mtu, mac: null, ip: null, bits: null, gateway: null })),
  }));
  out.links = structuredClone(project.links);
  return checkDraft(out);
}

export function frozenRecord(run, draft) {
  if (run.unverified) throw new Issue('请先核验记录中的自动地址');
  const project = { ...run.project };
  if (draft) {
    if (draft.objective) project.objective = draft.objective;
    else delete project.objective;
  }
  return { format: 'python-lab-replay', version: 1, project, message: run.message };
}

const versionIds = groups => Object.values(groups ?? {}).flatMap(roles => Object.values(roles)).filter(Boolean);

function requireVersions(from, to, ids, type) {
  for (const id of new Set(ids)) {
    const previous = byId(from, id), next = byId(to, id);
    if (!previous || !next) throw new Issue(type + '缺少版本 ' + id);
    if (!equalJSON(previous, next)) throw new Issue(type + '版本 ' + id + ' 同名但内容不同');
  }
}

// An imported plan is staged in isolation. No hidden rewiring, source import,
// changes to active roles or deployment until the user loads the chosen plan.
export function extractPlan(target, source, index, name) {
  checkDraft(source);
  const original = index < 0 ? snapshot(source, '当前编排') : source.scenes?.[index];
  if (!original) throw new Issue('请选择要导入的编排');
  const label = name?.trim();
  if (!label || label.length > 64) throw new Issue('编排名称需为 1 至 64 个字');
  if (target.scenes?.some(s => s.name === label)) throw new Issue('编排重名，请更换名称');
  if ((target.scenes?.length ?? 0) >= 24) throw new Issue('最多保留 24 套编排');
  const plan = structuredClone(original);
  plan.name = label;
  const local = [], shared = versionIds(plan.roles);
  for (const [id, device] of Object.entries(plan.devices)) {
    const src = byId(source.nodes, id), dst = byId(target.nodes, id);
    if (!src || !dst || src.type !== dst.type) throw new Issue('设备不匹配 · ' + id);
    for (const port of src.ports) {
      const peer = byId(dst.ports, port.id);
      if (!peer || peer.medium !== port.medium) throw new Issue('端口不匹配 · ' + id + ' / ' + port.id);
    }
    local.push(...Object.values(device.bindings || {}).filter(Boolean));
    shared.push(...versionIds(device.protocolRoles));
  }
  for (const link of source.links) {
    const other = byId(target.links, link.id);
    if (!other || !equalJSON([link.a, link.b], [other.a, other.b]) && !equalJSON([link.a, link.b], [other.b, other.a])) {
      throw new Issue('链路或接线不匹配 · ' + link.id);
    }
  }
  requireVersions(source.programs, target.programs, local, '设备程序');
  requireVersions(source.protocols?.programs, target.protocols?.programs, shared, '协议库');
  for (const key of Object.keys(plan.versions || {})) {
    const from = byId(source.extensions, key), to = byId(target.extensions, key);
    if (!from || !to || !equalJSON({ ...from, send: undefined, receive: undefined },
      { ...to, send: undefined, receive: undefined })) throw new Issue('协议定义或版本不匹配 · ' + key);
  }
  const candidate = structuredClone(target);
  (candidate.scenes ??= []).push(plan);
  recall(candidate, candidate.scenes.length - 1);
  checkDraft(candidate);
  const [error] = problems(candidate);
  if (error) throw error;
  return plan;
}
