import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

const read = name => readFile(new URL('../../studio/' + name, import.meta.url), 'utf8');

test('离线页面的本地入口完整，静态文本不受 Windows 检出换行影响', async () => {
  const page = await read('dist/index.html');
  const entries = [...page.matchAll(/(?:href|src)="([^"]+)"/g)].map(match => match[1]);
  for (const path of entries) {
    assert.match(path, /^\.\/[\w.-]+$/);
    assert.ok((await read('dist/' + path)).length > 0);
  }
  for (const file of ['index.html', 'mark.svg']) {
    assert.equal(await read('dist/' + file), (await read(file)).replace(/\r\n?/g, '\n'));
  }
  assert.ok((await read('dist/codemirror.js')).length);
  const notices = await read('dist/THIRD_PARTY.md');
  assert.doesNotMatch(notices, /\r/);
  for (const name of ['lit-html', 'lucide', '@codemirror/lang-python']) assert.ok(notices.includes('## ' + name + ' '));
});
