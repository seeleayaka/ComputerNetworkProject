import assert from 'node:assert/strict';
import test from 'node:test';
import { frameFields, receipts } from '../../studio/src/frames.js';
import { checksum, dropCondition, packetsCSV } from '../../studio/src/report.js';

// IPv4 headers from the first successful detour in the campus fixture.
const headers = ['4500026c000d20003e11bb0f', '4500026c000d204b3e11bac4', '4500012c000d00963e11dbb9']
  .map(prefix => prefix + 'c0a80a0ac0a8140a');

test('Ethernet 和转义的 PPP 仅从线上字节读取首部，不把 ARP 当作 IPv4', () => {
  const ethernet = '020000000003020000000001';
  const read = (medium, frameHex) => frameFields({ medium, frameHex });
  const { fields } = read('ethernet', ethernet + '0806' + headers[0]);
  assert.match(fields[2][1], /ARP/);
  assert.equal(read('ethernet', ethernet + '0806' + headers[0]).header, undefined);
  for (const [index, raw] of headers.entries()) {
    const h = read('ethernet', ethernet + '0800' + raw).header;
    assert.deepEqual([h.ident, h.ttl, h.protocol, h.df, h.mf, h.offset, h.len],
      [13, 62, 17, false, index !== 2, index * 75, index === 2 ? 300 : 620]);
    assert.equal(h.src, '192.168.10.10');
    assert.equal(h.dst, '192.168.20.10');
    assert.equal(checksum(h.hex), 'FFFF');
    const escaped = raw.replace('000d', '007d2d');
    const ppp = read('ppp', '7eff030021' + escaped + 'b37d5e7e');
    assert.deepEqual(ppp.header, h);
    assert.equal(ppp.fields[2][1], 'B3 7E');
  }
  assert.equal(read('ppp', '7eff0300217d7e').header, undefined);
  assert.equal(read('ppp', '7eff030021').header, undefined);
});

test('P0-02 乱序、旁路、重复收片与缺片，接收完整后仍须等重组事件', () => {
  const send = { kind: 'SEND', data: { ipBytes: 1500, packetId: 13, src: '192.168.10.10', dst: '192.168.20.10' } };
  const split = { kind: 'SPLIT', seq: 2, nodeId: 'R2', traceId: 't', data: { egress: 'out', headersOut: headers } };
  const events = [send, split];
  const run = {
    events, history: () => events,
    state: { seq: 1, packets: new Map([['t', { flowId: 'udp', ordinal: 13 }]]),
      nodes: { dst: { ports: { nic: { ip: send.data.dst } } }, side: { ports: { nic: { ip: null } } } } },
  };
  assert.throws(() => dropCondition(run, split, 1));
  run.state.seq = 2;
  assert.deepEqual(dropCondition(run, split, 1),
    { flowId: 'udp', ordinal: 13, nodeId: 'R2', portId: 'out', fragmentIndex: 2 });
  const rx = (index, nodeId = 'dst') => {
    const data = { medium: 'ethernet', frameBytes: 1518, frameHex: '0200000000030200000000010800' + headers[index] };
    events.push({ kind: 'TX', data });
    events.push({ kind: 'RX', nodeId, portId: 'nic', parentSeq: events.length, seq: events.length + 1, data });
  };
  rx(2);
  rx(1, 'side');
  rx(2);
  assert.deepEqual(receipts(run, 't').gaps, [[0, 1200]]);
  rx(0);
  assert.deepEqual(receipts(run, 't').gaps, [[600, 1200]]);
  rx(1);
  assert.deepEqual(receipts(run, 't').gaps, []);
  assert.equal(receipts(run, 't').joined, undefined);
  events.push({ kind: 'REASSEMBLED', seq: events.length + 1 });
  assert.equal(receipts(run, 't').joined, events.at(-1));
});

test('逐包 CSV 与本地 report 的列序、路径和引号规则一致', () => {
  const packets = [{ traceId: 't', flowId: 'f', ordinal: 1, sentMs: 5, doneMs: 10, status: 'lost',
    reason: 'a,"b"', fragments: 0, path: ['A', 'S1'] }];
  assert.equal(packetsCSV({ metrics: { packets } }),
    'traceId,flowId,ordinal,sentMs,doneMs,status,reason,fragments,path\r\nt,f,1,5,10,lost,"a,""b""",0,A -> S1\r\n');
});
