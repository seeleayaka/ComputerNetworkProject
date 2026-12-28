'use strict';
// Render only the annotation layer. All nodes, links and status indicators live in Packet Tracer.
const path = require('node:path');
const fs = require('node:fs');
const sharp = require('sharp');

const navy = '#122F4C', ink = '#153650', calm = '#46627D', blue = '#155FAF', teal = '#007668';
const amber = '#A45118', paper = '#FFFFFF';
const sans = 'Microsoft YaHei, Noto Sans CJK SC, sans-serif';
const mono = 'Consolas, DejaVu Sans Mono, monospace';
function board(teaching, periodic = false) {
  const svg = [];
  const add = s => svg.push(s);
  function text(x, y, label, size = 23, color = ink, weight = 500, anchor = 'start', family = sans) {
    add('<text x="'+x+'" y="'+y+'" font-family="'+family+'" font-size="'+size+'" fill="'+color+
      '" font-weight="'+weight+'" text-anchor="'+anchor+'">'+label+'</text>');
  }
  const code = (x, y, label, size, color, anchor) => text(x, y, label, size, color, 600, anchor, mono);
  function rect(x, y, w, h, fill, r = 0, stroke = 'none', strokeWidth = 2) {
    add('<rect x="'+x+'" y="'+y+'" width="'+w+'" height="'+h+'" rx="'+r+'" fill="'+fill+
      '" stroke="'+stroke+'" stroke-width="'+strokeWidth+'"/>');
  }
  function line(x1, y1, x2, y2, color = '#CCDBE6', width = 2) {
    add('<path d="M'+x1+' '+y1+' L'+x2+' '+y2+'" fill="none" stroke="'+color+'" stroke-width="'+width+'"/>');
  }
  function tag(x, y, w, label, color, fill) {
    rect(x, y, w, 39, fill, 10);
    text(x + w / 2, y + 27, label, 21, color, 700, 'middle');
  }
  function building(x, y, stroke) {
    add('<g transform="translate('+x+' '+y+')" stroke="'+stroke+'" stroke-width="2.7" stroke-linejoin="round" fill="none">'+
      '<path d="M0 30H36 M4 30V10L18 2L32 10V30 M3 12H33 M9 17V25 M18 17V25 M27 17V25"/></g>');
  }
  function lan(x, name, network, color, fill, border) {
    rect(x, 160, 500, 249, fill, 25, border);
    building(x + 32, 186, color);
    text(x + 83, 214, name, 27, color, 700);
    code(x + 472, 212, '192.168.' + network + '.0/24', 24, color, 'end');
    line(x + 30, 232, x + 470, 232, border);
    text(x + 31, 385, '主机  .10', 22, color, 600);
    text(x + 466, 385, '网关  .1     DHCP  .100 起', 21, color, 500, 'end');
  }
  function step(x, y, num, title, line1, line2, color) {
    code(x, y, num, 24, color);
    text(x + 57, y, title, 27, ink, 700);
    text(x, y + (teaching ? 39 : 48), line1, 22, calm);
    text(x, y + (teaching ? 73 : 88), line2, 22, calm);
  }

  add('<svg xmlns="http://www.w3.org/2000/svg" width="4000" height="4000" viewBox="0 0 4000 4000">'+
    '<defs><pattern id="dots" patternUnits="userSpaceOnUse" width="32" height="32">'+
    '<circle cx="16" cy="16" r="1.45" fill="#D6E1EB"/></pattern>'+
    '<linearGradient id="header"><stop stop-color="#112E4C"/><stop offset="1" stop-color="#13465A"/></linearGradient></defs>');
  rect(0, 0, 4000, 4000, '#F7FAFD');
  rect(0, 0, 4000, 4000, 'url(#dots)');
  rect(36, 30, 1858, 104, 'url(#header)', 21);
  add('<g transform="translate(70 52)" stroke="#6EF0D4" stroke-width="4" fill="none">'+
    '<path d="M5 42L31 5L57 42ZM31 5V40"/><g fill="#143752">'+
    '<circle cx="5" cy="42" r="7"/><circle cx="31" cy="5" r="7"/><circle cx="57" cy="42" r="7"/>'+
    '<circle cx="31" cy="42" r="7"/></g></g>');
  text(162, 96, '校园网实验台', 41, paper, 700);
  line(450, 57, 450, 107, '#508091');
  text(488, 94, 'RIP 链路故障恢复与 IPv4 分片', 33, '#DEF6FF', 600);
  code(1344, 79, 'CAMPUS NETWORK  /  LAB '+(teaching ? '02' : periodic ? '03' : '01'), 22, '#91E6D8');
  text(1344, 110, teaching ? '教学楼扩容   ·   RIPv2 / DHCP' : periodic ? '周期探测   ·   每 5 秒一次' : '双路径切换   ·   RIPv2 / ICMP', 20, paper);
  add('<g transform="translate(1684 50)" fill="none" stroke="#7ECFC9" stroke-width="3">'+
    '<path d="M0 63H173 M6 63V35H52V63 M121 63V35H167V63 M52 63V22L86 4L121 22V63 M51 24H122 '+
    'M61 31V55M76 31V55M96 31V55M111 31V55 M15 44H42M15 53H42M131 44H158M131 53H158"/>'+
    '<circle cx="86" cy="16" r="4"/></g>');
  lan(36, '宿舍区', '10', blue, '#ECF5FF', '#C0D8F0');
  lan(1394, '图书馆', '20', teal, '#E6F8F3', '#AFDDD3');
  rect(564, 160, 802, 249, paper, 25, '#D6E2ED');
  text(973, 208, '主链路', 30, ink, 700, 'middle');
  code(973, 251, '10.0.14.0/30', 25, calm, 'middle');
  tag(635, 198, 211, '断点   R1  G0/1', '#A34226', '#FFEDE6');
  tag(1113, 198, 171, 'R4  G0/1', blue, '#EAF3FF');
  code(973, 355, 'MTU  1500 B', 27, teal, 'middle');
  // Leave a clear corridor for the two diagonal links, including Packet Tracer port labels.
  code(455, 460, '10.0.12.0/30', 23, calm, 'end');
  code(1488, 460, '10.0.34.0/30', 23, calm, 'start');
  rect(301, 511, 1343, 192, '#FFFAF1', 25, '#EBD6B7');
  text(973, 483, '备用路径    R1  →  R2  →  R3  →  R4', 28, ink, 700, 'middle');
  tag(524, 533, 240, 'R2  G0/1  出口', amber, '#FFEAC9');
  code(973, 562, 'IP MTU  620 B', 28, amber, 'middle');
  tag(1178, 533, 233, 'R3  G0/1  入站', amber, '#FFEAC9');
  code(973, 663, '10.0.23.0/30', 25, amber, 'middle');
  if (teaching) {
    rect(36, 749, 1858, 221, '#F5F0FF', 25, '#D6C8EA');
    building(73, 785, '#6551A0');
    text(124, 812, '教学楼', 27, '#604791', 700);
    code(72, 867, '192.168.30.0/24', 24, '#6551A0');
    code(72, 906, 'GW  192.168.30.1', 21, '#6551A0');
    code(713, 797, '10.0.25.0/30', 24, '#6551A0');
    text(1111, 797, 'R5  提供 DHCP   ·   PC-C 自动获取地址', 23, '#604791', 600);
    text(1120, 941, 'Scenario 1    PC-C  →  PC-A  /  PC-B', 21, '#6551A0');
  }
  const start = teaching ? 991 : 745;
  const height = teaching ? 140 : 199;
  const margin = teaching ? 15 : 31;
  const row = start + (teaching ? 43 : 58);
  rect(36, start, 1858, height, paper, 23, '#D5E2EE');
  line(637, start + margin, 637, start + height - margin);
  line(1242, start + margin, 1242, start + height - margin);
  if (periodic) {
    step(78, row, '01', '每 5 秒发送一次', 'Periodic 已启用，PING 的 Size 为 1472。', '在 Realtime 等待连续收到回应，再开始记录。', blue);
    step(686, row, '02', '切断主链路', '在 Simulation 关闭 R1 G0/1 的 Port Status。', '改动配置会清空事件，请先记录正常阶段。', teal);
    step(1290, row, '03', '复核业务恢复时刻', '只看 ICMP 和 RIP，找到首个完整的往返。', '记录完本段再启用 R1 G0/1，复测主路径。', amber);
  } else {
    step(78, row, '01', '发送探测包', teaching ? '选 Scenario 0，双击 PDU 列表的 Fire 图标。' : '端口就绪后，双击 PDU 列表的 Fire 图标。', 'PING 的 Size 为 1472，IPv4 总长为 1500 B。', blue);
    step(686, row, '02', '断开与恢复', 'R1  →  Config  →  GigabitEthernet0/1', '切换 Port Status，查看 R1 的 Routing Table。', teal);
    step(1290, row, '03', '查看分片与重组', '切换 Simulation，点开 R3 的三条入站事件。', '在 PC-B 最后一片的入站第 3 层查看重组。', amber);
  }

  // The reference column is outside the topology so it can be hidden by the Simulation panel.
  rect(1935, 30, 526, 914, paper, 22, '#D5E2EE');
  code(1975, 86, 'IPV4   /   01', 24, teal);
  text(1975, 146, '一个包如何变成三片', 31, navy, 700);
  text(1975, 201, '原报总长 1500 B，首部占 20 B。', 22, calm);
  text(1975, 240, '出口一次可携带 600 B 数据。', 22, calm);
  const colors = ['#1767B3', '#007C70', '#AE551D'];
  let pos = 1975;
  for (const [i, width] of [177,177,80].entries()) {
    rect(pos, 280, width, 64, colors[i], 8);
    code(pos+width/2, 321, ['600','600','280'][i], 25, paper, 'middle');
    pos += width+6;
  }
  text(1975, 390, '各片另加 20 B 首部', 21, calm);
  const xs = [1976,2090,2210,2368];
  ['总长','字节位置','片偏移','MF'].forEach((v,i)=>text(xs[i],454,v,21,calm,600));
  line(1976, 478, 2417, 478);
  [[620,0,0,1],[620,600,75,1],[300,1200,150,0]].forEach((row,r)=>{
    row.forEach((v,i)=>code(xs[i],525+r*58,String(v),26,i===0?colors[r]:navy));
  });
  line(1976, 670, 2417, 670);
  text(1975, 722, '片偏移以 8 B 为单位。', 23, navy, 700);
  text(1975, 767, '本版 PT 的 0x258 表示 600 B，', 21, calm);
  text(1975, 805, '对应首部字段值 600 ÷ 8 = 75。', 21, calm);
  tag(1975, 852, 444, '只在目的主机 PC-B 重组', teal, '#E5F6F2');
  add('</svg>');
  return Buffer.from(svg.join('\n'));
}
async function render() {
  const target = process.argv[2] || __dirname;
  fs.mkdirSync(target, {recursive:true});
  for (const name of ['campus', 'teaching', 'periodic']) {
    const svg = board(name === 'teaching', name === 'periodic');
    await sharp(svg).png({compressionLevel:9}).toFile(path.join(target, name + '.png'));
  }
}
if (require.main === module) render().catch(error => { console.error(error); process.exitCode=1; });
module.exports = board;
