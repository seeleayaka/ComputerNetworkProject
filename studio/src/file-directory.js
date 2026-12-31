import { presets } from './project.js';
import { direct as twoHosts, programmable } from './library.js';
import { equalJSON } from './report.js';
import { wiring } from './snapshot.js';
import { scenarioList } from './transport.js';
import materials from '../build/materials.json' with { type: 'json' };

const names = {
  services: 'UDP 与回显', traffic: '混合业务校园网',
  'roles-builtin': '两主机 · 内置处理采集', 'roles-lan': '三主机 · 两种 UDP 接收版本',
  'roles-rip': '零业务 · RIP 路由交换', 'roles-dns': 'DNS · 查询与回程分片',
  twoHosts: '两主机直连', programmable: '全协议校园网',
  lan3: '三主机交换', direct: '双网段直连', campus: '校园网故障切换',
  'campus-mtu': '校园网出口 MTU', 'campus-reject': '拒绝备用路由', 'lan3-flood': '三主机 · 始终泛洪',
};

// Protocol trials keep the active library and use a configured sample.
export const testNetworks = Object.entries({ twoHosts, ...presets }).map(([id, project]) => ({
  kind: 'snapshot', id, name: names[id], project,
}));
const builtInSnapshots = { ...presets, twoHosts, programmable, services: materials.services };

export const categories = {
  topology: ['网络拓扑', 'Network'], snapshot: ['网络快照', 'Boxes'], record: ['实验记录', 'History'],
};

// The directory belongs to one workspace in the current tab. Keep the exact
// document, never its trust decision or a reference to the editable draft.
function labelAllocator(entries) {
  const used = new Set(entries.map(e => e.label));
  const next = new Map();
  return name => {
    let label = name, i = next.get(name) || 2;
    while (used.has(label)) label = name + ' (' + i++ + ')';
    next.set(name, i);
    used.add(label);
    return label;
  };
}

export class FileDirectory {
  topology = [];
  snapshot = [];
  record = [];
  indexed = new Set();
  expanded = new Set(['record']);
  query = '';
  pages = {};
  searchClosed = new Set();
  recordFilter = { query: '', page: 0 };

  reveal(kind) {
    this.expanded.add(kind);
    this.query = '';
    this.searchClosed.clear();
    this.pages[kind] = 0;
    if (kind === 'record') this.recordFilter = { query: '', page: 0 };
  }

  addFiles(items) {
    let added = 0;
    for (const kind of Object.keys(categories)) {
      const entries = this[kind];
      const allocate = labelAllocator(entries);
      const batch = [];
      for (const item of items) {
        if (item.kind !== kind) continue;
        const key = item.local.name + '/' + item.fingerprint;
        if (this.indexed.has(key)) continue;
        this.indexed.add(key);
        item.label = allocate(item.name);
        batch.push(item);
      }
      if (!batch.length) continue;
      this[kind] = batch.concat(entries);
      this.reveal(kind);
      added += batch.length;
    }
    return added;
  }

  remember(kind, name, file, filename) {
    const entries = this[kind];
    this.reveal(kind);
    const match = entries.find(e => e.name === name && equalJSON(e.file, file));
    if (match) {
      rememberFilename(match, filename);
      entries.splice(entries.indexOf(match), 1);
      entries.unshift(match);
      return match;
    }
    const label = labelAllocator(entries)(name);
    const copy = structuredClone(file);
    const project = copy.snapshot?.project ?? copy.project ?? copy;
    const entry = { kind, name, label, filenames: filename ? [filename] : [], file: copy, project };
    entries.unshift(entry);
    return entry;
  }
}

// Legacy .project.json may include addresses, programs, timed faults or plans.
// Only a wiring-only document can be reclassified as a topology.
export function fileKind(file, filename) {
  if (file.format === 'netlab-topology') return 'topology';
  if (file.format === 'python-lab' && !/\.snapshot\.json$/i.test(filename) && equalJSON(file, wiring(file)))
    return 'topology';
  return 'snapshot';
}

const templates = testNetworks.map(({ id, project }) => ({
  kind: 'topology', id, name: id === 'campus' ? '校园网双路径' : names[id], project: wiring(project),
}));
const bundled = Object.entries(builtInSnapshots).map(([id, project]) => ({
  kind: 'snapshot', id, name: names[id], project,
}));

export function builtins(kind) {
  return kind === 'topology' ? templates : bundled;
}

// Only fetch names here. No protocol source is needed to browse or search a list.
export function remoteSnapshots(ui) {
  if (!ui.online || ui.session.build === 'd1-synthetic') return [];
  const { directory, session } = ui;
  if (directory.generation !== session.generation) {
    directory.generation = session.generation;
    const pending = scenarioList().then(files => files.map(remote => {
      const id = remote.file.replace(/\.project\.json$/, '');
      return { kind: 'snapshot', id, remote, name: Object.hasOwn(names, id) ? names[id] : id };
    })).catch(() => null);
    directory.remote = pending;
    pending.then(items => { if (directory.remote === pending) directory.remote = items; });
  }
  return directory.remote;
}

const normalize = s => s.normalize('NFKC').toLowerCase();
const searchTerms = new WeakMap();

// An imported recording can have a different filename from the name in its
// frozen message. Retain the aliases when duplicate entries are coalesced.
export function rememberFilename(entry, filename) {
  if (!filename || entry.filenames?.includes(filename)) return;
  (entry.filenames ??= []).push(filename);
  searchTerms.delete(entry);
}

function searchable(entry) {
  if (!searchTerms.has(entry)) {
    searchTerms.set(entry, normalize([entry.label || entry.name, entry.id, entry.remote?.file, entry.local?.name, entry.filenames?.join(' '), entry.run?.runId].join(' ')));
  }
  return searchTerms.get(entry);
}

// Source labels must survive searching and page breaks. In particular, a local
// service and an embedded file may share a name but have different Python code.
export function filePage(groups, query, index, size) {
  const terms = normalize(query).split(/\s+/).filter(Boolean);
  const matched = groups.map(([source, entries]) => {
    const rest = terms.filter(term => !source.includes(term));
    return [source, rest.length ? entries.filter(e => rest.every(term => searchable(e).includes(term))) : entries];
  });
  const count = matched.reduce((n, [, rows]) => n + rows.length, 0);
  const pages = Math.ceil(count / size);
  const page = Math.max(0, Math.min(index, pages - 1));
  let start = page * size;
  const visible = [];
  for (const [source, entries] of matched) {
    const rows = entries.slice(Math.max(0, start), Math.max(0, start + size));
    if (rows.length) visible.push([source, rows]);
    start -= entries.length;
    if (start + size <= 0) break;
  }
  return { count, page, pages, visible };
}
