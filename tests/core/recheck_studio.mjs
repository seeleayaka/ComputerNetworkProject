// Run from lab/core against one verified A+B+C directory. No server or Python required.
// Only import reviewed studio modules. Projects and replays are data, never code.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

if (!process.argv[2] || process.argv.length > 4) {
  console.error('用法：node tests/core/recheck_studio.mjs <联调结果目录> [已构建的组合源码根目录]');
  process.exit(2);
}
const run = resolve(process.argv[2]);
const read = path => JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
// The integration driver supplies its audited records before writing the final
// manifest. A failed studio check must not invalidate those records for reruns.
const integrated = process.argv[3] === '--integration';
const manifest = read(integrated ? 0 : join(run, 'manifest.json'));
if (manifest.status !== 'verified' && manifest.recordingsStatus !== 'verified') {
  throw Error('工程和回放尚未核对完成');
}
const required = {
  cases: ['lan3', 'lan3-flood', 'direct', 'campus', 'campus-reject', 'campus-repeat', 'mtu1500',
    'df', 'missing', 'mask16', 'ttl1', 'programmable', 'program-plain', 'program-missing',
    'program-quiet', 'program-no-rip', 'program-campus'],
  roleCases: ['two-host', 'quiet', 'lan3', 'direct', 'slower', 'delay', 'mtu620', 'global'],
};
for (const [group, names] of Object.entries(required)) {
  const ids = Object.keys(manifest[group] ?? {});
  const missing = names.filter(name => !ids.includes(name));
  if (missing.length) throw Error(group + ' 缺少对照：' + missing.join('、'));
  if (ids.some(name => !/^[A-Za-z0-9_-]+$/.test(name))) throw Error('场景名无效');
}
const root = !integrated && process.argv[3] ? resolve(process.argv[3]) : join(run, 'src');
const moduleAt = name => import(pathToFileURL(join(root, 'studio', 'src', name)));
const { Replay } = await moduleAt('replay.js');
const { packetsCSV } = await moduleAt('report.js');
const { Draft } = await moduleAt('project.js');

const failures = [];
let attempted = 0;
function check(name, action) {
  attempted++;
  try {
    action();
    return true;
  } catch (error) {
    failures.push(name);
    console.error('失败', name, error.message);
    return false;
  }
}

const base = (dir, id) => join(run, 'source-' + dir, id);
const project = (dir, id) => read(base(dir, id) + '.project.json');
const message = (dir, id) => read(base(dir, id) + '.json');
let total = 0, passed = 0;
for (const [dir, cases] of [['results', manifest.cases], ['roles', manifest.roleCases],
                           ['devices', manifest.deviceCases ?? {}]]) {
  for (const [id, recorded] of Object.entries(cases)) {
    total++;
    if (check(dir + '/' + id, () => {
      const p = project(dir, id);
      const replay = new Replay(p, message(dir, id));
      assert.equal(replay.events.length, recorded.events);
      assert.deepEqual(replay.result.protocolRoles ?? {}, p.protocols?.roles ?? {});
      if (dir === 'devices') {
        const overrides = Object.fromEntries(p.nodes.filter(n => n.protocolRoles)
          .map(n => [n.id, n.protocolRoles]));
        assert.deepEqual(replay.result.deviceRoles ?? {}, overrides);
      }
      const end = replay.seek(replay.events.length).counts;
      for (const key of ['sent', 'delivered', 'lost', 'fragments']) assert.equal(end[key], recorded[key], key);
      assert.equal(end.pending, 0);
      const csv = readFileSync(base(dir, id) + '.packets.csv', 'utf8').replace(/^\uFEFF/, '');
      assert.equal(packetsCSV(replay.result), csv, '逐包 CSV 与 A 的记录不同');
      assert.equal(replay.seek(0).seq, 0);
    })) passed++;
  }
}

// Isolate protocol roles and trust from the separate omitted-field regression.
function explicit(p) {
  p.programs ??= [];
  for (const node of p.nodes) node.bindings ??= {};
  return p;
}
const before = failures.length;
check('旧字段为空时仍可从协议库选择全局交换与 RIP 程序', () => {
  const replay = new Replay(explicit(project('results', 'programmable')), message('results', 'programmable'));
  assert.equal(replay.seek(replay.events.length).counts.delivered, manifest.cases.programmable.delivered);
});
for (const [title, mutate] of [
  ['修改协议源码', lib => { lib.programs[0].source += '\n# review\n'; }],
  ['切换应答版本', lib => { lib.roles.arp.responder = 'quiet-v1'; }],
]) {
  check(title + '后撤销信任', () => {
    const draft = new Draft(explicit(project('roles', 'two-host')));
    draft.trusted = true;
    draft.edit(p => mutate(p.protocols));
    assert.equal(draft.trusted, false, '仍标记为已信任');
  });
}
check('拒绝将静默回放配给正常工程', () => {
  const p = explicit(project('roles', 'two-host'));
  const silent = message('roles', 'quiet');
  // Both correct pairs must load first. A generic failure is not a successful rejection.
  new Replay(structuredClone(p), message('roles', 'two-host'));
  new Replay(explicit(project('roles', 'quiet')), structuredClone(silent));
  assert.throws(() => new Replay(p, silent), '接受了与协议选择不同的回放');
});
const checks = { passed: attempted - total - (failures.length - before), total: attempted - total };
if (integrated) {
  console.log(JSON.stringify({ replays: { passed, total }, checks, failures }));
} else {
  console.log('回放与逐包 CSV', passed + '/' + total);
  console.log('全局角色、撤销信任与回放配对', checks.passed + '/' + checks.total);
}
if (failures.length) process.exitCode = 1;
