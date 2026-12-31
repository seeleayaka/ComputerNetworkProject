import materials from '../build/materials.json' with { type: 'json' };
import { checkLibrary, Issue } from './contract.js';
import { slotRole, sourceFor, supportsRole } from './roles.js';

export const { catalog, cases, instruments, standard, programmable, direct, samples } = materials;
export const titles = {
  arp: 'ARP', bridge: '交换转发', rip: 'RIP', ethernet: 'Ethernet II',
  ppp: 'PPP', ipv4: 'IPv4', icmp: 'ICMP', udp: 'UDP',
};
if (catalog.protocols.line) titles.line = '数字线路';
if (catalog.protocols.dns) titles.dns = 'DNS';
const icmp = materials.echo && { ...standard, programs: [...standard.programs, ...materials.echo.programs],
  roles: { ...standard.roles, icmp: { ...standard.roles.icmp, ...materials.echo.roles.icmp } } };
export const templatesFor = protocol => protocol === 'icmp' && icmp ? icmp : materials.experiments[protocol + '-peer']?.protocols ?? standard;
export const roleNames = { initiator: '发起端', responder: '应答端', send: '发送', receive: '接收', forward: '转发' };
export const roleTitle = (protocol, role) => titles[protocol] + ' · ' + roleNames[role];
export const newLibrary = () => ({ format: 'python-lab-protocols', version: 1, programs: [], roles: {} });
export const roleEntries = roles => Object.entries(roles || {}).flatMap(([protocol, entries]) =>
  Object.entries(entries).map(([role, id]) => ({ protocol, role, id })));
export const selectedId = (lib, protocol, role) => lib?.roles[protocol]?.[role];
export const program = (lib, id) => lib?.programs.find(v => v.id === id);
export const specFor = ({ protocol, role, callback }) =>
  catalog.protocols[protocol]?.[role]?.find(s => s.callback === callback);
export const exampleFor = (protocol, role, callback) => cases.find(({ case: c }) =>
  c.protocol === protocol && c.role === role && c.callback === callback).case;
export { slotRole };
export const globalId = (p, slot) => selectedId(p.protocols, slot, slotRole[slot]);
export function effectiveId(p, n, slot) {
  return sourceFor(p, n, slot, slotRole[slot]).id;
}

export function sameRoles(left = {}, right = {}) {
  const a = roleEntries(left), b = roleEntries(right);
  return Object.keys(left).length === Object.keys(right).length && Object.keys(left).every(k => Object.hasOwn(right, k)) &&
    a.length === b.length && a.every(({ protocol, role, id }) => right[protocol]?.[role] === id);
}

export function choose(p, protocol, role, id) {
  const lib = p.protocols ??= newLibrary();
  const roles = lib.roles[protocol] ??= {};
  if (protocol === 'arp') {
    if (role === 'responder' && id === null && !roles.initiator) {
      throw new Issue('请先为 ARP 发起端选择程序，再设置应答端', '/protocols/roles/arp/initiator');
    }
    if (role === 'initiator' && id === undefined && roles.responder === null) {
      throw new Issue('请先将应答端改回标准处理', '/protocols/roles/arp/responder');
    }
  }
  if (id === undefined) delete roles[role];
  else roles[role] = id;
  if (!Object.keys(roles).length) delete lib.roles[protocol];
  checkLibrary(lib, p.programs, '/protocols');
}

// Template and saved versions are immutable. A new id affects only the selected role.
export function addVersion(p, protocol, role, { name, source, revision: base = 0 }, enable = true) {
  const lib = p.protocols ??= newLibrary();
  if (!name.trim()) throw new Issue('请输入版本名称');
  const used = new Set([...(p.programs || []), ...lib.programs].map(v => v.id));
  const versions = lib.programs.filter(v => v.protocol === protocol && v.name === name.trim());
  const revision = 1 + versions.reduce((max, v) => Math.max(max, v.revision), base);
  let i = revision;
  while (used.has(protocol + '-v' + i)) i++;
  const id = protocol + '-v' + i;
  lib.programs.push({ id, protocol, name: name.trim(), revision, source: source.replace(/\r\n?/g, '\n') });
  if (enable) choose(p, protocol, role, id);
  else checkLibrary(lib, p.programs, '/protocols');
  return id;
}

export function useTemplate(p, lib, protocol, role, enable = true) {
  const version = program(lib, selectedId(lib, protocol, role));
  if (!version) throw new Issue('该角色没有标准模板');
  const own = p.protocols ??= newLibrary();
  const existing = program(own, version.id);
  if (existing && existing.source === version.source && existing.protocol === protocol) {
    if (enable) choose(p, protocol, role, existing.id);
    return existing.id;
  }
  if (existing || p.programs?.some(v => v.id === version.id)) return addVersion(p, protocol, role, version, enable);
  own.programs.push(structuredClone(version));
  if (enable) choose(p, protocol, role, version.id);
  else checkLibrary(own, p.programs, '/protocols');
  return version.id;
}

function fieldsMatch(obj, fields) {
  return obj && typeof obj === 'object' && !Array.isArray(obj) && fields.length === Object.keys(obj).length &&
    fields.every(k => Object.hasOwn(obj, k));
}

const octets = value => typeof value === 'string' && value.length % 2 === 0 && !/[^0-9a-fA-F]/.test(value);

function checkOctets(value, key = '') {
  if (['raw', 'payload', 'original'].includes(key)) {
    if (!octets(value)) {
      throw new Issue(key + ' 需填写无空格的十六进制字节');
    }
  } else if (value && typeof value === 'object') {
    for (const [name, child] of Object.entries(value)) checkOctets(child, name);
  }
}

export function checkTrial(lib, test) {
  checkLibrary(lib);
  const spec = specFor(test);
  if (!spec || !fieldsMatch(test.inputs, spec.inputs)) throw new Issue('回调入口或输入字段不匹配');
  checkOctets(test.inputs);
  const id = selectedId(lib, test.protocol, test.role);
  if (id === undefined) throw new Issue('请先选择要试运行的程序版本');
  return id;
}

// Message schemas admit several JSON types. Match the type to the callback field
// before rendering untrusted recordings, without interpreting any Python source.
function validOutputs(values, fields) {
  if (!fieldsMatch(values, fields)) return false;
  return fields.every(key => {
    const v = values[key];
    switch (key) {
      case 'raw': case 'payload': return v === null || octets(v);
      case 'packets': return Array.isArray(v) && v.every(octets);
      case 'learn': return typeof v === 'boolean';
      case 'outputs': return Array.isArray(v) && v.every(port => typeof port === 'string');
      case 'entries': return Array.isArray(v) && v.every(row => fieldsMatch(row, ['prefix', 'metric']) &&
        typeof row.prefix === 'string' && Number.isInteger(row.metric));
      case 'metric': case 'ether_type': case 'src_port': case 'dst_port': return v === null || Number.isInteger(v);
      case 'src': case 'dst': case 'address': return v === null || typeof v === 'string';
      case 'reason': case 'action': return typeof v === 'string' && !!v.trim();
      default: return false;
    }
  });
}

export function isResult(test, payload, id, builtin = false) {
  const spec = specFor(test), result = payload.result;
  if (!spec || payload.protocol !== test.protocol || payload.role !== test.role ||
      payload.callback !== test.callback || payload.programId !== id) return false;
  if (result === null) return spec.optional === true;
  return validOutputs(result, spec.outputs) && (!spec.actions || spec.actions.includes(result.action)) &&
    (id !== null || builtin || result.action === 'ignore');
}

export function validDecision(project, node, data) {
  const spec = specFor(data);
  if (!spec || !supportsRole(node, data.protocol, data.role) || !data.reason.trim() ||
      !spec.actions?.includes(data.action) || data.patch?.length) return false;
  const { id, origin } = sourceFor(project, node, data.protocol, data.role);
  if (origin === '本机' && id === null) return false;
  if (data.builtin) {
    if (!project.settings.captureBuiltins || data.programId !== null || !data.inputs ||
        slotRole[data.protocol] === data.role || (id !== undefined && data.callback !== 'on_reply')) return false;
  } else if (id !== data.programId ||
      (id === null && (data.callback !== 'on_request' || data.action !== 'ignore'))) return false;
  return validOutputs(data.outputs, spec.outputs.filter(k => k !== 'action' && k !== 'reason'));
}
