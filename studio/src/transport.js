import { checkEligibility } from './release.js';
import { bytes, checkDraft, checkLibrary, checkMessage, envelope, Issue, limits, parseJSON } from './contract.js';
import { problems } from './project.js';
import { Replay } from './replay.js';
import { verifySources } from './capture.js';
import { checkExperiment, verifySteps } from './experiment.js';
import { checkTrialSteps, validSamples } from './extension-model.js';
import { catalog, checkTrial, isResult, roleEntries, selectedId } from './library.js';

export function serviceOrigin(origin) {
  const match = /^http:\/\/127\.0\.0\.1:([1-9]\d{3,4})$/.exec(origin);
  return match && +match[1] >= 1024 && +match[1] <= 65535 ? origin : null;
}

export const SERVICE = typeof location === 'undefined' ? 'http://127.0.0.1:8792' : serviceOrigin(location.origin);

async function request(url, init, fetcher = fetch) {
  if (!SERVICE) throw new Issue('请从本机服务同源页面打开工作台');
  const response = await fetcher(url, {
    mode: 'same-origin', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(6000), ...init,
  });
  if (!response.ok) {
    const detail = (await response.json().catch(() => null))?.detail;
    throw new Issue(detail?.message || (typeof detail === 'string' ? detail : '本机服务暂不可用'),
      detail?.path || '', detail?.nodeId);
  }
  return response;
}

// Same-origin preflight and evidence endpoints. Never retry a run through a
// different version. Only a user action submits the resulting v1 WS project.
export async function workspaceAPI(path, body, signal) {
  const timeout = AbortSignal.timeout(30000);
  const options = { signal: signal ? AbortSignal.any([signal, timeout]) : timeout };
  if (body !== undefined) Object.assign(options, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const response = await request('/api/v2/' + path, options);
  return parseJSON(await response.text(), limits.maxResultBytes + 4 * limits.maxInputBytes);
}

export async function previewPlan(project) {
  const response = await request('/api/v1/plan', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(project),
  });
  return response.json();
}

export async function studyRequest(action, body, signal) {
  const response = await request('/api/v1/study/' + action, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]), body: JSON.stringify(body),
  });
  return response.json();
}

export async function studyExamples(id) {
  const response = await request('/api/v1/studies' + (id ? '/' + encodeURIComponent(id) : ''));
  return parseJSON(await response.text());
}

export async function challengeRequest(id, project, signal) {
  if (id !== undefined && !/^[a-z][a-z0-9_-]*$/i.test(id)) throw new Issue('挑战编号无效');
  const path = '/api/v1/challenges' + (id ? '/' + id : '');
  const response = project ? await request(path + '/check', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
    body: JSON.stringify({ project }),
  }) : await request(path);
  return parseJSON(await response.text(), limits.maxInputBytes + 65536);
}

function previewOptions(signal) {
  return signal ? { signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]) } : {};
}

export async function scenarioList() {
  const data = await (await request('/api/v1/scenarios')).json();
  if (data.v !== 1 || !Array.isArray(data.scenarios)) throw new Issue('网络快照列表版本不兼容');
  return data.scenarios.filter(item => typeof item?.file === 'string' && typeof item.url === 'string');
}

export async function readScenario(url, signal) {
  if (!SERVICE) throw new Issue('请从本机服务页面打开网络快照');
  const path = new URL(url, SERVICE);
  if (path.origin !== SERVICE || !path.pathname.startsWith('/api/v1/scenarios/')) throw new Issue('网络快照地址无效');
  const response = await request(path.pathname, previewOptions(signal));
  return checkDraft(parseJSON(await response.text()));
}

export async function experimentList() {
  const data = await (await request('/api/v1/experiments')).json();
  if (data.v !== 1 || !Array.isArray(data.experiments)) throw new Issue('多步测试目录版本不兼容');
  return data.experiments.filter(item => typeof item?.name === 'string' && /^[a-z][a-z0-9_-]*$/i.test(item.id) &&
    item.url === '/api/v1/experiments/' + item.id);
}

export async function readExperiment(id) {
  const response = await request('/api/v1/experiments/' + encodeURIComponent(id));
  return checkExperiment(parseJSON(await response.text()));
}

export async function extractExperiment(run, { seq, entry }) {
  if (run.unverified || seq > run.state.seq) throw new Issue('请选择已核验且游标可见的调用');
  const response = await request('/api/v1/extract', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(20000),
    body: JSON.stringify({ project: run.project, message: run.message, seq, entry, part: 'experiment' }),
  });
  return checkExperiment(parseJSON(await response.text()));
}

export class Session {
  constructor(notify, fetcher = fetch, open = url => new WebSocket(url)) {
    this.notify = notify;
    this.fetch = fetcher;
    this.open = open;
    this.generation = 0;
    this.budget = limits;
    this.status = 'offline';
    this.active = null;
    this.build = '';
  }

  async connect() {
    if (!SERVICE || this.status !== 'offline') return;
    const generation = ++this.generation;
    const present = () => this.generation === generation;
    this.status = 'connecting';
    this.catalogRequest = null;
    this.workspace = this.directory = this.standard = this.protocolIssue = null;
    this.notify('connecting');
    const get = async name => (await request('/api/v1/' + name, {}, this.fetch)).json();
    try {
      const [health, catalog] = await Promise.all([get('health'), get('catalog')]);
      if (health.v !== 1 || !['ready', 'busy'].includes(health.status)) throw new Issue('本机服务版本不兼容');
      this.catalog = catalog;
      const { token } = await get('session');
      if (!present()) return;
      if (!token || typeof token !== 'string') throw new Issue('本机会话未就绪');
      const socket = this.socket = this.open(SERVICE.replace(/^http:/, 'ws:') + '/api/v1/ws');
      this.timer = setTimeout(() => this.disconnect('本机服务握手超时'), 6000);
      socket.onopen = () => {
        if (present()) this.send(envelope('session.open', null, { token }));
      };
      socket.onclose = socket.onerror = () => { if (present()) this.disconnect('本机服务已断开'); };
      socket.onmessage = async event => {
        if (!present()) return;
        try {
          if (typeof event.data !== 'string') throw new Issue('需要文本消息');
          const message = parseJSON(event.data, this.budget.maxResultBytes);
          const active = this.active;
          if (active?.type === 'run.start' && active.runId === message?.runId &&
              message.type === 'run.completed' && message.payload?.sourceDigests) {
            await verifySources(active.project, message.payload);
            if (!present() || this.active !== active) return;
          }
          this.receive(message);
        } catch (error) {
          if (present()) this.disconnect(error.message);
        }
      };
    } catch (error) {
      if (present()) this.disconnect(error instanceof Issue ? error.message : '未连接本机服务');
    }
  }

  capabilities() {
    // Share an in-flight lookup. A transient failure should not lock this
    // connection into legacy mode for every subsequent open or save.
    if (!this.catalogRequest) {
      const pending = this.fetchCapabilities().finally(() => {
        if (this.catalogRequest === pending && !this.workspace) this.catalogRequest = null;
      });
      this.catalogRequest = pending;
    }
    return this.catalogRequest;
  }

  async fetchCapabilities() {
    const generation = this.generation;
    try {
      const catalog = await workspaceAPI('catalog');
      if (generation !== this.generation || this.status !== 'ready' || catalog.version !== 2 ||
          !Array.isArray(catalog.parameters) || !catalog.limits) return;
      this.workspace = catalog;
      this.notify('directory');
    } catch { /* Older servers still support v1 editing and execution. */ }
  }

  async discover() {
    const generation = this.generation;
    this.directory = this.standard = this.protocolIssue = null;
    const get = async key => parseJSON(await (await request('/api/v1/protocols' + key, {}, this.fetch)).text());
    try {
      const dir = await get('');
      if (dir.v !== catalog.v || !Array.isArray(dir.coreRoles) || !dir.protocols) throw new Issue('协议目录不兼容');
      for (const [name, roles] of Object.entries(catalog.protocols)) {
        for (const [role, hooks] of Object.entries(roles)) {
          const remote = dir.protocols[name]?.[role];
          if (!Array.isArray(remote) || hooks.some((s, i) =>
            ['callback', 'inputs', 'outputs', 'optional', 'actions'].some(k =>
              JSON.stringify(remote[i]?.[k]) !== JSON.stringify(s[k])))) throw new Issue('回调目录与工作台版本不同');
        }
      }
      const library = await get('/standard').then(data => checkLibrary(data)).catch(() => null);
      if (generation !== this.generation) return;
      this.directory = dir;
      this.standard = library;
    } catch (e) {
      if (generation !== this.generation) return;
      this.protocolIssue = e instanceof Issue ? e.message : '服务未提供协议目录';
    }
    this.notify('directory');
  }

  get trials() { return this.status === 'ready' && this.build !== 'd1-synthetic' && !!this.directory; }

  supports(protocol, role) {
    if (!this.trials) return false;
    return this.directory.coreRoles.includes(protocol + '.' + role) ||
      (this.build === 'protocols-v1' && (selectedId(this.standard, protocol, role) !== undefined ||
        ['line', 'dns'].includes(protocol) && !!this.directory.protocols[protocol]?.[role]));
  }

  disconnect(message) {
    const active = this.active;
    this.generation++;
    clearTimeout(this.timer);
    this.status = 'offline';
    this.active = null;
    this.socket?.close();
    this.socket = null;
    this.notify('offline', { message: active ? '本轮状态未知 · ' + message : message, active });
  }

  send(message) {
    try {
      this.socket.send(JSON.stringify(message));
    } catch {
      this.disconnect('消息未能发出');
    }
  }

  requireReady(trusted) {
    if (this.status !== 'ready' || this.active) throw new Issue('本机服务未就绪或已有运行中的实验');
    if (trusted !== true) throw new Issue('请先审阅并信任本轮源码');
  }

  start(project, trusted) {
    this.requireReady(trusted);
    checkDraft(project);
    const [issue] = problems(project, this.budget);
    if (issue) throw issue;
    for (const [i, node] of project.nodes.entries()) {
      for (const { protocol, role } of roleEntries(node.protocolRoles)) {
        if (!this.supports(protocol, role)) throw new Issue('本机服务未确认支持该设备角色',
          `/nodes/${i}/protocolRoles/${protocol}/${role}`, node.id);
      }
    }
    if (project.protocols) {
      if (!this.trials) throw new Issue('当前服务未提供兼容的协议目录，请连接新版服务');
      for (const { protocol, role } of roleEntries(project.protocols.roles)) {
        if (!this.supports(protocol, role)) throw new Issue('当前栈未确认支持 ' + protocol + '.' + role,
          `/protocols/roles/${protocol}/${role}`);
      }
    }
    this.submit('run.start', { project, trusted: true });
  }

  trial(protocols, test, trusted) {
    this.requireReady(trusted);
    if (!this.trials) throw new Issue('当前服务不支持独立试运行');
    checkTrial(protocols, test);
    this.submit('protocol.test', { protocols, case: test, trusted: true });
  }

  extension(payload, trusted) {
    this.requireReady(trusted);
    if (!this.trials) throw new Issue('当前服务不支持单项试验');
    this.submit('extension.test', { ...payload, trusted: true });
  }

  chain(experiment, trusted) {
    this.requireReady(trusted);
    if (!this.trials) throw new Issue('需要连接支持多步测试的服务');
    this.submit('protocol.chain', { experiment: checkExperiment(experiment), trusted: true });
  }

  submit(type, payload) {
    checkEligibility(payload.project ?? payload.experiment ?? payload);
    const runId = crypto.randomUUID();
    const frozen = structuredClone(payload);
    const frame = envelope(type, runId, frozen);
    if (bytes(JSON.stringify(frame)) > this.budget.maxInputBytes) throw new Issue('提交消息超过服务上限');
    checkMessage(frame);
    this.active = { runId, ...frozen, type, phase: 'waiting', warnings: [] };
    this.timer = setTimeout(() => this.disconnect('响应超时，请重新连接'), this.budget.timeoutMs + 12000);
    this.send(frame);
    if (this.active) this.notify('waiting');
  }

  cancel() {
    if (!this.active || this.active.phase === 'cancelling') return;
    this.active.phase = 'cancelling';
    this.send(envelope('run.cancel', this.active.runId, {}));
    if (this.active) this.notify('cancelling');
  }

  receive(msg) {
    if (this.status === 'connecting') {
      checkMessage(msg);
      if (msg.type !== 'session.ready') throw new Issue('会话握手失败');
      clearTimeout(this.timer);
      this.status = 'ready';
      this.build = msg.payload.build;
      this.budget = msg.payload.limits;
      this.notify('ready');
      return;
    }
    const active = this.active;
    if (!active || msg?.runId !== active.runId) return;
    if (msg.type === 'run.accepted') {
      checkMessage(msg);
      if (active.phase === 'waiting') active.phase = 'computing';
      active.warnings = msg.payload.warnings;
      this.notify(active.phase);
      return;
    }
    const completed = { 'protocol.test': 'protocol.completed', 'protocol.chain': 'protocol.chain.completed',
      'extension.test': 'extension.completed', 'run.start': 'run.completed' }[active.type];
    if (![completed, 'run.error', 'run.cancelled'].includes(msg.type)) throw new Issue('无效的运行消息');
    // Invalid frames must close this generation, just like invalid JSON.
    let replay;
    if (msg.type === 'run.completed') {
      replay = new Replay(active.project, msg);
      if (active.prepared) {
        if (msg.payload.inputDigest !== active.prepared.inputDigest) throw new Issue('本轮输入和预检摘要不符');
        replay.request = active.prepared.request;
        replay.draftKey = active.prepared.draftKey;
      }
      if (replay.result.build !== this.build) throw new Issue('回放与本次会话版本不一致');
    } else {
      checkMessage(msg);
      if (msg.type === 'extension.completed') {
        checkTrialSteps(active, msg.payload.steps);
      }
      if (msg.type === 'protocol.chain.completed') verifySteps(active.experiment, msg.payload.steps);
      if (msg.type === 'protocol.completed') {
        const { protocol, role } = active.case;
        const id = selectedId(active.protocols, protocol, role);
        if (!validSamples(active.protocols.programs.find(p => p.id === id), msg.payload.observations)) {
          throw new Issue('试运行读数与程序声明不符');
        }
        if (!isResult(active.case, msg.payload, id)) throw new Issue('试运行结果与本次角色、回调或版本不符');
      }
    }
    clearTimeout(this.timer);
    this.active = null;
    if (replay) this.notify('completed', { replay });
    else if (msg.type === 'extension.completed') this.notify('extension-tested', { active, steps: msg.payload.steps });
    else if (msg.type === 'protocol.chain.completed') this.notify('chained', { active, steps: msg.payload.steps });
    else if (msg.type === 'protocol.completed') this.notify('tested', { active, result: msg.payload });
    else if (msg.type === 'run.error') this.notify('error', { error: msg.payload, active });
    else this.notify('cancelled', { active });
  }
}
