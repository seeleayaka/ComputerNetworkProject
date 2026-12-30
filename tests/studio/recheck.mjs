// Read the unmodified output of C's CLI recheck. Never execute imported code.
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parseJSON, limits } from '../../studio/src/contract.js';
import { Replay } from '../../studio/src/replay.js';
import { receipts } from '../../studio/src/frames.js';
import { packetsCSV, checksum } from '../../studio/src/report.js';

const [source, portable] = process.argv.slice(2);
if (!source) throw new Error('用法：node tests/studio/recheck.mjs 源码记录目录 [可运行包记录目录]');
const read = async (directory, file, max) => parseJSON(
  (await readFile(join(directory, file + '.json'), 'utf8')).replace(/^\uFEFF/, ''), max);
const load = async (dir, name) => new Replay(await read(dir, name + '.project'), await read(dir, name, limits.maxResultBytes));
const names = async dir => (await readdir(dir)).filter(f => f.endsWith('.project.json'))
  .map(f => f.slice(0, -'.project.json'.length)).sort();
const cases = await names(source);
const required = cases.includes('two-host') ? ['two-host', 'quiet', 'lan3', 'direct', 'global', 'slower', 'delay', 'mtu620'] :
  ['lan3', 'lan3-flood', 'direct', 'campus', 'campus-repeat', 'campus-reject', 'mtu1500', 'df', 'missing', 'mask16', 'ttl1'];
for (const key of required) assert.ok(cases.includes(key), '缺少 ' + key);
if (portable) assert.deepEqual(await names(portable), cases);
// In these reference scenarios the three failures are witnessed local data drops.
// Exercise every proper prefix without touching the recorded events or CSV.
const truncated = { ttl_expired: 0, df_mtu: 0, no_route: 0 };
function checkLossPrefixes(run, name) {
  for (const [index, packet] of run.result.metrics.packets.entries()) {
    if (packet.fragments || !Object.hasOwn(truncated, packet.reason) || packet.path.length < 2) continue;
    const damaged = structuredClone(run.message);
    for (let keep = 1; keep < packet.path.length; keep++) {
      damaged.payload.metrics.packets[index].path = packet.path.slice(0, keep);
      assert.throws(() => new Replay(run.project, damaged), { path: `/payload/metrics/packets/${index}/path` },
        `${name} · ${packet.traceId} · 保留 ${keep} 个节点`);
      truncated[packet.reason]++;
    }
  }
}

let total = 0;
for (const name of cases) {
  const run = await load(source, name);
  if (portable) {
    const other = await load(portable, name);
    assert.deepEqual(other.project, run.project, name + ' 运行输入');
    assert.deepEqual(other.result, run.result, name + ' 完整回放');
  }
  const { endMs, metrics } = run.result;
  const times = new Map(), checkpoints = new Map();
  for (const e of run.events) {
    const state = run.seek(e.seq), c = state.counts;
    assert.equal(c.sent, c.delivered + c.pending + c.lost, name + ' #' + e.seq);
    if (e.kind === 'SPLIT') {
      for (const header of e.data.headersOut) assert.equal(checksum(header.hex), 'FFFF');
    }
    if (e.kind === 'REASSEMBLED') {
      const observed = receipts(run, e.traceId);
      assert.deepEqual(observed.gaps, []);
      assert.equal(observed.joined.seq, e.seq);
    }
    if (e.kind === 'DROP' && e.data.reason === 'reassembly_timeout') {
      assert.deepEqual(receipts(run, e.traceId).gaps, [[600, 1200]]);
    }
    times.set(e.tMs, e.seq);
    if (e.seq % 127 === 0 || e.kind === 'LINK') checkpoints.set(e.seq, structuredClone(state));
  }
  const { packets, ...counts } = metrics;
  assert.deepEqual(run.seekTime(endMs).counts, counts);
  assert.equal(run.atEnd, true);
  for (const [seq, state] of [...checkpoints].reverse()) assert.deepEqual(run.seek(seq), state);
  assert.deepEqual(run.seek(0).nodes, run.result.initial.nodes);
  for (const [time, last] of times) assert.equal(run.seekTime(time).seq, last);
  assert.equal(run.seekTime(endMs).packets.size, packets.length);
  for (const { path, ...packet } of packets) {
    const { seq, ...observed } = run.state.packets.get(packet.traceId);
    assert.deepEqual(observed, packet);
  }
  const csv = await readFile(join(source, name + '.packets.csv'), 'utf8').catch(e => {
    if (e.code !== 'ENOENT') throw e;
    return readFile(join(source, name + '.csv'), 'utf8');
  }).catch(e => {
    if (e.code !== 'ENOENT') throw e;
  });
  if (csv !== undefined) assert.equal(packetsCSV(run.result), csv.replace(/^\uFEFF/, ''), name + ' 逐包 CSV');
  checkLossPrefixes(run, name);
  total += run.events.length;
  console.log(name, run.events.length, '条事件', csv === undefined ? '' : '· CSV 一致');
}
console.log('X-07 · 已拒绝截短路径', truncated);
console.log(cases.length + ' 组共 ' + total + ' 条事件，游标、原报、收片和校验和通过' +
  (portable ? '，源码与可运行包输入及结果相同' : ''));
