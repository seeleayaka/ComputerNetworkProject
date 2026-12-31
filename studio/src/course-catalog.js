// Course requirements are read-only. They must never become a starter project.
// A path names teaching roles, resolved against the student's own devices and ports.
const direct = ['H1-S1-H2'];
const routed = ['H1-R1-H2'];
const ring = ['H1-R1-R2-R3-R4-H2', 'R1-R4'];
const primary = { from: 'H1', to: 'H2', bytes: 1500, count: 1, interval: 500 };
const route = { goal: 'rip', duration: 10000 };
const cut = (edge, ms, up = false) => ({ edge, ms, up });
const ip = { paths: direct, goal: 'udp', flow: primary };

export const courses = [
  { id: 'ipv4', name: 'IPv4 数据报封装', ...ip,
    concept: 'IPv4 总长度包含首部和载荷。协议号 17 表示载荷交给 UDP。',
    observe: '看发送端的首部，核对总长、TTL 和协议号。' },
  { id: 'checksum', name: '首部校验和', ...ip,
    concept: '计算时先将校验和字段置零。接收端连同校验和一起复算，折叠和应为 0xFFFF。',
    observe: '用自己的 IPv4 首部复算，确认接收端验算通过。' },
  { id: 'mask', name: '子网掩码', paths: routed, goal: 'ipv4', flow: primary,
    concept: '源主机用自己的掩码比较网络号。跨网段时，先解析网关的 MAC 地址。',
    observe: '核对第一次 ARP 请求的目标和最终交付的主机。' },
  { id: 'arp', name: 'ARP 地址解析', paths: ['H1-S1-R1', 'H2-S1'], goal: 'arp',
    concept: 'ARP 请求在本地广播，拥有目标 IP 的设备返回自己的 MAC 地址。',
    observe: '确认广播经过交换机，查询端收到网关的应答。' },
  { id: 'rip', name: 'RIP 路由学习', paths: [ring[0]], ...route, via: ['R2'],
    concept: '路由器向邻居通告可达网段。每经过一台路由器，路径度量增加 1。',
    observe: '不用发业务。看第一台路由器从哪个邻居学到对端网段。' },
  { id: 'failover', name: 'RIP 故障恢复', paths: ring, ...route, duration: 15000, via: ['R4', 'R2', 'R4'],
    actions: [cut('R1-R4', 5000), cut('R1-R4', 11000, true)],
    concept: '端口接通和路由恢复发生在不同事件。比较主路中断、绕行和回切时的下一跳。',
    observe: '只运行 RIP，观察主路失效、备用路由生效和主路回切。' },
  { id: 'forward', name: '逐跳转发', paths: ['H1-S1-R1-H2'], goal: 'ipv4', flow: primary,
    concept: '交换机转发帧时保留 TTL。路由器每转发一次数据报，TTL 减 1。',
    observe: '跟踪同一份数据报，比较交换机和路由器前后的 TTL。' },
  { id: 'fragments', name: '分片与重组', paths: routed, goal: 'ipv4', flow: primary, mtu: 'R1-H2',
    concept: '每片都有独立首部。除末片外，载荷长度必须是 8 字节的整数倍。',
    observe: '看 1500 B 的数据报怎样经过 620 B 出口，并在目的端重组。' },
  { id: 'queue', name: '出口拥塞', paths: ['H1-H2'], goal: 'ipv4',
    flow: { ...primary, count: 12, interval: 3 }, rate: 1000,
    concept: '到达间隔短于发送耗时，后续帧就会排队。演示另设有限等待位。',
    observe: '实测出口排队时间。工作台不设演示中的等待位上限，不要求出现溢出丢帧。' },
  { id: 'dual', name: '七路由器双故障', paths: ['H1-S1-R1-R7-S2-H2', 'R1-R2-R3-R7', 'R1-R4-R5-R6-R7'],
    goal: 'ipv4', flow: { ...primary, count: 32 }, duration: 19000, mtu: 'R2-R3',
    via: ['R7', 'R2', 'R4', 'R2', 'R7'],
    actions: [cut('R1-R7', 3000), cut('R2-R3', 7000), cut('R2-R3', 11000, true), cut('R1-R7', 14000, true)],
    concept: '主路和北线先后断开，路由需要两次改道。北线较小的出口还会触发分片。',
    observe: '核对两次改道、北线分片和最后的主路回切。' },
  { id: 'lan', name: '交换机学习', paths: ['H1-S1-H2', 'H3-S1'], goal: 'bridge',
    concept: '交换机从源 MAC 学习入口，再按目的 MAC 选择出口。未知目的先泛洪，已知目的可以单播。',
    observe: '先发帧，再反向回复，比较交换机的两次出口选择。' },
];

const letters = { host: 'H', switch: 'S', router: 'R' };
export const courseById = new Map(courses.map(item => [item.id, item]));
export function requirements(course) {
  const paths = course.paths.map(path => path.split('-'));
  const roles = [...new Set(paths.flat())].sort();
  const devices = Object.fromEntries(Object.entries(letters).map(([type, letter]) =>
    [type, roles.filter(r => r.startsWith(letter)).length]));
  const edges = paths.flatMap(path => path.slice(1).map((to, i) => {
    const from = path[i], key = from + '-' + to;
    const medium = from.startsWith('R') && to.startsWith('R') ? 'ppp' : 'ethernet';
    return { from, to, key, medium };
  }));
  return { roles, devices, edges };
}

// The displayed names can change. Match each type in the order it was placed.
export function teachingRoles(project) {
  const counts = { host: 0, switch: 0, router: 0 };
  return Object.fromEntries(project.nodes.map(n => [letters[n.type] + (++counts[n.type]), n]));
}

export function actualEdge(project, roles, edge) {
  const from = roles[edge.from]?.id, to = roles[edge.to]?.id;
  for (const link of project.links) {
    const [a, b] = link.a.nodeId === from ? [link.a, link.b] : [link.b, link.a];
    if (a.nodeId === from && b.nodeId === to) return { link, from: a, to: b };
  }
}

export function addressing(course, edge, role) {
  if (course.id === 'lan' || role.startsWith('S')) return null;
  const first = role === edge.from;
  if (edge.medium === 'ppp') {
    const subnet = edge.from.slice(1) + edge.to.slice(1);
    return { ip: '10.0.' + subnet + (first ? '.1' : '.2'), bits: 30 };
  }
  const router = role.startsWith('R');
  const routed = course.goal !== 'arp' && course.paths.some(path => path.includes('R'));
  const right = routed && (role === 'H2' || (router && first));
  const prefix = right ? '192.168.20.' : '192.168.10.';
  const ip = prefix + (router ? '1' : !routed && role === 'H2' ? '20' : '10');
  return { ip, bits: 24, ...(!router && routed ? { gateway: prefix + '1' } : {}) };
}
