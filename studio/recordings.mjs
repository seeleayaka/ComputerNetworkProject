import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { Replay } from './src/replay.js';
import { lessonLayout, lessons, primaryLink } from './src/lessons.js';
import { keyOf, presets } from './src/project.js';

// Store each reviewed CLI input and its recording together so later preset changes cannot alter them.
const folder = process.argv[2];
if (!folder) throw new Error('请提供含五份 .replay.json 的目录');
const records = {};
for (const [id] of lessons) {
  const data = JSON.parse(await readFile(resolve(folder, id + '.replay.json'), 'utf8'));
  const { project, message } = data;
  assert.deepEqual(project.programs, presets.campus.programs);
  assert.equal(project.actions.some(a => a.linkId === primaryLink && !a.up), true);
  assert.equal(keyOf(lessonLayout(project)), keyOf(project));
  const run = new Replay(project, message);
  assert.equal(run.result.build, 'protocols-v1');
  const bytes = gzipSync(JSON.stringify({ project, message }), { level: 9 });
  records[id] = { runId: run.runId, build: run.result.build, gzip: bytes.toString('base64') };
  console.log(id, run.runId, run.events.length, bytes.byteLength);
}
await writeFile(new URL('./examples/recordings.json', import.meta.url), JSON.stringify(records, null, 2) + '\n');
