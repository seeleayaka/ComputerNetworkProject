// Execution policy is stricter than opening a draft or viewing old evidence.
import definitions from '../build/extensions.json' with { type: 'json' };
import { Issue } from './contract.js';
import { declaration } from './extension-model.js';
import { equalJSON } from './report.js';

function normalized(version) {
  const spec = declaration(version);
  return {
    fields: spec.fields.map(f => ({ access: 'input', unit: '', scale: 1, ...f })),
    ports: spec.ports.map(p => ({ nextPort: null, ...p })),
    signals: spec.signals.map(s => ({ type: 'number', unit: '', ...s })),
  };
}

export function checkVersion(id, version, path = '') {
  const expected = Object.hasOwn(definitions, id) && definitions[id];
  if (!expected || !equalJSON(normalized(version), normalized(expected.programs[0]))) {
    throw new Issue('可重写处理逻辑，公开字段、读数和端口须符合已发布接口', path);
  }
}

export function checkEligibility(p) {
  for (const [key, list] of [['programs', p.programs], ['protocols/programs', p.protocols?.programs]]) {
    for (const [i, program] of (list ?? []).entries()) {
      const spec = normalized(program);
      const amount = [{ key: 'amount', name: '用户字节', type: 'number', unit: 'B' }];
      if (spec.fields.length || spec.ports.length || (spec.signals.length && !equalJSON(spec.signals, amount))) {
        throw new Issue('只能使用该协议公开的参数和已登记的读数', '/' + key + '/' + i + '/source');
      }
    }
  }
  for (const [i, item] of (p.extensions || []).entries()) {
    const path = '/extensions/' + i;
    const x = Object.hasOwn(definitions, item.id) && definitions[item.id];
    if (!x) throw new Issue('该协议未收录到本版目录，仅可查看工程与回放', path + '/id');
    for (const key of ['name', 'layer', 'lower', 'number', 'openEvent']) {
      const fallback = key === 'openEvent' ? false : null;
      if ((x[key] ?? fallback) !== (item[key] ?? fallback)) {
        throw new Issue('协议名称、层次、编号和服务由发布版固定', path + '/' + key);
      }
    }
    item.programs.forEach((v, j) => checkVersion(item.id, v, path + '/programs/' + j + '/source'));
  }
}

export function eligibilityError(p) {
  try { checkEligibility(p); }
  catch (e) { return e; }
  return null;
}
