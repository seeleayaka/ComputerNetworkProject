import { html, svg, deviceShape, table, nothing } from './ui.js';
import C from './lesson-model.js';

// Use the same isolated teaching clock and learning bridge as the ARP animation.
// Endpoints are passive taps. No exercises or events are added to a user draft.
export function switchingLesson() {
  const clock = new C.Clock(), bridge = new C.Switch(clock, 'S1');
  clock.annotate = true;
  const center = [320, 138];
  const hosts = [[70, 72], [570, 72], [320, 255]].map((point, i) => {
    const name = 'H' + (i + 1), port = 'p' + (i + 1);
    const tap = new C.Device(clock, name), nic = tap.port('eth0');
    tap.receive = () => {};
    new C.Link(name + '-S1', nic, bridge.port(port), 'lan');
    return { name, point, port, nic, mac: '02:00:00:00:00:0' + (i + 1) };
  });
  const stages = [];
  const entries = () => Array.from(bridge.fdb, ([mac, entry]) => [mac, entry.port]);
  for (const [from, to] of [[hosts[0], hosts[1]], [hosts[1], hosts[0]]]) {
    const start = clock.now, before = entries();
    from.nic.send(C.ethernet(from.mac, to.mac, 0x88b5, Uint8Array.of(1)));
    while (clock.queue.length) clock.step();
    const event = clock.log.findLast(e => e.kind === 'SWITCH');
    const exits = hosts.filter(h => event.outputs.includes(h.port));
    stages.push({ a: start, b: event.t, ms: 1800, rows: before, paths: [[from.point, center]],
      name: from.name + ' 向 ' + to.name + ' 发帧', desc: '帧从 ' + from.port +
        ' 进入。交换机先用源 MAC 地址 ' + from.mac + ' 学习入口。' });
    stages.push({ a: event.t, b: clock.now, ms: 2800, rows: entries(), paths: exits.map(h => [center, h.point]),
      name: event.action + '转发', desc: exits.length > 1 ?
        '还没有学到 ' + to.name + ' 的 MAC，除入口外从 ' + event.outputs.join('、') + ' 泛洪。比较下一帧的出口。' :
        '目的地址已经在表中。回复只送往 ' + event.outputs.join('、') + '，其他主机不会收到。' });
  }
  return { stages, picture(i, q, detail) {
    const s = stages[i];
    return html`<svg class="cl-diagram" viewBox="0 0 640 314" aria-label="交换机学习演示">
      ${hosts.map(({ point: [x, y], port }) => svg`
        <line x1=${x} y1=${y} x2=${center[0]} y2=${center[1]} stroke="#c4c4c4" stroke-width="2"/>
        <text x=${(x + center[0]) / 2 + (x === 320 ? 20 : 0)} y=${(y + center[1]) / 2 - 9} text-anchor="middle">${port}</text>`)}
      ${s.paths.map(([[x,y],[a,b]]) => svg`
        <line x1=${x} y1=${y} x2=${a} y2=${b} stroke="#333" stroke-width="3"/>
        <circle cx=${x+(a-x)*q} cy=${y+(b-y)*q} r="6" fill="#212121"/>`)}
      ${[...hosts,{name:'S1',point:center}].map(({ name, point: [x, y] }) => svg`
        <g transform="translate(${x},${y})">${deviceShape(name === 'S1' ? 'switch' : 'host')}
          <text y=${name === 'H3' ? 47 : -34} text-anchor="middle">${name}</text></g>`)}
    </svg>
    ${detail ? s.rows.length ? table(['S1 学到的 MAC 地址','入口'], s.rows) : html`<p>S1 的 MAC 地址表为空。</p>` : nothing}`;
  }};
}
