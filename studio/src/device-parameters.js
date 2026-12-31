import { html, nothing, field, button, select } from './ui.js';
import { runtimeOf } from './runtime-model.js';

const values = {
  true: '启用', false: '关闭', off: '关闭', active: '收发', passive: '只接收',
  poison: '毒性逆转', omit: '水平分割',
};

// Edits live with the role-dialog draft until the user applies them. A local
// override is distinct from an inherited value, even when the numbers agree.
export const countParameters = options => Object.values(options || {}).reduce((total, group) =>
  total + Object.values(group).reduce((sum, value) => sum + (typeof value === 'object' && value ? Object.keys(value).length : 1), 0), 0);

export function deviceParameters(project, node, catalog, readonly) {
  const initial = project.runtime?.devices?.[node.id] || {};
  const options = structuredClone(initial);
  const rows = (protocol, settings) => {
    if (!project.lab && !project.runtime) return [];
    const result = [];
    for (const spec of catalog?.parameters || []) {
      const [kind, key] = spec.key.split('.');
      if (kind !== protocol || !spec.devices.includes(node.type)) continue;
      const role = spec.builtinRole;
      const blocked = role && (Object.hasOwn(node.protocolRoles?.[protocol] || {}, role) ||
        Object.hasOwn(project.protocols?.roles?.[protocol] || {}, role));
      if (blocked && options[kind]?.[key] === undefined) continue;
      const [section, attr] = spec.inherit?.split('.') || [];
      const base = section === 'settings' ? settings : project[section];
      const fallback = base?.[attr] ?? spec.default;
      const ports = spec.medium ? node.ports.filter(p => p.medium === spec.medium) : [null];
      for (const port of ports) {
        const local = options[kind]?.[key];
        const value = port ? local?.[port.id] : local;
        const set = next => {
          if (next !== undefined) {
            const group = options[kind] ??= {};
            if (port) (group[key] ??= {})[port.id] = next;
            else group[key] = next;
          } else {
            const group = options[kind];
            if (!group) return;
            if (port && group[key]) delete group[key][port.id];
            if (!port || !Object.keys(group[key] || {}).length) delete group[key];
            if (!Object.keys(group).length) delete options[kind];
          }
        };
        const label = (port ? port.id + ' · ' : '') + spec.name;
        result.push({ label, spec, value: value ?? fallback, inherited: value === undefined, blocked, set });
      }
    }
    return result;
  };
  return {
    count: () => countParameters(options),
    render(protocol, settings, refresh) {
      const fields = rows(protocol, settings);
      if (!fields.length) return null;
      const count = fields.filter(f => !f.inherited).length;
      return html`<div class="protocol-settings"><details><summary>高级配置${count ? ' · 本机指定 ' + count + ' 项' : ''}</summary>
        <small>${node.id} · 同一网络的编排共用本机参数。${protocol === 'rip' ? '默认周期在时序与故障中设置。' : ''}</small>
        <div class="device-params">${fields.map(({ label, spec, value, inherited, blocked, set }) => {
          const update = v => { set(v); refresh(); };
          const format = v => spec.key === 'rip.reverseMode' && v === 'off' ? '正常通告' : values[v] ?? v;
          const choices = spec.type === 'boolean' ? [true, false] : spec.values;
          const info = readonly || blocked ? html`<span>${label} · ${format(value)} ${spec.unit}</span>` :
            spec.type === 'integer' ? field(label, value, update, { min: spec.min, max: spec.max, unit: spec.unit, required: true }) :
              html`<label class="field"><span>${label}</span>${select(label, value, choices.map(v => [String(v), format(v)]),
                v => update(spec.type === 'boolean' ? v === 'true' : v))}</label>`;
          return html`<div class="row" data-parameter=${spec.key}>
            ${info}
            ${inherited ? html`<small>继承</small>` : readonly ? nothing :
              button('RotateCcw', '恢复默认 ' + label, () => update(undefined))}
          </div>`;
        })}</div>
        ${fields.some(f => f.blocked) ? html`<p class="bad">自编发送角色不能覆盖反向通告，请恢复该项默认值。</p>` : nothing}
      </details></div>`;
    },
    apply(q) {
      if (JSON.stringify(initial) === JSON.stringify(options)) return;
      const runtime = runtimeOf(q);
      if (Object.keys(options).length) (runtime.devices ??= {})[node.id] = options;
      else if (runtime.devices) {
        delete runtime.devices[node.id];
        if (!Object.keys(runtime.devices).length) delete runtime.devices;
      }
    },
  };
}
