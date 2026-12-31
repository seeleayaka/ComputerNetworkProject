import assert from 'node:assert/strict';
import test from 'node:test';
import { browserKey, fingerprint, folderAccess, scanFolder, storedName, writeFolder } from '../../studio/src/archive-store.js';
import { LocalArchive } from '../../studio/src/local-archive.js';
import { FileDirectory } from '../../studio/src/file-directory.js';
import { indexFiles } from '../../studio/src/file-import.js';
import { presets } from '../../studio/src/project.js';

test('folder-safe names keep the payload suffix and distinguish same-name revisions', () => {
  assert.equal(storedName('A/B:C?.topology.json', 2), 'A_B_C_ (2).topology.json');
  assert.equal(storedName('NUL.snapshot.json'), '_NUL.snapshot.json');
  assert.equal(storedName('.json'), '未命名.json');
  assert.equal(storedName('校园网.record.json', 3), '校园网 (3).record.json');
  assert.ok(storedName('测'.repeat(300) + '.json').length <= 105);
  assert.notEqual(browserKey('snapshot', 'A', 'h'), browserKey('topology', 'A', 'h'));
});

test('refresh never prompts for permission or reads the file contents', async () => {
  let prompts = 0;
  const handle = {
    queryPermission: async () => 'prompt',
    requestPermission: async () => { prompts++; return 'granted'; },
    async getDirectoryHandle(name, options) {
      assert.equal(options.create, false);
      assert.ok(['网络快照', '网络拓扑', '实验记录'].includes(name));
      return { values: () => [
        { name: 'readme.md', kind: 'file' }, { name: 'test.json', kind: 'directory' },
        { name: '示例.JSON', kind: 'file', getFile: () => assert.fail() },
      ] };
    },
  };
  assert.equal(await folderAccess(handle, false), false);
  assert.equal(prompts, 0);
  assert.equal(await folderAccess(handle, true), true);
  assert.equal(prompts, 1);
  assert.equal((await scanFolder(handle)).length, 3);
});

test('disk writes never replace an existing file and skip identical revisions', async () => {
  const files = new Map([['x.snapshot.json', new ArrayBuffer(0)]]);
  let writes = 0;
  const root = { getDirectoryHandle: () => ({
    getFileHandle(name, opts) {
      const creating = !files.has(name);
      if (creating && !opts?.create) throw new DOMException('', 'NotFoundError');
      if (creating) files.set(name, new ArrayBuffer(0));
      return {
        kind: 'file', name, getFile: () => new File([files.get(name)], name),
        createWritable() {
          assert.ok(creating);
          writes++;
          return { write(data) { files.set(name, data); }, close() {} };
        },
      };
    },
  }) };
  async function save(value) {
    const bytes = new TextEncoder().encode(value).buffer;
    return writeFolder(root, { kind: 'snapshot', filename: 'x.snapshot.json', hash: await fingerprint(bytes) }, bytes);
  }
  assert.equal((await save('new')).filename, 'x (2).snapshot.json');
  assert.equal((await save('new')).duplicate, true);
  assert.equal((await save('rev')).filename, 'x (3).snapshot.json');
  assert.equal(files.get('x.snapshot.json').byteLength, 0);
  assert.equal(writes, 2);
});

test('a denied folder falls back to the browser and quota errors keep usable files for this tab', async () => {
  const archive = new LocalArchive();
  archive.draw = () => {};
  archive.root = { getDirectoryHandle: () => { throw new DOMException('', 'NotAllowedError'); } };
  archive.connected = true;
  const data = new Map();
  archive.db = { put: rows => rows.forEach(({info, bytes}) => data.set(info.key, bytes)), read: key => data.get(key) };
  const dir = new FileDirectory();
  const first = new File([JSON.stringify(presets.lan3)], '同名.project.json');
  const second = new File([JSON.stringify(presets.campus)], '同名.project.json');
  const index = files => indexFiles(dir, files, { done: 0 }, () => {}, archive);
  const result = await index([first, first, second]);
  assert.equal(archive.connected, false);
  assert.match(archive.message, /权限/);
  assert.deepEqual([result.added, result.repeated, result.temporary], [2, 1, 0]);
  assert.deepEqual(archive.browser.snapshot.map(e => e.label), ['同名', '同名 (2)']);
  assert.deepEqual(JSON.parse(await (await archive.browser.snapshot[1].read()).text()), presets.campus);
  archive.db.put = () => { throw new DOMException('', 'QuotaExceededError'); };
  assert.equal((await index([new File([await first.text()], '临时.project.json')])).temporary, 1);
  assert.match(archive.message, /空间不足/);
  assert.equal(dir.snapshot[0].label, '临时');
  assert.equal(archive.saving, 0);
});
