import { Issue, parseJSON } from './contract.js';
import { checkExperiment, references } from './experiment.js';
import { exampleFor } from './library.js';

export function inputDraft(value) {
  const json = typeof value !== 'string';
  const text = json ? JSON.stringify(value, null, 2) : value;
  return { json, text, multi: (value !== null && typeof value === 'object') || text.length > 55 };
}

export function stepDraft(step) {
  return { id: step.id, instance: step.instance, protocol: step.case.protocol, role: step.case.role,
    callback: step.case.callback, fields: Object.fromEntries(Object.entries(step.case.inputs)
      .map(([key, value]) => [key, inputDraft(value)])),
    expect: step.expect === undefined ? '' : JSON.stringify(step.expect, null, 2) };
}

function read(text, path) {
  try { return parseJSON(text); }
  catch (e) { throw new Issue(e.message, path); }
}

export function freezeChain(draft) {
  const steps = draft.steps.map(({ id, instance, protocol, role, callback, fields, expect }, i) => {
    const base = '/steps/' + i;
    const inputs = Object.fromEntries(Object.entries(fields).map(([name, f]) =>
      [name, name === 'answer_ip' && (!f.text.trim() || f.text.trim() === 'null') ? null :
        f.json ? read(f.text, base + '/case/inputs/' + name) : f.text]));
    const step = { id, case: { protocol, role, callback, inputs } };
    if (instance !== undefined) step.instance = instance;
    if (expect.trim()) step.expect = read(expect, base + '/expect');
    return step;
  });
  return checkExperiment({ format: 'python-lab-experiment', version: 1, protocols: draft.protocols, steps });
}

export function chainDraft(experiment, name) {
  return { name, protocols: structuredClone(experiment.protocols), steps: experiment.steps.map(stepDraft),
    selected: 0, dirty: false, reviewed: false, revision: 0, result: null };
}

export function newStep(draft, { protocol, role, callback }) {
  let index = draft.steps.length + 1;
  while (draft.steps.some(s => s.id === 'step' + index)) index++;
  return stepDraft({ id: 'step' + index, case: exampleFor(protocol, role, callback) });
}

// Rename references only when the old and new IDs are unambiguous. Leave any
// unfinished JSON untouched so validation can point at it without losing text.
export function renameStep(draft, step, id) {
  if (!/^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(id) || draft.steps.some(s => s !== step && s.id === id)) {
    throw new Issue('步骤 ID 须唯一，以字母开头，最多 32 位，仅含字母、数字、下划线、短横线');
  }
  if (id === step.id) return;
  for (const item of draft.steps) {
    for (const field of Object.values(item.fields)) {
      if (!field.json) continue;
      try {
        const value = parseJSON(field.text);
        let modified = false;
        references(value, ref => {
          if (ref.$from === step.id) { ref.$from = id; modified = true; }
        });
        if (modified) field.text = JSON.stringify(value, null, 2);
      } catch (e) { if (!(e instanceof Issue)) throw e; }
    }
  }
  step.id = id;
}
