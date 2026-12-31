import { Issue, checkDraft, checkMessage, parseJSON, limits } from './contract.js';
import { fingerprint } from './archive-store.js';
import { fileKind } from './file-directory.js';

const maxBytes = limits.maxResultBytes + 2 * limits.maxInputBytes + 8192;
const decode = data => parseJSON(new TextDecoder('utf-8', { fatal: true }).decode(data), maxBytes);
export const documentName = file => file.name.replace(/(\.project|\.topology|\.snapshot|\.replay|\.record)?\.json$/i, '') || file.name;

async function read(file) {
  if (file.size > maxBytes) throw new Issue('文件过大');
  return file.arrayBuffer();
}

export async function readDocument(file) {
  return decode(await read(file));
}

// Keep only the geometry needed for a thumbnail. Loading a file still goes
// through the normal validation and source review, including after a batch.
function geometry({ nodes, links }) {
  if (!Array.isArray(nodes) || nodes.length > limits.maxNodes || !Array.isArray(links) || links.length > limits.maxLinks ||
      nodes.some(n => !['host', 'router', 'switch'].includes(n?.type) || typeof n.id !== 'string' ||
        !Number.isFinite(n.x) || !Number.isFinite(n.y) || !Array.isArray(n.ports)) ||
      links.some(l => !l?.a?.nodeId || !l.b?.nodeId)) throw new Issue('无法识别网络拓扑');
  return { nodes: nodes.map(({ id, type, x, y }) => ({ id, type, x, y })),
    links: links.map(({ a, b }) => ({ a: { nodeId: a.nodeId }, b: { nodeId: b.nodeId } })) };
}

export function describe(file, data) {
  if (data?.format === 'python-lab') {
    const project = checkDraft(data);
    return { kind: fileKind(project, file.name), project: geometry(project) };
  }
  if (data?.format === 'netlab-topology' && data.version === 2)
    return { kind: 'topology', project: geometry(data) };
  const snapshot = data?.format ? data : data?.snapshot;
  if (snapshot?.format === 'netlab-snapshot' && snapshot.version === 2)
    return { kind: 'snapshot', project: geometry(checkDraft(snapshot.project)) };

  if ((data?.format === 'netlab-record' && data.version === 2) ||
      (data?.format === 'python-lab-replay' && data.version === 1)) {
    const message = checkMessage(data.message);
    if (message.type !== 'run.completed') throw new Issue('缺少完整记录');
    checkDraft(data.project ?? data.request?.snapshot?.project);
    return { kind: 'record', id: message.runId };
  }
  throw new Issue('请单独打开其他类型的文件');
}

// Finish validation before the first durable write. Cancellation while
// scanning publishes nothing and leaves the active editor untouched.
export async function indexFiles(directory, files, progress, refresh, archive) {
  const items = [], skipped = [];
  let last = performance.now();
  for (const local of files) {
    if (progress.cancelled) return;
    try {
      const raw = await read(local);
      const brief = describe(local, decode(raw));
      items.push({ ...brief, name: documentName(local), local, fingerprint: await fingerprint(raw) });
    } catch (error) {
      skipped.push({ name: local.name, reason: error.message });
    }
    progress.done++;
    if (performance.now() - last > 125) {
      refresh();
      last = performance.now();
    }
  }
  if (progress.cancelled) return;
  if (archive && items.length) {
    Object.assign(progress, { saving: true, done: 0, total: items.length });
    refresh();
    const results = await archive.write(items, done => {
      progress.done = done;
      if (performance.now() - last > 125) { refresh(); last = performance.now(); }
    });
    const temporary = directory.addFiles(items.filter((_, i) => !results[i].entry));
    const added = temporary + results.filter(r => r.entry && !r.duplicate).length;
    for (const kind of new Set(items.map(i => i.kind))) directory.reveal(kind);
    return { added, skipped, repeated: items.length - added, temporary };
  }
  const added = directory.addFiles(items);
  return { added, skipped, repeated: items.length - added };
}
