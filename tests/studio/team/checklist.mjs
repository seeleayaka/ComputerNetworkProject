// Build the offline checklist directly from the handoff docs. No npm install or CDN.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderChecklist } from './checklist-page.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const docs = resolve(here, '../../../docs/python-lab/team-tests');
const output = resolve(process.argv[2] || join(here, '../../../build/team-guide'));
const roles = ['D1', 'D2', 'E1', 'E2'];
const read = name => readFile(join(docs, name + '.md'), 'utf8');
const sources = Object.fromEntries(await Promise.all(['README', '使用报告', '样例索引', '功能覆盖',
  '共同', '回调检查', ...roles].map(async name => [name, (await read(name)).replaceAll('\r', '')])));
const version = sources.README.match(/工作台版本 \*\*([a-f0-9]+)\*\*/)?.[1];
assert.ok(version);
const ids = new Set();

function section(name, prefix = name) {
  let group;
  const result = [];
  for (const line of sources[name].split('\n')) {
    if (line.startsWith('## ')) group = line.slice(3);
    if (!line.startsWith('| ') || /^\| (编号|---)/.test(line)) continue;
    const columns = line.slice(1, -1).split('|').map(v => v.trim());
    const [id, task, criterion, proof] = columns;
    assert.ok(group && columns.length === 4 && columns.every(Boolean), line);
    assert.equal(id, prefix + '-' + String(result.length + 1).padStart(2, '0'));
    assert.ok(!ids.has(id));
    ids.add(id);
    result.push({ id, group, task, criterion, proof });
  }
  assert.ok(result.length);
  return result;
}

const common = section('共同', 'C');
const callbacks = section('回调检查', 'RCB');
const assignments = roles.map(role => {
  const rows = section(role);
  const coursework = rows.flatMap(row => row.id === 'D2-14' ? [row, ...callbacks] : [row]);
  const tasks = [...common.slice(0, 6), ...coursework, ...common.slice(6)];
  return { role, title: sources[role].split('\n')[0].split(' · ')[1],
    intro: sources[role].split('\n\n')[2].replace(/\[([^\]]+)\]\([^)]+\)/g, '$1'), tasks };
});

for (const doc of Object.values(sources)) {
  for (const [ref] of doc.matchAll(/\b(?:D[12]|E[12]|C|RCB)-\d\d\b/g)) {
    assert.ok(ids.has(ref), 'Unknown check ' + ref);
  }
  for (const [, name] of doc.matchAll(/\]\(([^)]+)\.md\)/g)) assert.ok(sources[name], 'Broken link ' + name);
}
for (const id of ids) assert.ok(sources.功能覆盖.includes(id), 'Missing coverage ' + id);
assert.equal(new Set([...sources.功能覆盖.matchAll(/^\| (F\d\d) /gm)].map(m => m[1])).size, 16);
// Mapping is not a pass. Guard both the old inventory and the new acceptance rows.
const historical = sources.功能覆盖.split('## 按任务找入口')[1].split('\n')
  .filter(line => line.startsWith('| ') && !/^\| (原清单项|---)/.test(line));
assert.equal(historical.length, 86);
const goals = sources.功能覆盖.split('\n').filter(line => /^\| F\d\d /.test(line));
assert.equal(goals.length, 16);
for (const line of [...goals, ...historical]) {
  const refs = line.split('|')[goals.includes(line) ? 3 : 2].match(/(?:D[12]|E[12]|C|RCB)-\d\d/g);
  assert.ok(refs?.length && refs.every(id => ids.has(id)), 'Missing mapping ' + line);
}
assert.equal(ids.size, 199);
assert.deepEqual(assignments.map(a => a.tasks.length), [57, 61, 56, 55]);
const judgments = assignments.reduce((n, a) => n + a.tasks.length, 0);
assert.ok(sources.README.includes(ids.size + ' 个不同编号') && sources.README.includes(judgments + ' 份判断'));
for (const a of assignments) {
  const summary = sources.README.split('\n').find(line => line.startsWith('| [' + a.role + ']'));
  assert.ok(summary.endsWith('| ' + a.tasks.length + ' |'), a.role + ' 分工总数不一致');
  assert.match(a.intro, /小时/);
}
const fullFrame = sources.D1.match(/(?<![a-f0-9])[a-f0-9]{128}\b/)?.[0];
assert.ok(fullFrame?.endsWith('2e'), 'D1-45 requires the complete Ethernet frame');
const pairs = [...sources.样例索引.matchAll(/^\| ([PTWRKX]\d\d) /gm)].map(m => m[1]);
assert.equal(new Set(pairs).size, 44);
for (const code of pairs)
  assert.ok(assignments.some(a => a.tasks.some(t => (t.task + t.criterion).includes(code))), 'Unassigned ' + code);
if (process.argv[3]) {
  const manifest = JSON.parse(await readFile(resolve(process.argv[3]), 'utf8'));
  assert.equal(manifest.length, pairs.length);
  const sample = manifest.find(r => r.name.startsWith('W05 '));
  const location = join(dirname(resolve(process.argv[3])), 'NetLab实验目录', '实验记录', sample.name + '.record.json');
  const { message } = JSON.parse(await readFile(location, 'utf8'));
  assert.equal(message.payload.events.find(e => e.kind === 'TX').data.frameHex, fullFrame);
  for (const r of manifest) {
    const row = [r.name, r.topology ? '有' : '—', r.nodes + ' / ' + r.links, r.plan, r.events,
      [r.sent, r.delivered, r.lost].join(' / '), r.fragments, r.inputs + ' / ' + r.outputs];
    assert.ok(sources.样例索引.includes('| ' + row.join(' | ') + ' |'), 'Index differs ' + r.name);
  }
}

const guide = { README: '测试说明', 使用报告: '使用报告', 样例索引: '样例索引', 功能覆盖: '功能覆盖' };
const escape = s => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const inline = s => escape(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
  .replace(/\x60(.*?)\x60/g, '<code>$1</code>')
  .replace(/\[([^\]]+)\]\(([^)]+)\.md\)/g, '<a href="#$2">$1</a>');

function htmlFor(md) {
  return md.trim().split(/\n\n+/).map(block => {
    if (block.startsWith('# ')) return '<h1>' + inline(block.slice(2)) + '</h1>';
    if (block.startsWith('## ')) return '<h2>' + inline(block.slice(3)) + '</h2>';
    const lines = block.split('\n');
    if (block.startsWith('| ')) {
      const row = (str, tag) => '<tr>' + str.slice(1, -1).split('|').map(cell =>
        '<' + tag + '>' + inline(cell.trim()) + '</' + tag + '>').join('') + '</tr>';
      return '<div class="scroll"><table><thead>' + row(lines[0], 'th') + '</thead><tbody>' +
        lines.slice(2).map(line => row(line, 'td')).join('') + '</tbody></table></div>';
    }
    if (/^(- |\d+\. )/.test(block)) {
      const list = block.startsWith('- ') ? 'ul' : 'ol';
      return '<' + list + '>' + lines.map(line => '<li>' + inline(line.replace(/^(- |\d+\. )/, '')) +
        '</li>').join('') + '</' + list + '>';
    }
    return '<p>' + lines.map(inline).join('<br>') + '</p>';
  }).join('');
}

const pages = Object.entries(guide).map(([key, name]) => {
  let body = htmlFor(sources[key]);
  if (key === '功能覆盖') {
    body = body.replace(/\b(?:D[12]|E[12]|C|RCB)-\d\d\b/g, id =>
      '<a class="ref" href="#' + id + '">' + id + '</a>');
  }
  return { key, name, body };
});
const payload = JSON.stringify({ version, assignments, pages, callbackNote: sources.回调检查.split('\n\n')[2]
  .replaceAll('**', '') }).replaceAll('<', '\\u003c');
const style = await readFile(join(here, 'checklist.css'), 'utf8');
const outputPage = [
  '<!doctype html><html lang="zh-CN"><meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width, initial-scale=1">',
  '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; script-src \'unsafe-inline\'">',
  '<title>NetLab · 四人测试目录</title><style>', style, '</style>',
  '<body><main id="root"></main><noscript>请用 Edge 或 Chrome 打开，或阅读说明文档中的 README.md。</noscript>',
  '<script>(', renderChecklist.toString(), ')(', payload, ');</script></body></html>',
].join('');
await mkdir(output, { recursive: true });
await writeFile(join(output, '测试目录.html'), outputPage);
console.log('NetLab', version, assignments.map(a => a.role + ' ' + a.tasks.length).join(' / '),
  '·', ids.size, '项 ·', pairs.length, '组全部分配');
