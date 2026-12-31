import { checkDraft, Issue } from './contract.js';
import { equalJSON } from './report.js';

export const hasPlan = p => !!(p.lab?.goal || (p.runtime && p.lab?.layer));
export const isWorkspaceFile = file => ['netlab-topology', 'netlab-snapshot', 'netlab-record'].includes(file?.format)
  || (!file?.format && file?.snapshot?.format === 'netlab-snapshot');

// A workspace contains one wiring diagram and references shared program
// versions. Command overlays must never leak into another plan.
function detach(plan) {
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
  if (before && others.length > 1) {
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
    if (base.protocols && before.protocols) {
      plan.roles = base.protocols.roles;
      base.protocols.roles = structuredClone(before.protocols.roles);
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
  if (pos >= 0) others.splice(pos, 1, plan);
  else if (active) others.unshift(plan);
  for (const [index, scene] of (base.scenes || []).entries())
    others.push(detach({ ...scene, id: unique('scene' + (index + 1)) }));
  delete base.scenes;
  return { snapshot: { format: 'netlab-snapshot', version: 2, project: base, plans: others },
    ...(active ? { planId: chosen } : {}) };
}

export function verifyPrepared(p, ready) {
  const source = structuredClone(p);
  delete source.scenes;
  const actual = checkDraft(ready.project);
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
