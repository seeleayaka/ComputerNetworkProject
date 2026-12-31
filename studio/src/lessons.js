import manifest from '../examples/lessons.json' with { type: 'json' };

export const lessons = manifest.entries;
export const syntheticTitle = '三主机 · 合成记录';
export const primaryLink = manifest.primary;

// The display layout belongs to the optional gallery only.
export function lessonLayout(project) {
  if (!project.links.some(link => link.id === primaryLink)) return project;
  const copy = structuredClone(project);
  for (const node of copy.nodes) {
    const point = manifest.layout[node.id];
    if (point) {
      node.x = point.x ?? node.x;
      node.y = point.y ?? node.y;
    }
  }
  return copy;
}

export async function unpack(record) {
  const bytes = Uint8Array.from(atob(record.gzip), c => c.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  const { project, message } = await new Response(stream).json();
  if (message.runId !== record.runId || message.payload.build !== record.build) throw new Error('样例与回放索引不符');
  return { project, message };
}
