'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');
const measures = require('../companion/measures.js');
const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8').replace(/\r\n/g, '\n');
const sandbox = {window: {}};
vm.runInNewContext(read('companion/rip-pdus.js'), sandbox, {timeout: 1000});
const packets = structuredClone(sandbox.window.PTRip);

// Derive the field list from the recorded packet views, independently of UI rendering.
const book = read('evidence/transitions.md');
const sections = [...book.matchAll(/^### ([0-9.]+) s · (R\d+) → (R\d+) · (Request|Response)\n+\x60{3}text\n([\s\S]*?)\n\x60{3}/gm)];
const rows = /^ADDRESS FAMILY:(\d+)\nROUTE TAG:(\d+)\nNETWORK ADDRESS:([\d.]+)\nSUBNET MASK\s*:([\d.]+)\nNEXT HOP:([\d.]+)\nMETRIC:(\d+)$/gm;

test('四次 RIPv2 报文的 IPv4、UDP 和 RIP 字段逐项对应原始摘录', () => {
  assert.equal(sections.length, 4);
  assert.equal(packets.length, sections.length);
  for (const [i, section] of sections.entries()) {
    const [, seconds, from, to, command, raw] = section;
    const data = Object.fromEntries([...raw.matchAll(/^([A-Z ]+?):(\S+)$/gm)].map(x => [x[1], x[2]]));
    const entries = [...raw.matchAll(rows)].map(x => x.slice(1));
    assert.equal(+data.PRO, 17);
    assert.equal(+data.LENGTH, 8 + 4 + 20 * entries.length);
    assert.equal(+data.TL, +data.IHL * 4 + +data.LENGTH);
    assert.equal(+data.CMD, command === 'Request' ? 1 : 2);
    assert.equal(+data.VER, 2);
    const phase = section.index < book.indexOf('## 恢复窗口') ? 'down' : 'up';
    assert.deepEqual(packets[i], {
      phase, ms: Math.round(Number(seconds) * 1000), from, to,
      src: data['SRC IP'], dst: data['DST IP'], cmd: +data.CMD, version: +data.VER, id: data.ID,
      tl: +data.TL, sport: +data['SOURCE PORT'], dport: +data['DESTINATION PORT'], entries
    });
  }
});

test('去程撤销、绕行通告、请求全表与恢复一跳分别匹配本阶段的独立时钟和邻接方向', () => {
  for (const packet of packets) {
    const {phase, ms, from, to, dst, sport, dport} = packet;
    const stage = measures.find(item => item.stage === phase);
    assert.ok(stage.events.some(([time, a, b]) => time === ms && a === from && b === to));
    assert.deepEqual([dst, sport, dport], ['224.0.0.9', 520, 520]);
  }
  assert.deepEqual(packets.map(p => p.cmd), [2, 2, 1, 2]);
  assert.deepEqual(packets[2].entries, [['0', '0', '0.0.0.0', '0.0.0.0', '0.0.0.0', '16']]);
  assert.deepEqual(packets.filter(p => p.cmd === 2).map(p =>
    p.entries.find(entry => entry[2] === '192.168.20.0' && entry[3] === '255.255.255.0')[5]
  ), ['16', '3', '1']);
});
