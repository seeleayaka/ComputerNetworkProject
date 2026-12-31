import { browserKey, chooseFolder, fingerprint, folderAccess, openArchiveDB, scanFolder, storedName, writeFolder } from './archive-store.js';
import { labelAllocator } from './file-directory.js';
import { documentName } from './file-import.js';

const empty = () => ({ topology: [], snapshot: [], record: [] });
const label = item => item.name || documentName({ name: item.filename });
function group(list) {
  const result = empty();
  const labels = {};
  for (const item of list) {
    const entry = { ...item };
    const next = labels[entry.kind] ??= labelAllocator([]);
    entry.name = label(entry);
    entry.label = next(entry.name);
    result[entry.kind].push(entry);
  }
  return result;
}

function browserEntry(db, info) {
  return {
    ...info,
    async read() {
      const bytes = await db.read(info.key);
      if (!bytes) throw new Error('找不到这份浏览器副本，请刷新目录');
      return new File([bytes], info.filename, { type: 'application/json' });
    },
  };
}

const fileError = error => {
  if (error.name === 'NotAllowedError') return '没有文件夹读写权限。请重新授权或选择其他文件夹。';
  if (error.name === 'NotFoundError') return '找不到原文件夹，请重新选择。';
  if (error.name === 'QuotaExceededError') return '浏览器空间不足，请选择本地文件夹。';
  return '本地存储不可用，请检查读写权限和剩余空间。';
};

// Disk files are authoritative while linked. The browser catalog remains
// separate: linking a shared directory never publishes older personal files.
export class LocalArchive {
  browser = empty();
  disk = empty();
  known = new Map();
  saving = 0;
  queue = Promise.resolve();
  message = '';
  ready = Promise.resolve();

  start(draw) {
    this.draw = draw;
    this.ready = this.refresh();
  }

  async refresh() {
    this.loading = true;
    this.message = '';
    try {
      this.db ??= await openArchiveDB();
      const [stored, root] = await Promise.all([this.db.list(), this.db.root()]);
      const rows = stored.sort((a, b) => b.created - a.created || a.order - b.order)
        .map(info => browserEntry(this.db, info));
      this.browser = group(rows);
      this.known = new Map(rows.map(row => [row.key, row]));
      this.root = root;
      await this.readFolder();
    } catch (error) { this.message = fileError(error); }
    finally { this.loading = false; this.draw(); }
  }

  async readFolder(create = false) {
    this.connected = false;
    this.disk = empty();
    if (!this.root || !await folderAccess(this.root, false)) return;
    this.disk = group(await scanFolder(this.root, create));
    this.connected = true;
  }

  async configure(action) {
    if (this.loading || this.saving) return;
    if (action === 'refresh') {
      this.ready = this.refresh();
      this.draw();
      return this.ready;
    }
    this.loading = true;
    this.message = '';
    this.draw();
    try {
      if (action === 'grant') {
        if (!await folderAccess(this.root, true)) throw new DOMException('', 'NotAllowedError');
        await this.readFolder();
      } else {
        const root = action === 'choose' ? await chooseFolder() : null;
        const disk = root ? group(await scanFolder(root, true)) : empty();
        if (this.db) await this.db.setRoot(root);
        else if (root) this.message = '此浏览器无法记住文件夹，下次请重新选择。';
        this.root = root;
        this.disk = disk;
        this.connected = !!root;
      }
    } catch (error) {
      if (error.name !== 'AbortError') this.message = fileError(error);
    } finally { this.loading = false; this.draw(); }
  }

  async forget(entry) {
    await this.db.forget(entry.key);
    this.known.delete(entry.key);
    this.browser = group(Object.values(this.browser).flat().filter(item => item.key !== entry.key));
    this.draw();
  }

  // Writes are serialized across imports and Ctrl+S. The same-origin lock
  // additionally prevents two workbench tabs picking the same new disk name.
  write(inputs, progress) {
    this.saving++;
    const task = async () => {
      await this.ready;
      const run = () => this.writeAll(inputs, progress);
      // Storage-restricted pages may expose the API but refuse to acquire a lock.
      let started = false;
      try {
        if (navigator.locks) return await navigator.locks.request('netlab-archive-write', () => {
          started = true;
          return run();
        });
      } catch (error) {
        if (started) throw error;
        this.message = fileError(error);
      }
      return run();
    };
    const pending = this.queue.then(task);
    this.queue = pending.catch(() => {});
    return pending.finally(() => { this.saving--; this.draw(); });
  }

  async save(kind, filename, document, id) {
    try {
      const bytes = new TextEncoder().encode(JSON.stringify(document)).buffer;
      const [result] = await this.write([{ kind, filename, bytes, id }]);
      return result.entry;
    } catch (error) {
      this.message = fileError(error);
      return undefined;
    }
  }

  async writeAll(inputs, progress) {
    const results = [];
    const created = Date.now();
    let disk = this.connected;
    const inserts = [];
    let pending = [], size = 0;
    const commit = async () => {
      if (!pending.length) return;
      try {
        await this.db.put(pending);
        for (const { info, result } of pending) {
          const entry = browserEntry(this.db, info);
          result.entry = entry;
          result.duplicate = this.known.has(info.key);
          this.known.set(info.key, entry);
          inserts.push(entry);
        }
      } catch (error) { this.message = fileError(error); }
      pending = [];
      size = 0;
    };
    for (const input of inputs) {
      const result = {};
      results.push(result);
      try {
        const { kind, id } = input;
        const bytes = input.bytes ?? await input.local.arrayBuffer();
        const hash = input.fingerprint ?? await fingerprint(bytes);
        const filename = input.filename ?? input.local.name;
        const name = documentName({ name: filename });
        const key = browserKey(kind, name, hash);
        const previous = this.known.get(key);
        const filenames = Array.from(new Set([filename, ...(previous?.filenames || [])]));
        const info = { name, filename, filenames, kind, hash, key, created, order: results.length, id };
        if (disk) {
          try {
            const file = await writeFolder(this.root, { ...info, filename: storedName(filename) }, bytes);
            result.entry = { ...file, id, filenames };
            result.duplicate = !!file.duplicate;
            inserts.push(result.entry);
          } catch (error) {
            this.message = fileError(error);
            this.connected = disk = false;
            this.disk = empty();
          }
        }
        if (!result.entry && this.db) {
          pending.push({ bytes, info, result });
          size += bytes.byteLength;
          if (pending.length >= 32 || size >= 4 * 1024 * 1024) await commit();
        }
      } catch (error) { this.message = fileError(error); }
      if (progress) progress(results.length);
    }
    await commit();
    const byKey = new Map(inserts.map(entry => [entry.key, entry]));
    for (const [target, prefix] of [[this.browser, 'browser/'], [this.disk, 'disk/']]) {
      if (prefix === 'disk/' && !this.connected) continue;
      const fresh = [...byKey.values()].filter(item => item.key.startsWith(prefix));
      if (!fresh.length) continue;
      const old = Object.values(target).flat().filter(item => !byKey.has(item.key));
      Object.assign(target, group([...fresh, ...old]));
    }
    return results;
  }
}

export function personalFiles(ui, kind) {
  const records = kind === 'record';
  const used = records ? new Set(ui.records.map(entry => entry.key).filter(Boolean)) : null;
  const available = list => records ? list.filter(item => !used.has(item.key)) : list;
  const groups = [
    ['本地文件夹', available(ui.archive.disk[kind])],
    ['本机浏览器', available(ui.archive.browser[kind])],
  ];
  return records ? [['本页', ui.records], ['待打开', ui.directory.record], ...groups] :
    [['本页', ui.directory[kind]], ...groups];
}
