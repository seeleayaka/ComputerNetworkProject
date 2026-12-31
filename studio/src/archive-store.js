// The browser catalog holds metadata separately from file contents. A folder
// binding stores a browser-issued handle, never a path or a permission decision.
export const folderName = 'NetLab实验目录';
const access = { mode: 'readwrite' };
const kinds = { topology: '网络拓扑', snapshot: '网络快照', record: '实验记录' };

function transaction(db, stores, mode, use) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    let result;
    tx.oncomplete = () => resolve(result?.result);
    tx.onabort = () => reject(tx.error || new Error('本机存储操作未完成'));
    try { result = use(key => tx.objectStore(key)); }
    catch (error) { tx.abort(); reject(error); }
  });
}

export function openArchiveDB() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('netlab.local-files', 1);
    request.onupgradeneeded = () => {
      for (const name of ['settings', 'index', 'content']) request.result.createObjectStore(name);
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      const get = (table, id) => transaction(db, table, 'readonly', store => store(table).get(id));
      resolve({
        read: id => get('content', id),
        root: () => get('settings', 'folder'),
        setRoot: root => transaction(db, 'settings', 'readwrite', store =>
          root ? store('settings').put(root, 'folder') : store('settings').delete('folder')),
        list: () => transaction(db, 'index', 'readonly', store => store('index').getAll()),
        put: rows => transaction(db, ['index', 'content'], 'readwrite', store => {
          for (const { info, bytes } of rows) {
            store('index').put(info, info.key);
            store('content').put(bytes, info.key);
          }
        }),
        forget: key => transaction(db, ['index', 'content'], 'readwrite', store => {
          store('index').delete(key);
          store('content').delete(key);
        }),
      });
    };
  });
}

export async function fingerprint(buffer) {
  const hash = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
}

export function browserKey(kind, filename, hash) {
  return 'browser/' + kind + '/' + filename + '/' + hash;
}

export function storedName(input, index = 1) {
  let name = input.replace(/[\u0000-\u001f\\/:*?"<>|]/g, '_').trim().replace(/[. ]+$/, '');
  const suffix = name.match(/(?:\.(?:project|topology|snapshot|replay|record))?\.json$/i)?.[0] || '';
  name = name.slice(0, name.length - suffix.length) || '未命名';
  if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) name = '_' + name;
  return Array.from(name).slice(0, 96).join('') + (index > 1 ? ' (' + index + ')' : '') + (suffix || '.json');
}

export async function folderAccess(handle, prompt) {
  if (prompt) return await handle.requestPermission(access) === 'granted';
  return await handle.queryPermission(access) === 'granted';
}

export async function chooseFolder() {
  const parent = await window.showDirectoryPicker({ id: 'netlab-directory', ...access });
  return parent.name === folderName ? parent : parent.getDirectoryHandle(folderName, { create: true });
}

function diskInfo(kind, handle) {
  return { key: 'disk/' + kind + '/' + handle.name, kind, filename: handle.name, read: () => handle.getFile() };
}

// Only the three direct subfolders are in scope. Read no documents on startup.
export async function scanFolder(root, create = false) {
  const list = [];
  for (const [kind, name] of Object.entries(kinds)) {
    let folder;
    try { folder = await root.getDirectoryHandle(name, { create }); }
    catch (error) {
      if (!create && error.name === 'NotFoundError') continue;
      throw error;
    }
    for await (const handle of folder.values()) {
      if (handle.kind === 'file' && /\.json$/i.test(handle.name)) list.push(diskInfo(kind, handle));
    }
  }
  const collator = new Intl.Collator('zh-CN', { numeric: true });
  return list.sort((a, b) => collator.compare(a.filename, b.filename));
}

// Keep both revisions and avoid racing two tabs saving the same project.
// Never open an existing named user file for writing, even when it is empty.
export async function writeFolder(root, info, bytes) {
  const dir = await root.getDirectoryHandle(kinds[info.kind], { create: true });
  for (let i = 1; ; i++) {
    const name = storedName(info.filename, i);
    let handle;
    try { handle = await dir.getFileHandle(name); }
    catch (error) {
      if (error.name === 'TypeMismatchError') continue;
      if (error.name !== 'NotFoundError') throw error;
    }
    if (handle) {
      const existing = await handle.getFile();
      if (existing.size === bytes.byteLength && await fingerprint(await existing.arrayBuffer()) === info.hash)
        return { ...diskInfo(info.kind, handle), duplicate: true };
      continue;
    }
    handle = await dir.getFileHandle(name, { create: true });
    if ((await handle.getFile()).size !== 0) continue;
    const stream = await handle.createWritable({ mode: 'exclusive' });
    try {
      await stream.write(bytes);
      await stream.close();
      return diskInfo(info.kind, handle);
    } catch (error) {
      await stream.abort().catch(() => {});
      throw error;
    }
  }
}
