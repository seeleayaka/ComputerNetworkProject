import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { preparedProject, root } from './helpers.mjs';
import { samples, cases, titles, roleNames, selectedId, standard, direct } from '../../studio/src/library.js';

const arp = samples.arp.project.protocols;
const count = (r, kind) => r.events.filter(e => e.kind === kind).length;
const requests = ctx => ctx.messages.filter(m => ['protocol.test', 'run.start'].includes(m.type));
const counters = ctx => ctx.page.locator('[data-counter]').allTextContents();

export async function librarySuite(ctx, live) {
  const { page, messages, click, btn, label, wait, fill, save, upload, shot, events, nodes, resize } = ctx;
  const { until, trust, run, open, seek, atEnd, cleanShot, evidence } = live;
  // These fixtures exercise v1 protocol libraries. Compare the active input
  // after reopening its v2 snapshot, including the legacy address policy.
  const backup = async () => {
    const file = JSON.parse(await save());
    if (file.format === 'python-lab') return file;
    assert.equal(file.format, 'netlab-snapshot');
    const { runtime, ...project } = file.project.nodes.length && file.plans.length ? await preparedProject(page, file) : file.project;
    assert.deepEqual(runtime, { addressing: 'legacy' });
    return project;
  };
  const library = async () => JSON.parse(await save('导出协议库'));
  const role = async value => {
    const before = await backup();
    await label('角色版本').selectOption(value);
    assert.deepEqual(await backup(), before);
    await click('应用到全局');
  };
  const review = async () => {
    const before = requests(ctx).length;
    if (await btn('待审阅').isVisible()) await trust();
    assert.equal(requests(ctx).length, before);
  };
  const trial = async (expected = 'protocol.completed', cancel = false) => {
    const index = messages.length;
    await click('试运行');
    if (cancel) await click('取消试运行');
    const terminal = () => messages.slice(index).find(m => ['protocol.completed', 'run.error', 'run.cancelled'].includes(m.type));
    await until(terminal, 25000);
    const response = terminal();
    const slice = messages.slice(index);
    const tests = slice.filter(m => m.type === 'protocol.test');
    assert.equal(tests.length, 1);
    assert.equal(tests[0].runId, response.runId);
    assert.equal(tests[0].payload.trusted, true);
    assert.equal(response.type, expected, response.payload.message);
    if (cancel) assert.equal(slice.filter(m => m.type === 'run.cancel').length, 1);
    if (response.type === 'protocol.completed') {
      await wait('.trial-result');
      const { protocol, role, programId, result } = response.payload;
      assert.ok(slice.some(m => m.runId === response.runId && m.type === 'run.accepted'));
      assert.equal(selectedId(tests[0].payload.protocols, protocol, role), programId);
      if (result) {
        assert.equal(await page.locator('.trial-result [data-output=reason]').textContent(), result.reason);
        if (result.action) assert.equal(await page.locator('.trial-result [data-output=action]').textContent(), result.action);
      }
    }
    return response.payload;
  };
  if (process.argv.includes('--library-failures')) return failures(ctx, live, trial, review);

  // M01: import, review and run a callback without creating any nodes.
  assert.equal(await nodes(), 0);
  await click('协议库');
  await upload(arp);
  await page.locator('.source-meta').getByText('arp-v1').waitFor();
  await page.getByText('支持整网运行', { exact: true }).waitFor();
  assert.equal((await backup()).nodes.length, 0);
  assert.equal(await btn('运行').count(), 0);
  assert.ok(await btn('试运行').isEnabled());
  await click('试运行');
  await click('确认信任源码');
  assert.equal(requests(ctx).length, 0);
  assert.equal((await trial()).result.action, 'request');
  assert.deepEqual(requests(ctx).at(-1).payload.protocols, arp);
  assert.deepEqual(requests(ctx).at(-1).payload.case, cases[0].case);
  await page.locator('#toast.show').waitFor({ state: 'hidden', timeout: 8000 });
  await page.mouse.move(0, 0);
  await shot('lab-request');
  evidence['lab-request'] = { runId: requests(ctx).at(-1).runId, callback: 'on_resolve', action: 'request' };
  await fill('target_ip', await label('local_ip').inputValue());
  assert.equal(await page.locator('.trial-result').count(), 0);
  assert.equal((await trial()).result.action, 'skip');
  console.log('M01 真实回调 · 空画布 request / 自身 skip 通过');

  const changeTopology = async name => {
    await click('换用测试网络');
    await click(name);
    assert.deepEqual((await backup()).protocols, arp);
    await review();
    return run();
  };

  // M03 and M11: read actual frame times and never synthesize a decision.
  const normal = await changeTopology('两主机直连');
  assert.deepEqual([count(normal, 'TX'), count(normal, 'RX'), count(normal, 'DELIVER')], [3, 3, 1]);
  assert.deepEqual(normal.events.filter(e => e.kind === 'RX').map(e => e.tMs), [51, 102, 154]);
  assert.equal(normal.events.find(e => e.kind === 'DELIVER').tMs, 154);
  const original = await backup();
  assert.deepEqual(original, { ...direct, protocols: arp,
    settings: { ...direct.settings, captureInputs: true, captureBuiltins: true } });
  const firstRx = normal.events.find(e => e.kind === 'RX').seq;
  await seek(firstRx - 1);
  assert.deepEqual(await counters(ctx), ['1', '0', '0']);
  await seek(firstRx);
  assert.deepEqual(await counters(ctx), ['1', '1', '0']);
  await atEnd();
  assert.deepEqual(await counters(ctx), ['3', '3', '1']);
  await cleanShot('lab-delivered');
  await seek(firstRx);
  await click('协议库');
  await click('应答端');
  assert.equal((await trial()).result.action, 'reply');
  await click('网络工作台');
  assert.equal(await events(), String(firstRx));
  assert.deepEqual(await counters(ctx), ['1', '1', '0']);
  await save('保存实验记录');

  // M04: round trip each distinct responder mode, changing this field only.
  const variant = async (value, id) => {
    await click('协议库');
    await click('应答端');
    const before = requests(ctx).length;
    await role(value);
    assert.ok(await btn('待审阅').isVisible());
    const expected = structuredClone(original);
    if (id === undefined) delete expected.protocols.roles.arp.responder;
    else expected.protocols.roles.arp.responder = id;
    const p = await backup();
    assert.deepEqual(p, expected);
    assert.deepEqual(await library(), p.protocols);
    await upload(p);
    await click('仅导入草稿');
    await click('协议库');
    await click('应答端');
    assert.equal(await label('角色版本').inputValue(), value);
    assert.equal(requests(ctx).length, before);
    await review();
    if (id !== undefined) assert.equal((await trial()).result.action, 'ignore');
    return run();
  };
  const quiet = await variant('quiet-v1', 'quiet-v1');
  assert.deepEqual([count(quiet, 'TX'), count(quiet, 'RX'), count(quiet, 'DELIVER')], [1, 1, 0]);
  const responder = r => r.events.find(e => e.kind === 'PROTOCOL' &&
    e.data.protocol === 'arp' && e.data.callback === 'on_request');
  const ignore = responder(quiet);
  assert.equal(ignore.data.action, 'ignore');
  assert.equal(ignore.seq, responder(normal).seq);
  assert.equal(ignore.tMs, quiet.events[firstRx - 1].tMs);
  assert.deepEqual(quiet.events.filter(e => ['DROP', 'LOST'].includes(e.kind)).map(e => [e.tMs, e.data.reason]),
    [[1500, 'arp_timeout'], [2500, 'arp_timeout']]);
  const previous = requests(ctx).length;
  for (const seq of [ignore.seq - 1, ignore.seq, ignore.seq + 1, ignore.seq - 1, ignore.seq]) {
    await seek(seq);
    assert.equal((await page.locator('.readout').textContent()).includes('quiet-v1'), seq >= ignore.seq);
    const decision = quiet.events.slice(0, seq).findLast(e => e.kind === 'PROTOCOL');
    assert.equal(await page.locator('[data-output=action]').textContent(), decision.data.action);
    assert.deepEqual(await counters(ctx), ['1', '1', '0']);
    assert.equal(await page.locator('[data-metric=lost]').textContent(), '0');
  }
  await cleanShot('lab-quiet');
  await click('协议详情');
  await cleanShot('lab-quiet-fields');
  await click('网络工作台');
  await atEnd();
  assert.equal(await page.locator('[data-metric=lost]').textContent(), '1');
  await live.compareLast();
  const difference = await page.locator('.comparison').innerText();
  assert.ok(difference.includes('首个不同事件 #' + ignore.seq));
  assert.match(difference, /arp-v1 · reply/);
  assert.match(difference, /quiet-v1 · ignore/);
  await cleanShot('lab-compare');
  await click('网络工作台');
  await click('仪表查看');
  await click('实验记录');
  await label('选择记录 1').uncheck();
  await label('选择记录 2').uncheck();
  await click('网络工作台');
  assert.equal(requests(ctx).length, previous);
  const defaulted = await variant('@default', undefined);
  assert.equal(defaulted.metrics.delivered, 1);
  assert.equal(responder(defaulted).data.builtin, true);
  assert.equal(responder(defaulted).data.action, 'reply');
  const off = await variant('@off', null);
  assert.equal(off.metrics.lost, 1);
  assert.equal(off.events.find(e => e.kind === 'PROTOCOL' && e.data.role === 'responder').data.programId, null);
  console.log('M03 / M04 / M11 · 3 帧 154 ms，静默 1500 / 2500 ms，三态与同毫秒回退通过');

  await click('协议库');
  await click('应答端');
  await role('arp-v1');
  const lan = await changeTopology('三主机交换');
  assert.equal(lan.metrics.delivered, 2);
  assert.ok(!lan.events.some(e => e.kind === 'PROTOCOL' && e.nodeId === 'S1' && !e.data.builtin));
  await click('协议库');
  const routed = await changeTopology('双网段直连');
  assert.equal(routed.metrics.delivered, 1);
  assert.equal(routed.events.find(e => e.kind === 'SUBNET').data.nextHop, '192.168.10.1');
  const queries = routed.events.filter(e => e.kind === 'ARP' && e.data.op === 'request' && e.data.outcome === 'sent');
  assert.ok(queries.some(e => e.nodeId === 'PC-A' && e.data.targetIp === '192.168.10.1'));
  assert.ok(queries.some(e => e.nodeId === 'R1' && e.data.targetIp === '192.168.20.10'));
  console.log('M05 · 同一份库直连、交换、跨网段交付 1 / 2 / 1，网关和路由器分段查询通过');

  const broken = structuredClone(original);
  broken.actions = [{ tMs: 25, linkId: broken.links[0].id, up: false }];
  await upload(broken);
  await click('信任并导入');
  const interrupted = await run();
  const cut = interrupted.events.find(e => e.kind === 'LINK' && !e.data.up);
  assert.equal(cut.tMs, 25);
  for (const [seq, qty] of [[cut.seq - 1, 1], [cut.seq, 0], [cut.seq - 1, 1]]) {
    await seek(seq);
    assert.equal(await page.locator('#surface [data-frame]').count(), qty);
    assert.deepEqual(await counters(ctx), ['1', '0', '0']);
  }
  console.log('M11 · 25 ms 断开两主机链路，在途帧立即消失，回退后恢复');

  // M06: preserve legacy bindings, select global programs, then prove both paths.
  await open('campus');
  const baseline = await run();
  await click('协议库');
  await click('交换转发');
  await click('启用模板');
  await click('应用到全局');
  await click('RIP');
  await click('接收');
  await click('启用模板');
  await click('应用到全局');
  await review();
  const checkGlobal = r => {
    const switches = r.events.filter(e => e.kind === 'SWITCH');
    const updates = r.events.filter(e => e.kind === 'RIP_RX').flatMap(e => e.data.entries);
    assert.ok(switches.length && switches.every(e => e.data.programId === 'std-bridge'));
    assert.ok(updates.length && updates.every(e => e.programId === 'std-rip-receive'));
    const callbacks = r.events.filter(e => e.kind === 'PROTOCOL');
    assert.ok(callbacks.length && callbacks.every(e => e.data.builtin));
    assert.equal(r.metrics.delivered, 28);
  };
  const global = await run();
  checkGlobal(global);
  const selected = await backup();
  await seek(global.events.find(e => e.kind === 'RIP_RX').seq);
  assert.match(await page.locator('.decision').textContent(), /std-rip-receive/);
  await seek(global.events.find(e => e.kind === 'SWITCH').seq);
  assert.match(await page.locator('.decision').textContent(), /std-bridge/);
  await click('协议库');
  await click('交换转发');
  await role('@default');
  await click('RIP');
  await click('接收');
  await role('@default');
  await review();
  const recovered = await run();
  assert.deepEqual(recovered.events, baseline.events);
  await backup();
  for (const node of selected.nodes) delete node.bindings;
  delete selected.programs;
  await upload(selected);
  await click('信任并导入');
  const only = await run();
  checkGlobal(only);
  assert.deepEqual(only.events, global.events);
  console.log('M06 · 全局优先、撤回恢复、无单机绑定运行通过，旧工程全事件一致');

  await open('programmable');
  const submitted = requests(ctx).length;
  await click('已信任');
  const sourceRows = page.locator('#modal details.source');
  assert.equal(await sourceRows.count(), 9);
  const reviewText = await page.locator('#modal .modal-body').textContent();
  for (const p of standard.programs) {
    assert.ok(reviewText.includes(p.id));
    assert.ok(reviewText.includes(p.source));
  }
  for (const [protocol, roles] of Object.entries(standard.roles)) {
    for (const [key, id] of Object.entries(roles)) {
      assert.ok(reviewText.includes(titles[protocol] + ' · ' + roleNames[key] + ' → ' + id));
    }
  }
  await page.locator('#toast.show').waitFor({ state: 'hidden', timeout: 8000 });
  await page.mouse.move(0, 0);
  await shot('lab-review');
  await click('确认信任源码');
  assert.equal(requests(ctx).length, submitted);
  const r = await run();
  evidence['lab-review'] = { runId: requests(ctx).at(-1).runId, versions: 9, roles: 16 };
  assert.deepEqual([r.metrics.sent, r.metrics.delivered, r.metrics.lost], [5, 3, 2]);
  assert.deepEqual(r.metrics.packets.map(p => [p.flowId, p.sentMs, p.doneMs, p.fragments, p.reason]), [
    ['normal', 250, 921, 0, null], ['ttl', 2500, 14500, 0, 'ttl_expired'],
    ['split', 7000, 7500, 3, null], ['df', 8500, 14500, 0, 'df_mtu'], ['restored', 12000, 12263, 0, null],
  ]);
  const directPath = ['PC-A', 'S1', 'R1', 'R4', 'S2', 'PC-B'];
  assert.deepEqual(r.metrics.packets[0].path, directPath);
  assert.deepEqual(r.metrics.packets[4].path, directPath);
  assert.deepEqual(r.metrics.packets[2].path, ['PC-A', 'S1', 'R1', 'R2', 'R3', 'R4', 'S2', 'PC-B']);
  assert.deepEqual(r.events.filter(e => e.kind === 'ICMP' && e.data.phase === 'received').map(e =>
    [e.nodeId, e.tMs, e.data.type, e.data.code, e.data.mtu]), [['PC-A', 2706, 11, 0, null], ['PC-A', 8879, 3, 4, 620]]);
  const decisions = r.events.filter(e => e.kind === 'PROTOCOL');
  for (const { case: c } of cases.filter(c => standard.roles[c.case.protocol]?.[c.case.role])) {
    const match = decisions.find(e => e.data.protocol === c.protocol && e.data.role === c.role && e.data.callback === c.callback);
    if (!match) {
      assert.ok(c.protocol === 'bridge' && count(r, 'SWITCH') || c.protocol === 'rip' && c.role === 'receive' && count(r, 'RIP_RX'));
      continue;
    }
    await seek(match.seq);
    assert.equal(await page.locator('.decision').getAttribute('data-seq'), String(match.seq));
    assert.equal(await page.locator('[data-output=action]').textContent(), match.data.action);
    assert.equal(await page.locator('[data-output=reason]').textContent(), match.data.reason);
  }
  const split = r.events.find(e => e.kind === 'SPLIT');
  assert.ok(split);
  assert.deepEqual([split.nodeId, split.tMs, ...split.data.headersOut.map(h => h.len)], ['R2', 7224, 620, 620, 300]);
  assert.deepEqual(r.events.filter(e => e.kind === 'REASSEMBLED').map(e => [e.nodeId, e.tMs]), [['PC-B', 7500]]);
  assert.equal(r.events.filter(e => e.kind === 'DELIVER' && e.traceId === split.traceId).length, 1);
  const changes = r.events.filter(e => e.kind === 'ROUTE' && e.nodeId === 'R1' &&
    e.data.prefix === '192.168.20.0/24' && e.data.before?.metric !== e.data.after?.metric);
  const display = page.locator('#protocol');
  await click('协议详情');
  const prefix = [2];
  for (const step of changes) {
    await seek(step.seq);
    prefix.push(step.data.after.metric);
    assert.deepEqual(await display.locator('[data-hop]').evaluateAll(els => els.map(n => Number(n.dataset.hop))), prefix);
  }
  assert.deepEqual(prefix, [2, 16, 4, 2]);
  assert.match(await display.locator('.route-trend').innerText(), /1053 ms/);
  await cleanShot('lab-route');
  await seek(changes[0].seq);
  assert.equal(await display.locator('[data-hop]').count(), 2);
  assert.doesNotMatch(await display.locator('.route-trend').innerText(), /1053 ms|恢复/);
  for (const [kind, check, predicate = () => true] of [
    ['TX', /转义开销/, e => e.data.medium === 'ppp'], ['SUBNET', /11111111/],
    ['SWITCH', /MAC 表变化/], ['ICMP', /回送路径/, e => e.data.phase === 'received'],
    ['ARP', /204/, e => e.data.op === 'reply' && e.data.outcome === 'learned'],
  ]) {
    await seek(r.events.find(e => e.kind === kind && predicate(e)).seq);
    assert.match(await display.innerText(), check);
  }
  await click('网络工作台');
  await atEnd();
  await click('逐包记录');
  assert.equal(await page.locator('[data-latency]').count(), r.metrics.delivered);
  assert.deepEqual(await page.locator('[data-latency]').evaluateAll(els => els.map(n => Number(n.dataset.latency))),
    [671, 500, 263]);
  assert.equal(await page.locator('#modal tbody tr').count(), 5);
  await cleanShot('lab-packets');
  await click('关闭窗口');
  await seek(split.seq);
  await click('数据报');
  await cleanShot('lab-campus');
  await click('协议详情');
  await click('收起详情');
  await cleanShot('lab-campus-fields');
  await click('展开详情');
  await click('网络工作台');
  await click('协议决策');
  await click('协议库');
  assert.deepEqual(await library(), standard);
  for (const { case: c, result } of cases.filter(c => standard.roles[c.case.protocol]?.[c.case.role])) {
    await click(titles[c.protocol]);
    await click(roleNames[c.role]);
    await label('测试回调').selectOption(c.callback);
    const actual = await trial();
    assert.deepEqual(requests(ctx).at(-1).payload.case, c);
    const { reason: expectedReason, ...output } = result;
    const { reason, ...returned } = actual.result;
    assert.ok(expectedReason.trim() && reason.trim());
    assert.deepEqual(returned, output, c.protocol + '.' + c.callback);
    if (c.protocol === 'ipv4' && c.role === 'forward') {
      const header = await page.locator('.trial-result [data-input=header]').textContent();
      assert.match(header, /源 IP.*目的 IP/s);
      assert.doesNotMatch(header, /MAC/);
      await page.mouse.move(0, 0);
      await shot('lab-ipv4');
      evidence['lab-ipv4'] = { runId: requests(ctx).at(-1).runId, callback: c.callback, action: actual.result.action };
    }
  }
  await click('网络工作台');
  assert.equal(await events(), String(split.seq));
  for (const wh of [[1024, 768], [933, 889], [390, 844], [1440, 900]]) await resize(...wh);
  const report = { evidence, packets: r.metrics.packets, runs: messages.filter(m => m.type === 'run.completed').map(({ runId, payload: p }) =>
    ({ runId, events: p.events.length, delivered: p.metrics.delivered, lost: p.metrics.lost,
      TX: count(p, 'TX'), RX: count(p, 'RX'), DELIVER: count(p, 'DELIVER') })),
  trials: messages.filter(m => m.type === 'protocol.completed').map(({ runId, payload: p }) =>
    ({ runId, programId: p.programId, role: p.protocol + '.' + p.role, callback: p.callback, action: p.result?.action })) };
  await writeFile(join(root, 'studio/build/screenshots/library.json'), JSON.stringify(report, null, 2) + '\n');
  console.log('M11 · 全协议整网 5 份原报，17 个真实独立回调，原回放位置保持不变');
}

async function failures(ctx, live, trial, review) {
  const { page, messages, click, btn, label, wait, upload, events } = ctx;
  const { run, until, seek } = live;
  await page.addInitScript(() => {
    const Socket = window.WebSocket;
    window.WebSocket = class extends Socket {
      constructor(...args) {
        super(...args);
        window.addEventListener('end-test-socket', () => this.close(), { once: true });
      }
    };
  });
  const before = messages.length;
  await page.reload();
  await until(() => messages.slice(before).some(m => m.type === 'session.ready'));
  const project = structuredClone(samples.arp.project);
  project.protocols.programs.push({ id: 'inactive', name: '未选版本', revision: 1, protocol: 'arp',
    source: 'raise RuntimeError("inactive library version")\n' });
  await upload(project);
  await click('仅导入草稿');
  await review();
  assert.equal(requests(ctx).length, 0);
  const baseline = await run();
  await seek(6);
  await click('协议库');
  const code = async body => {
    const count = requests(ctx).length;
    await click('复制编辑');
    await wait('#modal .cm-content');
    await page.locator('.cm-content').press('Control+a');
    await page.keyboard.insertText('class Program:\n    def on_resolve(self, *args):\n        ' + body + '\n');
    await click('保存新版本');
    await click('应用到全局');
    await btn('待审阅').waitFor();
    await review();
    assert.equal(requests(ctx).length, count);
  };
  for (const [body, expected] of [['return (]', 'PROGRAM_SYNTAX'], ['raise ValueError("test")', 'PROGRAM_RUNTIME'],
    ['return dict(action="bad", reason="demo")', 'BAD_DECISION']]) {
    await code(body);
    const error = await trial('run.error');
    assert.equal(error.code, expected);
    // A validation failure points to the callback definition, not its return statement.
    const line = expected === 'BAD_DECISION' ? 2 : 3;
    assert.equal(error.line, line);
    assert.match(error.path, /^\/protocols\/programs\/\d+\/source$/);
    assert.equal(error.programId, await label('角色版本').inputValue());
    await wait('#modal .cm-content');
    assert.ok((await page.locator('#modal .notice').innerText()).includes('第 ' + line + ' 行'));
    assert.equal((await page.locator('.cm-lineNumbers .cm-activeLineGutter').textContent()).trim(), String(line));
    await click('取消');
    assert.equal(await events(), '6');
  }
  const networkError = await run('run.error');
  assert.equal(networkError.code, 'BAD_DECISION');
  assert.equal(networkError.nodeId, 'H1');
  await wait('#modal .cm-content');
  await click('取消');
  await code('import time\n        time.sleep(18)');
  await trial('run.cancelled', true);
  assert.equal(await events(), '6');
  const index = messages.length;
  await click('试运行');
  await until(() => messages.slice(index).some(m => m.type === 'run.accepted'));
  await page.evaluate(() => window.dispatchEvent(new Event('end-test-socket')));
  await page.locator('.notice-bar.error').getByText(/状态未知/).waitFor();
  assert.ok(await btn('试运行').isDisabled());
  assert.equal(await btn('运行').count(), 0);
  const n = requests(ctx).length;
  await until(() => page.evaluate(async () => (await (await fetch('/api/v1/health')).json()).status === 'ready'));
  await until(() => messages.slice(index).some(m => m.type === 'session.ready'), 18000);
  await page.getByText('支持整网运行', { exact: true }).waitFor();
  assert.equal(requests(ctx).length, n);
  assert.equal(await events(), '6');
  assert.equal((await trial('run.error')).code, 'TIMEOUT');
  assert.equal(await events(), '6');
  assert.equal(await page.locator('.trial-result').count(), 0);
  await label('角色版本').selectOption('arp-v1');
  await click('应用到全局');
  await review();
  assert.equal((await trial()).result.action, 'request');
  const restored = await run();
  assert.deepEqual(restored.events, baseline.events);
  console.log('M02 / M12 · 未选源码未执行，语法、运行时、非法输出、取消、断开重连、超时和恢复通过');
}
