// Only trusted, reviewed A and C fixtures are used to create the inputs here.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { Replay } from '../../studio/src/replay.js';
import { standard, templatesFor } from '../../studio/src/library.js';
import { signalBits } from '../../studio/src/layers.js';

const root = fileURLToPath(new URL('../../',import.meta.url));
const dir = join(root,'studio/build/preheat');
mkdirSync(dir,{recursive:true});

function execute(name,project) {
  const input = join(dir,name + '.project.json'), output = join(dir,name + '.raw.json');
  writeFileSync(input,JSON.stringify(project));
  execFileSync(process.env.STUDIO_PYTHON || 'python',[
    '-m','netsim','run',input,'--stack','protocols','--trusted-local','--output',output,
  ],{cwd:root});
  const replay = new Replay(project,JSON.parse(readFileSync(output)));
  console.log(name,replay.events.length,'事件');
  return replay;
}

function addLine(project) {
  const lib = templatesFor('line');
  project.protocols.programs.push(...lib.programs);
  project.protocols.roles.line = lib.roles.line;
}

for (const [label,record,program] of [['nrz',true,false],['manchester',true,true],['legacy',false,false],['program',false,true]]) {
  const p = JSON.parse(readFileSync(join(root,'scenarios/roles-rip.project.json')));
  const [r1,h1] = p.nodes;
  r1.ports[1].mtu = 68;
  r1.ports.push({...r1.ports[0],id:'lan2',ip:'192.168.30.1'});
  p.nodes.push({...h1,id:'H3',y:360,ports:[{...h1.ports[0],ip:'192.168.30.10',gateway:'192.168.30.1'}]});
  p.links.find(l => l.id === 'R1-R2').rateKbps = 2;
  p.links.push({...p.links[0],id:'H3-R1',a:{nodeId:'H3',portId:'eth0'},b:{nodeId:'R1',portId:'lan2'}});
  Object.assign(p.settings,{warmupMs:100,captureInputs:record,captureBuiltins:record});
  if (program) addLine(p);
  const replay = execute(label,p);
  const tx = replay.events.find(e => e.kind === 'TX' && e.parentSeq === null && e.tMs < e.data.queuedMs);
  assert.ok(tx);
  assert.equal(tx.tMs - tx.data.queuedMs,-100);
  const {frameHex,preheatLevels} = tx.data;
  if (program) assert.equal(preheatLevels.length,frameHex.length*2);
  else assert.equal(preheatLevels,record ? frameHex.toLowerCase() : undefined);
  if (label === 'manchester' && process.argv.includes('--browser')) {
    const { withBrowser } = await import('./helpers.mjs');
    await withBrowser(pathToFileURL(join(root,'studio/dist/index.html')).href, async ctx => {
      const { page, click, upload, fill, messages, shot } = ctx;
      page.setDefaultTimeout(18000);
      await upload({format:'python-lab-replay',version:1,project:p,message:replay.message});
      await click('仅导入草稿');
      await click('分层仪表');
      await fill('事件序号', tx.seq);
      await page.locator('[data-layer=line]').click();
      const detail = page.locator('[data-observation="' + tx.seq + '"]');
      assert.match(await detail.innerText(),/-100 ms 入队/);
      assert.equal(await detail.locator('.signal svg').getAttribute('aria-label'),
        '电平样值 ' + signalBits(preheatLevels,0,32));
      assert.equal(await detail.locator('details').first().locator('pre').textContent(),preheatLevels);
      assert.deepEqual(messages,[]);
      await shot('preheat-levels');
    });
  }
  const reject = edit => {
    const damaged = structuredClone(replay.message);
    edit(damaged.payload.events[tx.seq-1].data);
    assert.throws(() => new Replay(p,damaged));
  };
  if (record || program) {
    reject(d => delete d.preheatLevels);
    reject(d => d.queuedMs = tx.tMs);
    reject(d => d.preheatLevels = 'ff');
    if (record) reject(d => d.preheatLevels = (preheatLevels[0] === '0' ? '1' : '0') + preheatLevels.slice(1));
  } else reject(d => d.preheatLevels = frameHex);
}

if (existsSync(join(root,'tests/core/fixtures/preheat-crossing.json'))) {
  for (const [label,line,ethernet] of [['line',true,false],['ethernet',false,true],['both',true,true]]) {
    const project = JSON.parse(readFileSync(join(root,'tests/core/fixtures/preheat-crossing.json')));
    project.links[0].delayMs = 824;
    project.protocols = structuredClone(standard);
    if (!ethernet) delete project.protocols.roles.ethernet.receive;
    if (line) addLine(project);
    const replay = execute('preheat-' + label,project);
    const reply = replay.events.find(e => e.data.callback === 'on_reply');
    assert.ok(reply && reply.tMs < 500);
    const prefix = replay.events.slice(0,reply.seq-1).map(e => e.data.protocol);
    assert.deepEqual(prefix,[...(line ? ['line'] : []),...(ethernet ? ['ethernet'] : [])]);
    const damaged = structuredClone(replay.message);
    damaged.payload.events[reply.seq-1].parentSeq = null;
    assert.throws(() => new Replay(project,damaged));
    if (line && ethernet) {
      const conflict = structuredClone(replay.message);
      conflict.payload.events[0].data.outputs.payload = '00';
      assert.throws(() => new Replay(project,conflict));
      for (const [child,parent] of [[1,null],[2,1]]) {
        const detached = structuredClone(replay.message);
        detached.payload.events[child].parentSeq = parent;
        assert.throws(() => new Replay(project,detached));
      }
    }
  }
}
