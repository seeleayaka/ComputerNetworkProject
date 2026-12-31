import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

// An assembled checkout uses its own contracts. An isolated B checkout may still
// contain the old D1 schemas. Read the reviewed commits without switching branches.
const core = '28c50fe9347d40a7e773d9cdee55926800a51e81';
const stack = 'd5d66a6ddfefe32d5a9b275cfccb67c1562c08e3';
const root = resolve(process.env.STUDIO_LAB_ROOT || '..');
const current = existsSync(join(root, 'contracts/v1/protocol-catalog.json'));
const preset = existsSync(join(root, 'scenarios/standard.library.json'));
async function read(file, ref, available) {
  if (available) return JSON.parse(await readFile(join(root, file), 'utf8'));
  try {
    const data = execFileSync('git', ['show', ref + ':' + file], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });
    return JSON.parse(data);
  } catch (cause) {
    throw new Error('缺少 ' + file + '，请获取 lab/core、lab/protocols，或设置 STUDIO_LAB_ROOT 指向组合源码', { cause });
  }
}

const shared = name => read('contracts/v1/' + name + '.json', core, current);
const example = name => shared('protocols/' + name);
const scenario = name => read('scenarios/' + name + '.json', stack, preset);
export const schema = name => shared(name + '.schema');

export async function materials() {
  const catalog = await shared('protocol-catalog');
  const { cases } = await example('callback-cases');
  const instruments = await example('instruments');
  const standard = await scenario('standard.library');
  const echo = catalog.protocols.icmp?.initiator ? await example('echo.library') : null;
  const programmable = await scenario('programmable.project');
  const direct = await example('two-host.project');
  const arp = await example('arp.library');
  const quiet = await example('quiet.library');
  const samples = {
    arp: { project: { ...direct, protocols: arp }, message: await example('arp.replay') },
    quiet: { project: { ...direct, protocols: quiet }, message: await example('quiet.replay') },
  };
  const services = await shared('experiments/services.project');
  const experiments = {};
  const peers = catalog.protocols.line && catalog.protocols.dns ?
    ['line-peer', 'ethernet-peer', 'ppp-peer', 'ipv4-peer', 'ipv4-pieces', 'udp-peer', 'dns-peer'] : [];
  for (const id of ['arp', 'ethernet', 'ppp', 'fragments', ...peers]) {
    const experiment = await shared('experiments/' + id + '.experiment');
    if (!experiment.protocols.programs.length) experiment.protocols = standard;
    experiments[id] = experiment;
  }
  const library = { catalog, cases, instruments, echo, standard, programmable, direct, samples, services, experiments };
  await writeFile('build/materials.json', JSON.stringify(library) + '\n');
}
