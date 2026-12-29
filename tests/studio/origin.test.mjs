import test from 'node:test';
import assert from 'node:assert/strict';
import { serviceOrigin, SERVICE, readScenario } from '../../studio/src/transport.js';

test('只跟随工作台的本机 HTTP 源，排除文件、外部主机、端口混用和参数改写', async () => {
  const local = 'http://127.0.0.1:';
  assert.equal(SERVICE, local + 8792);
  for (const port of [1024, 8792, 59463, 65535]) assert.equal(serviceOrigin(local + port), local + port);
  for (const origin of ['null', 'file:', 'http://localhost:8792', 'https://127.0.0.1:8792', 'http://[::1]:8792',
    'http://127.0.0.2:8792', 'http://127.0.0.1', local + 1023, local + 65536,
    local + '8792?port=59463', local + '8792@host:7000', local + '8792/path']) assert.equal(serviceOrigin(origin), null);
  await assert.rejects(readScenario(local + '59463/api/v1/scenarios/evil.json'), /地址无效/);
});
