'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('离线文档、工程、分析页与图表引用都在运行目录内，且区分文件名大小写', () => {
  const docs = ['README.md', 'BUILD.md', 'handbook.html', 'companion/index.html', 'expansion/README.md',
    ...fs.readdirSync(path.join(root, 'evidence')).filter(n => n.endsWith('.md')).map(n => 'evidence/' + n)];
  for (const file of docs) {
    const html = file.endsWith('.html');
    const content = read(file);
    const refs = html ? /\b(?:href|src)="([^"]+)"/g : /\]\(([^)]+)\)/g;
    for (const [, ref] of content.matchAll(refs)) {
      if (ref.startsWith('#')) continue;
      if (!html && ref.startsWith('https://www.rfc-editor.org/')) continue;
      assert.doesNotMatch(ref, /^([a-z]+:|\/|\\)/i, file + ' ' + ref);
      const dest = path.resolve(root, path.dirname(file), decodeURIComponent(ref.split('#')[0]));
      const relative = path.relative(root, dest).split(path.sep);
      assert.ok(!['..', 'tests', 'tools'].includes(relative[0]) && !dest.endsWith('.cjs'), file + ' ' + ref);
      let parent = root;
      for (const name of relative) {
        assert.ok(fs.readdirSync(parent).includes(name), file + ' ' + ref);
        parent = path.join(parent, name);
      }
      assert.ok(fs.statSync(dest).isDirectory() || fs.statSync(dest).size > 0, file + ' ' + ref);
    }
  }
});

test('五种原生工程与手册目录齐全，离线入口和手册列出相同文件名', () => {
  const projects = fs.readdirSync(root).filter(name => name.endsWith('.pkt'));
  assert.equal(projects.length, 5);
  const binaries = [];
  for (const project of projects) {
    const bytes = fs.readFileSync(path.join(root, project));
    assert.ok(bytes.length > 0);
    assert.ok(!binaries.some(data => bytes.equals(data)));
    binaries.push(bytes);
    for (const doc of ['handbook.html', 'README.md', 'companion/index.html']) {
      assert.ok(read(doc).includes(project), doc + ' ' + project);
    }
  }
  assert.equal(read('handbook.html').match(/<div class="sheet">/g).length, 6);
  assert.equal(fs.readFileSync(path.join(root, 'handbook.pdf')).subarray(0,5).toString(), '%PDF-');
});
