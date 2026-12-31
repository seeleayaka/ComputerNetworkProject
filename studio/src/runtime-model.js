export function controlSummary(c) {
  const id = [c.nodeId, c.portId].filter(Boolean).join(' · ');
  switch (c.kind) {
    case 'protocol': return id + ' · ' + (c.enabled ? '恢复 ' : '停用 ') + c.protocol.toUpperCase();
    case 'port': return id + (c.up ? ' · 恢复端口' : ' · 停用端口');
    case 'direction': return id + ' → ' + c.linkId + (c.up ? ' · 恢复发送' : ' · 单向中断');
    case 'arpClear': return id + ' · 清除 ARP 缓存' + (c.targetIp ? ' ' + c.targetIp : '');
    default: return c.kind;
  }
}

export function runtimeOf(project) {
  // Retain v1 address semantics on older projects unless explicitly changed.
  return (project.runtime ??= { addressing: 'legacy' });
}

export function explicitNetwork(project) {
  return !!project.runtime && project.runtime.addressing !== 'legacy';
}

export function putCommand(project, command, index) {
  const runtime = runtimeOf(project);
  const controls = runtime.controls ??= [];
  if (command) controls[index ?? controls.length] = command;
  else controls.splice(index, 1);
  if (!controls.length) delete runtime.controls;
}
