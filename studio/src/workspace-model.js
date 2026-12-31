import { checkDraft, Issue } from './contract.js';
import { equalJSON } from './report.js';

export const isWorkspaceFile = file => ['netlab-topology', 'netlab-snapshot', 'netlab-record'].includes(file?.format)
  || (!file?.format && file?.snapshot?.format === 'netlab-snapshot');

// A workspace contains one wiring diagram and references shared program
// versions. Command overlays must never leak into another plan.
function detach(plan) {
  plan.lab ??= null;
  plan.objective ??= null;
  plan.roles ??= {};
  if (plan.lab) {
    plan.inputs = plan.lab.inputs;
    plan.lab.inputs = [];
  }
  if (plan.settings?.dropOnce) {
    (plan.controls ??= []).push({ kind: 'fragment', ...plan.settings.dropOnce });
    delete plan.settings.dropOnce;
  }
  return plan;
}

export function splitWorkspace(p, original = null) {
  checkDraft(p);
  if (original && equalJSON(p, original.project) && !original.request.temporary && !original.request.variation)
    return structuredClone(original.request);
  const base = structuredClone(p);
  const others = structuredClone(original?.request.snapshot.plans || []);
  const id = original?.request.planId;
  const pos = others.findIndex(v => v.id === id);
  const used = new Set(others.map(v => v.id));
  const unique = prefix => {
    let n = 1, value = prefix;
    while (used.has(value)) value = prefix + (++n);
    used.add(value);
    return value;
  };
  const chosen = pos < 0 ? unique('current') : id;
  const plan = { id: chosen, name: others[pos]?.name || '当前编排', inputs: base.lab?.inputs ?? [],
    flows: base.flows, actions: base.actions, controls: base.runtime?.controls || [] };
  if (base.lab) base.lab.inputs = [];
  base.runtime ??= { addressing: 'explicit' };
  delete base.runtime.controls;
  if (base.settings.dropOnce) {
    plan.controls.push({ kind: 'fragment', ...base.settings.dropOnce });
    delete base.settings.dropOnce;
  }
  base.flows = [];
  base.actions = [];
  // Preserve inherited settings and bindings of inactive plans when editing
  // the active plan. Project-wide topology and installed sources remain shared.
  const before = original?.request.snapshot.project;
  if (before && (others.length > 1 || (pos < 0 && others.length))) {
    for (const key of ['settings', 'lab', 'objective']) {
      plan[key] = base[key] ?? null;
      if (before[key] === undefined) delete base[key];
      else base[key] = structuredClone(before[key]);
    }
    plan.devices = {};
    for (const node of base.nodes) {
      const prior = before.nodes.find(v => v.id === node.id && v.type === node.type);
      if (!prior) continue;
      const overrides = {};
      for (const key of ['bindings', 'protocolRoles', 'extensionRoles', 'vlan']) {
        if (node[key] !== undefined) overrides[key] = node[key];
        if (prior[key] !== undefined) node[key] = structuredClone(prior[key]);
        else delete node[key];
      }
      plan.devices[node.id] = overrides;
    }
    if (base.protocols && before.protocols && !equalJSON(base.protocols.roles, before.protocols.roles)) {
      plan.roles = base.protocols.roles || {};
      if (before.protocols.roles) base.protocols.roles = structuredClone(before.protocols.roles);
      else delete base.protocols.roles;
    }
    plan.versions = {};
    for (const x of base.extensions || []) {
      const old = before.extensions?.find(v => v.id === x.id);
      if (!old) continue;
      plan.versions[x.id] = { send: x.send, receive: x.receive };
      x.send = old.send; x.receive = old.receive;
    }
  }
  const active = pos >= 0 || plan.actions.length || plan.controls.length || plan.flows.length ||
    plan.inputs.length || base.lab || p.lab;
  // Preserve absent optional lists when only a note or a layout changed.
  if (pos >= 0) {
    for (const key of ['inputs', 'controls']) {
      if (!plan[key].length && others[pos][key] === undefined) delete plan[key];
    }
  }
  if (pos >= 0) others.splice(pos, 1, plan);
  else if (active) others.unshift(plan);
  for (const [index, scene] of (original?.project?.scenes ? [] : base.scenes || []).entries())
    others.push(detach({ ...scene, id: unique('scene' + (index + 1)) }));
  delete base.scenes;
  return { snapshot: { format: 'netlab-snapshot', version: 2, project: base, plans: others },
    ...(active ? { planId: chosen } : {}) };
}

// A broken cable reference must remain visible for repair. Only restore
// ordinary input lists here. Complex overrides still require service preflight.
export function editableSchedule(snapshot, id) {
  const plan = snapshot.plans?.find(p => p.id === id);
  const fields = ['id', 'name', 'inputs', 'actions', 'flows', 'controls'];
  if (!plan || Object.keys(plan).some(key => !fields.includes(key)) ||
      plan.inputs?.length && !snapshot.project.lab ||
      plan.controls?.some(c => ['link', 'fragment', 'tcp'].includes(c.kind))) return null;
  const data = structuredClone(snapshot.project);
  data.flows = structuredClone(plan.flows || []);
  data.actions = structuredClone(plan.actions || []);
  if (data.lab) data.lab.inputs = structuredClone(plan.inputs || []);
  data.runtime ??= { addressing: 'explicit' };
  if (plan.controls?.length) data.runtime.controls = structuredClone(plan.controls);
  return checkDraft(data);
}

export function verifyPrepared(p, ready) {
  const source = structuredClone(p);
  delete source.scenes;
  const actual = checkDraft(ready.project);
  if (source.runtime?.controls?.length === 0 && !actual.runtime?.controls) delete source.runtime.controls;
  // The service may infer a task for a wiring-only snapshot. Never accept
  // different code, controls or addresses after the user has reviewed them.
  if (!source.lab && actual.lab) source.lab = actual.lab;
  if (source.runtime?.addressing === 'explicit') {
    source.settings.captureInputs ??= true;
    source.settings.captureBuiltins ??= source.settings.captureInputs;
  }
  if (!equalJSON(source, actual)) throw new Issue('预检结果改变了本轮配置，请重新核对编排和协议版本');
  return actual;
}

// Duplicate only the active overlay. Inherited values are frozen in the
// shared base the next time splitWorkspace writes a different active plan.
export function uniquePlan(plans, item, name) {
  name = name.trim();
  if (!name || name.length > 80 || /[\x00-\x1f\x7f]/.test(name)) throw new Issue('编排名称需要 1 至 80 个可见字符');
  if (plans.some(p => p.name === name)) throw new Issue('编排名称已使用，请换一个名称');
  let n = 1;
  while (plans.some(p => p.id === 'plan' + n)) n++;
  return { ...structuredClone(item), name, id: 'plan' + n };
}

export function keepWorkspacePlan(project, original, label) {
  const request = splitWorkspace(project, original);
  const plans = request.snapshot.plans ??= [];
  const active = plans.find(p => p.id === request.planId);
  if (!active) return original;
  let name = label || '原编排', n = 1;
  while (plans.some(p => p.name === name)) name = (label || '原编排') + ' ' + ++n;
  plans.push(uniquePlan(plans, active, name));
  return { request, project };
}

export function renameWorkspace(workspace, id, next, rename) {
  if (!workspace || id === next) return workspace;
  const copy = structuredClone(workspace);
  const { project, plans = [] } = copy.request.snapshot;
  if (project.nodes.some(n => n.id === id)) rename(project, id, next);
  if (copy.project.nodes.some(n => n.id === id)) rename(copy.project, id, next);
  for (const plan of plans) {
    if (plan.devices?.[id]) {
      plan.devices[next] = plan.devices[id];
      delete plan.devices[id];
    }
    for (const item of [...(plan.inputs || []), ...(plan.flows || []), ...(plan.controls || []), ...(plan.actions || [])]) {
      for (const field of ['source','target','nodeId']) if (item[field] === id) item[field] = next;
      if (item.when?.nodeId === id) item.when.nodeId = next;
    }
  }
  return copy;
}
