import test from 'node:test';
import assert from 'node:assert/strict';
import { checkExperiment, verifySteps } from '../../studio/src/experiment.js';
import { chainDraft, freezeChain, renameStep } from '../../studio/src/chain-draft.js';
import materials from '../../studio/build/materials.json' with { type: 'json' };
import { Session } from '../../studio/src/transport.js';

test('全部实验无损往返，步骤改名同步到嵌套引用，草稿错误定位并保留文本', () => {
  for (const [id, input] of Object.entries(materials.experiments)) {
    const draft = chainDraft(input, id);
    assert.deepEqual(freezeChain(draft), input);
    if (!['ethernet', 'ppp', 'fragments'].includes(id)) continue;
    renameStep(draft, draft.steps[0], 'datagram');
    const changed = freezeChain(draft).steps[1].case.inputs;
    assert.equal(changed.header.len.$from, 'datagram');
    assert.equal(changed.payload.$from, 'datagram');
    draft.steps[1].fields.header.text = '{';
    assert.throws(() => freezeChain(draft), e => e.path === '/steps/1/case/inputs/header');
    assert.equal(draft.steps[1].fields.header.text, '{');
  }
});

test('拒绝未知执行字段、未启用角色、重复步骤与无效引用', () => {
  const fail = change => {
    const input = structuredClone(materials.experiments.ppp);
    change(input, input.steps[1].case.inputs.header.len);
    assert.throws(() => checkExperiment(input));
  };
  fail(e => { e.trusted = true; });
  fail(e => { e.steps[1].id = e.steps[0].id; });
  fail(e => { e.protocols.roles = {}; });
  fail(e => { e.steps[1].expect = { unknown: 1 }; });
  for (const change of [{ $from: 'sendIP' }, { field: 'bad' }, { field: 'action' }, { index: 1 },
    { view: 'other' }, { path: './' }]) fail((_, ref) => Object.assign(ref, change));
  fail(e => { e.steps[1].case.inputs.payload = Array(257).fill({ $from: 'sendUDP', field: 'raw' }); });
});

test('组合独立握手、冻结、取消与迟到消息，拒绝伪造差异或步骤版本', () => {
  const events = [], messages = [];
  const session = new Session((kind, data) => events.push([kind, data]));
  Object.assign(session, { status: 'ready', directory: {}, socket: { send: text => messages.push(JSON.parse(text)) } });
  const input = structuredClone(materials.experiments.arp);
  assert.throws(() => session.chain(input, false));
  session.chain(input, true);
  const { runId, type } = messages[0];
  assert.equal(type, 'protocol.chain');
  session.cancel();
  session.cancel();
  assert.equal(messages.length, 2);
  session.receive({ v: 1, type: 'run.cancelled', runId, payload: { reason: 'cancel' } });
  assert.equal(session.active, null);
  session.chain(input, true);
  input.steps[0].id = 'edited';
  const frozen = session.active.experiment;
  const steps = frozen.steps.map(({ id, case: c, expect }) => ({ id, ...c,
    programId: frozen.protocols.roles[c.protocol][c.role], status: 'completed',
    result: { ...expect, reason: expect.reason ?? 'test' }, differences: [], blockedBy: null, blockedField: null }));
  const terminal = { v: 1, type: 'protocol.chain.completed', runId, payload: { steps } };
  session.receive(terminal);
  assert.ok(session.active);
  session.receive({ ...terminal, runId: session.active.runId });
  assert.equal(events.at(-1)[0], 'chained');
  steps[0].differences.push('reason');
  assert.throws(() => verifySteps(frozen, steps));
  steps[0].programId = 'wrong';
  assert.throws(() => verifySteps(frozen, steps), /程序/);
});
