import validExperiment from '../build/experiment.cjs';
import validReference from '../build/reference.cjs';
import { checkLibrary, schemaError, Issue, bytes, limits } from './contract.js';
import { isResult, specFor, selectedId } from './library.js';
import { equalJSON } from './report.js';
import { validSamples } from './extension-model.js';

export const views = [
  ['value', '原值'], ['byteLength', '字节数'], ['ipv4Length', '加 20 B 的 IP 总长'],
  ['ipv4Header', 'IPv4 首部'], ['ipv4Payload', 'IPv4 载荷'], ['ipv4Piece', '分片快照'],
];
export const listOutput = field => ['packets', 'entries', 'outputs'].includes(field);
export const byteOutput = ref => ['raw', 'payload'].includes(ref.field) || (ref.field === 'packets' && ref.index != null);
export const isReference = v => !!v && typeof v === 'object' && Object.hasOwn(v, '$from');

export function references(value, visit, path = '', depth = 0) {
  if (depth > 16) throw new Issue('步骤输入嵌套超过 16 层', path);
  if (isReference(value)) visit(value, path);
  else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) references(child, visit, path + '/' + key, depth + 1);
  }
}

export function checkExperiment(experiment) {
  if (!validExperiment(experiment)) schemaError(validExperiment, '测试步骤');
  if (bytes(JSON.stringify(experiment)) > limits.maxInputBytes) throw new Issue('测试步骤超过 1 MiB');
  checkLibrary(experiment.protocols, [], '/protocols');
  const previous = new Map();
  let count = 0;
  for (const [index, step] of experiment.steps.entries()) {
    const { id, case: test, expect } = step;
    const base = '/steps/' + index;
    if (previous.has(id)) throw new Issue('步骤 ID 重复', base + '/id');
    const spec = specFor(test);
    if (!spec || Object.keys(test.inputs).length !== spec.inputs.length ||
        !spec.inputs.every(k => Object.hasOwn(test.inputs, k))) throw new Issue('回调或输入字段不符', base + '/case');
    if (!selectedId(experiment.protocols, test.protocol, test.role)) throw new Issue('请先启用本步骤角色', base + '/case/role');
    if (expect != null && (!Object.keys(expect).length || Object.keys(expect).some(k => !spec.outputs.includes(k)))) {
      throw new Issue('预期只填写本步骤需要核对的输出字段', base + '/expect');
    }
    for (const [key, value] of Object.entries(test.inputs)) {
      references(value, (ref, path) => {
        if (++count > 256) throw new Issue('引用超过 256 处', path);
        if (!validReference(ref)) throw new Issue('请检查引用 ID、输出字段、索引和视图', path);
        if (!previous.get(ref.$from)?.includes(ref.field)) throw new Issue('只能引用前面步骤声明的输出字段', path);
        if (ref.index != null && !listOutput(ref.field)) throw new Issue('只有列表输出可指定索引', path);
        if (ref.view && ref.view !== 'value' && !byteOutput(ref)) throw new Issue('该视图需要字节串或单个数据报', path);
      }, base + '/case/inputs/' + key);
    }
    previous.set(id, spec.outputs);
  }
  return experiment;
}

export function verifySteps(experiment, steps) {
  if (steps.length !== experiment.steps.length) throw new Issue('测试结果步数不符');
  steps.forEach((row, index) => {
    const { id, case: test, expect } = experiment.steps[index];
    const version = selectedId(experiment.protocols, test.protocol, test.role);
    const fail = msg => { throw new Issue(msg, '/steps/' + index); };
    if (!validSamples(experiment.protocols.programs.find(p => p.id === version), row.observations) ||
        (row.status !== 'completed' && row.observations)) fail('步骤读数与程序声明不符');
    if (id !== row.id || row.programId !== version ||
        ['protocol', 'role', 'callback'].some(k => row[k] !== test[k])) fail('测试步骤或实际程序与提交不符');
    if (row.status !== 'completed' && (row.result !== null || row.differences !== null)) fail('未执行步骤不应有返回值');
    if (row.status === 'blocked') {
      let found = false;
      for (const value of Object.values(test.inputs)) references(value, ref => {
        if (ref.$from === row.blockedBy && ref.field === row.blockedField) found = true;
      });
      if (!found || row.inputs !== null) fail('阻塞来源与输入引用不符');
      return;
    }
    if (row.blockedBy !== null || row.blockedField !== null || !row.inputs ||
        !equalJSON(Object.keys(row.inputs).sort(), Object.keys(test.inputs).sort()) ||
        !isResult(test, row, version) || (row.status === 'completed' && !row.result)) fail('步骤输入或返回字段不符');
    if (row.status === 'completed') {
      const diff = expect ? Object.keys(expect).filter(k => !equalJSON(expect[k], row.result[k])).sort() : null;
      if (!equalJSON(diff, row.differences?.toSorted() ?? null)) fail('差异字段与实际返回不符');
    }
  });
}
