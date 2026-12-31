import { actualEdge, addressing, requirements, teachingRoles } from './course-catalog.js';
import { courseEvidence } from './course-evidence.js';
import { choices, layerNames, layerOf, names } from './lab-model.js';
import { types, portAt } from './project.js';

function wiring(course, project) {
  const roles = teachingRoles(project);
  const { devices, edges } = requirements(course);
  const name = id => roles[id]?.id || id;
  const pending = [], addresses = [], byEdge = new Map();
  const needed = Object.entries(devices).filter(([, count]) => count);
  const counts = needed.map(([type, n]) => n + ' 台' + types[type]).join('、');
  const missing = needed.map(([type, n]) => [type, n - project.nodes.filter(item => item.type === type).length])
    .filter(([, n]) => n > 0).map(([type, n]) => n + ' 台' + types[type]);
  for (const edge of edges) {
    const actual = actualEdge(project, roles, edge);
    const pair = name(edge.from) + ' 和 ' + name(edge.to);
    const medium = edge.medium === 'ppp' ? 'PPP' : '以太网';
    if (!actual) {
      const full = edge.medium === 'ppp' && [roles[edge.from], roles[edge.to]].find(n => n &&
        n.ports.filter(p => p.medium === 'ppp').every(p => project.links.some(l =>
          [l.a, l.b].some(e => e.nodeId === n.id && e.portId === p.id))));
      pending.push(full ? { hint: '点 ' + full.id + ' 的「+ PPP」增加端口，再连接' + pair + '。', node: full.id } :
        { hint: '点「连接设备」，依次点 ' + pair + '，两端选空闲的' + medium + '端口。', cable: true });
      continue;
    }
    byEdge.set(edge.key, actual);
    if (portAt(project, actual.from)?.medium !== edge.medium || portAt(project, actual.to)?.medium !== edge.medium) {
      pending.push({ hint: pair + '之间应使用' + medium + '端口。删除这条线后重新接。', link: actual.link.id });
    } else if (!actual.link.up) {
      pending.push({ hint: pair + '之间的链路初始状态应为接通。', link: actual.link.id });
    }
    for (const side of ['from', 'to']) {
      const required = addressing(course, edge, edge[side]);
      if (!required) continue;
      const end = actual[side], port = portAt(project, end);
      const fields = { ip: 'IPv4 地址', bits: '前缀长度', gateway: '默认网关' };
      const wrong = Object.keys(required).find(key => port?.[key] !== required[key]);
      const text = end.nodeId + ' · ' + end.portId;
      addresses.push({ text, node: end.nodeId, port: end.portId, wrong,
        expected: required.ip + '/' + required.bits + (required.gateway ? '，网关 ' + required.gateway : ''),
        hint: wrong ? text + ' 的' + fields[wrong] + '应填 ' + required[wrong] + '。' : '' });
    }
  }
  return { roles, name, counts, missing, pending, edges, byEdge, addresses };
}

function inputCheck(course, project, ctx) {
  const { from, to, bytes, count, interval } = course.flow;
  const name = names[course.goal];
  const source = ctx.name(from), target = ctx.name(to);
  const flow = project.flows.find(f => f.source === source && f.target === target &&
    (f.traffic?.kind ?? 'udp') === course.goal && !f.when);
  const expected = '从 ' + source + ' 到 ' + target + '，IP 总长 ' + bytes + ' B' +
    (count > 1 ? '，' + count + ' 次，间隔 ' + interval + ' ms。' : '，发送 1 次。');
  if (!flow) return { hint: '在「实验输入」点「添加 ' + name + ' 任务」。' + expected, plan: 'flows' };
  const fields = [['ipBytes', bytes, 'IP 总长 (B)'], ['count', count, '次数'], ['ttl', 64, 'TTL']];
  if (count > 1) fields.push(['intervalMs', interval, '间隔 (ms)']);
  if (course.actions) fields.push(['startMs', 250, '起点 (ms)']);
  const wrong = fields.find(([key, value]) => flow[key] !== value);
  const hint = wrong ? flow.id + ' 的「' + wrong[2] + '」应填 ' + wrong[1] + '。' :
    flow.df ? '取消 ' + flow.id + ' 的 DF 勾选，允许分片。' : '';
  return { hint: hint || expected, ok: !hint, plan: 'flows' };
}

function faultCheck(course, project, ctx) {
  const tasks = course.actions.map(a => {
    const link = ctx.byEdge.get(a.edge)?.link.id;
    const ok = project.actions.some(b => link && b.linkId === link && !b.when && b.tMs === a.ms && b.up === a.up);
    const title = a.edge.split('-').map(ctx.name).join('—');
    return { ok, text: a.ms + ' ms ' + (a.up ? '接通 ' : '断开 ') + title + (link ? '（' + link + '）' : '') };
  });
  const todo = tasks.find(item => !item.ok);
  return { ok: !todo, plan: 'clock', details: tasks,
    hint: todo ? '在「时序与故障」添加或修改动作，' + todo.text + '。' : '通断时刻和链路已核对。' };
}

// No manual completion flags for wiring, configuration or results. An edit
// immediately invalidates dependent steps, even if a prior replay is still open.
export function courseProgress(course, project, run, studied = true) {
  const ctx = wiring(course, project);
  const { name, missing, counts, pending, byEdge, addresses } = ctx;
  const list = [];
  const step = (id, title, data) => {
    const available = !list.length || list.at(-1).done;
    list.push({ id, title, ...data, available, done: available && !!data.ok });
  };
  step('study', '学习原理', { ok: studied, hint: course.concept, study: true });
  step('place', '放置设备', { ok: !missing.length, batch: true,
    hint: missing.length ? '还需放入 ' + missing.join('、') + '。用设备库的加号，或一次批量添加。' : counts + '。' });
  step('wire', '连接端口', { ok: !pending.length, count: [ctx.edges.length - pending.length, ctx.edges.length],
    hint: '接线和初始通断状态已核对。', ...pending[0] });
  const goal = course.goal, enabled = project.lab?.enabled || [];
  const need = choices(project, goal).filter(id => !enabled.includes(id));
  const goalName = layerNames[layerOf(goal)] + ' · ' + names[goal];
  const duration = course.duration || 3000;
  const prompt = '选「' + goalName + '」，用「推荐组合」' +
    (course.duration ? '，截止时间填 ' + duration + ' ms' : '') + '，点「应用目标」。';
  step('goal', '选择协议', { goal, ok: project.lab?.goal === goal && !need.length && project.lab.endMs >= duration,
    hint: project.lab?.goal !== goal ? prompt : need.length ? '缺少' + need.map(id => names[id]).join('、') + '。' + prompt :
      project.lab.endMs < duration ? '截止时间至少填 ' + duration + ' ms。' : goalName + '。' });
  if (course.id !== 'lan') {
    const wrong = addresses.find(a => a.wrong);
    step('address', '配置端口地址', { ok: !wrong, count: [addresses.filter(a => !a.wrong).length, addresses.length],
      hint: '端口地址和前缀已核对。', ...wrong, details: addresses.map(a =>
        ({ text: a.text + '　' + a.expected, node: a.node, port: a.port, ok: !a.wrong })) });
  }
  if (course.mtu) {
    const end = byEdge.get(course.mtu)?.from;
    step('mtu', '设置出口 MTU', { ok: end && portAt(project, end)?.mtu === 620, node: end?.nodeId, port: end?.portId,
      hint: end ? '把 ' + end.nodeId + ' · ' + end.portId + ' 的出口 MTU 设为 620 B。' : '先连接出口。' });
  }
  if (course.rate) {
    const link = byEdge.get('H1-H2')?.link;
    step('rate', '核对链路速率', { ok: link?.rateKbps === course.rate, link: link?.id,
      hint: '点链路，把速率设为 ' + course.rate + ' kbit/s。' });
  }
  if (course.flow) step('input', '编排实验输入', inputCheck(course, project, ctx));
  if (course.actions) step('fault', '安排链路故障', faultCheck(course, project, ctx));
  const ready = list.at(-1).done;
  const { first, result } = courseEvidence(course, ready ? run : null);
  if (course.id === 'lan') {
    step('first', '发出第一帧', { ok: first, node: name('H1'), hint: first?.text ||
      '点 ' + name('H1') + ' 的「发送数据」，目标选 ' + name('H2') + '，点「立即发送」。' });
    step('test', '反向回复', { ok: result, node: name('H2'),
      hint: '保持同一轮，点 ' + name('H2') + ' 发送以太网帧给 ' + name('H1') + '。' });
  } else if (course.id === 'arp') {
    step('test', '查询网关', { ok: result, node: name('H1'),
      hint: '点 ' + name('H1') + ' 的「发送数据」，选 ARP 查询，目标选 ' + name('R1') + '，点「立即发送」。' });
  } else {
    step('test', '运行实验', { ok: run, start: true,
      hint: (goal === 'rip' ? '只观察路由通告，不添加业务。' : '') + '点「运行」。首次按提示审阅源码，确认后再运行。' });
  }
  step('observe', '核对结果', { ok: result, proof: result, hint: result?.text ||
    (run?.atEnd ? '本轮没有观察到目标现象。' : '播放或跳到终点。') + course.observe });
  const active = list.find(item => !item.done);
  return { list, active, count: active ? list.indexOf(active) : list.length, result, counts,
    paths: course.paths.map(path => path.split('-').map(name)) };
}
