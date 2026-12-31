import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(join(root, 'studio/package.json'));
const { chromium } = require('playwright-core');
export const example = async name => JSON.parse(await readFile(join(root, 'contracts/v1/examples', name + '.json'), 'utf8'));

// Ask the real service to expand an exported plan when testing its effective
// settings. Raw file tests still compare the complete, unmodified documents.
export async function preparedProject(page, file, id) {
  if (file.format === 'python-lab') return file;
  const request = file.request ?? { snapshot: file, planId: id || file.plans[0]?.id };
  assert.equal(request.snapshot.format, 'netlab-snapshot');
  const response = await page.request.post(new URL('/api/v2/prepare', page.url()).href, { data: request });
  assert.ok(response.ok(), (await response.text()).slice(0, 320));
  return (await response.json()).project;
}

export async function withBrowser(url, test, isolatedPort = null) {
  const channel = process.env.STUDIO_BROWSER || 'msedge';
  // Only this test browser connects to the isolated socket. Keep the real page origin.
  const args = isolatedPort ? ['--host-resolver-rules=MAP 127.0.0.1:8792 127.0.0.1:' + isolatedPort] : [];
  const browser = await chromium.launch({ channel, headless: true, args });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const errors = [], requests = [], messages = [];
  page.setDefaultTimeout(6000);
  page.on('pageerror', error => { errors.push(error.message); console.error(error); });
  page.on('request', req => requests.push(req.url()));
  page.on('websocket', ws => {
    requests.push(ws.url());
    ws.on('framesent', ({ payload }) => {
      const obj = JSON.parse(payload);
      if (obj.type !== 'session.open') messages.push(obj);
    });
    ws.on('framereceived', ({ payload }) => messages.push(JSON.parse(payload)));
  });
  const btn = name => page.getByRole('button', { name, exact: true });
  const click = name => btn(name).click();
  const label = name => page.getByLabel(name, { exact: true });
  const text = name => page.getByText(name, { exact: true });
  const shot = async name => {
    await page.screenshot({ path: join(root, 'studio/build/screenshots', name + '.png'), animations: 'disabled' });
    if (name === 'failure') return;
    const colors = await page.evaluate(() => {
      const selector = ':is(#surface,.signal,.trend,.meter-detail,.meter-list,.meter nav,.io-pair,.frame-timing,' +
        '.trial-result,.step-result,.comparison,.contrast-values,.track,.readout,.event-row,.pieces,.ip-grid,' +
        '.school .lesson-content,.school svg)';
      const colored = new Set();
      for (const el of document.querySelectorAll(selector + ', ' + selector + ' *')) {
        if (!el.getClientRects().length || el.closest('.danger')) continue;
        const s = getComputedStyle(el);
        for (const k of ['color','fill','stroke','backgroundColor','backgroundImage','borderTopColor','boxShadow']) {
          for (const [,r,g,b] of s[k].matchAll(/rgba?\((\d+), (\d+), (\d+)/g)) {
            // Charts stay neutral. The lessons use red for faults and pale cyan for network bits.
            if (el.closest('.school')) {
              const rgb = [r,g,b].join(',');
              if (rgb === '186,48,33' || (rgb === '204,238,241' && el.matches('.cl-binary .network'))) continue;
            }
            if (r !== g || g !== b) colored.add([el.tagName, el.getAttribute('class'), k, s[k]].join(' '));
          }
        }
      }
      return [...colored].slice(0,6);
    });
    assert.deepEqual(colors, [], name + ' 图表出现未约定的颜色 ' + colors.join('，'));
  };
  const fill = async (name, value) => {
    await label(name).fill(String(value));
    await label(name).press('Tab');
  };
  const save = async (button = '保存网络快照') => {
    if (['保存网络拓扑', '保存网络快照'].includes(button) && !await btn(button).isVisible()) await click('保存');
    const download = page.waitForEvent('download');
    await click(button);
    return readFile(await (await download).path(), 'utf8');
  };
  const upload = async (obj, name = 'lab.project.json') => {
    await page.locator('#file').setInputFiles({ name,
      mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(obj)) });
  };
  const wait = async selector => page.locator(selector).first().waitFor({ state: 'visible' });
  const events = async () => await label('事件序号').count()
    ? label('事件序号').inputValue() : page.locator('.notice-bar [data-cursor]').getAttribute('data-cursor');
  const nodes = () => page.locator('[data-node]').count();
  const links = () => page.locator('[data-link]').count();
  const resize = async (width, height) => {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const overflow = await page.evaluate(() => [...document.querySelectorAll(
      '#app, .topbar, .workspace-heading, .player, .work, .dock-bar, .timeline, .commands, .tabs, .modal-body,' +
      '.lab-body, .lab-code, .lab-heading, .role-controls, .trial-pane, .source-meta, .trial-action',
    )].filter(el => el.scrollWidth > el.clientWidth + 2).map(el => [el.className, el.scrollWidth - el.clientWidth]));
    assert.deepEqual(overflow, [], '横向溢出 ' + width + 'px · ' + JSON.stringify(overflow));
  };
  const context = { page, btn, click, label, text, shot, fill, save, upload, wait, events, nodes, links, resize, messages };
  try {
    const response = await page.goto(url, { timeout: 30000 });
    if (isolatedPort) assert.equal((await response.serverAddr())?.port, isolatedPort, '未连接到隔离测试服务');
    await wait('#surface');
    await test(context);
    assert.deepEqual(errors, []);
    const origin = new URL(url).origin;
    assert.deepEqual(requests.filter(uri => /^(https?|wss?):/.test(uri) &&
      new URL(uri.replace(/^ws:/, 'http:')).origin !== origin), []);
    console.log(channel + ' ' + browser.version() + ' · 页面无脚本异常或外部请求');
  } catch (err) {
    await shot('failure').catch(() => {});
    throw err;
  } finally {
    // Let the browser close loopback sockets before shutting down its process.
    page.once('dialog', dialog => dialog.type() === 'beforeunload' ? dialog.accept() : dialog.dismiss());
    await page.goto('about:blank', { timeout: 2500 }).catch(() => {});
    await page.context().close();
    await browser.close();
  }
}

export async function buildNetwork(ctx) {
  const { page, click, fill, label, nodes, links, text, btn } = ctx;
  assert.equal(await nodes(), 0);
  await click('批量添加');
  await fill('主机数量', 33);
  await click('放入画布');
  assert.match(await page.locator('#batch-error').innerText(), /32 台/);
  assert.equal(await nodes(), 0);
  await fill('主机数量', 4);
  await fill('交换机数量', 2);
  await click('放入画布');
  assert.equal(await nodes(), 6);
  assert.equal(await links(), 0);
  for (let i = 1; i <= 4; i++) {
    await click('主机 H' + i);
    await fill('IPv4 地址', '192.168.30.' + i);
    await fill('前缀长度', 24);
  }
  await click('连接设备 (C)');
  const wire = async (node, other, firstPort, lastPort) => {
    await click(node);
    if (firstPort && await page.locator('#modal[open]').count()) {
      await page.locator('.port-options button').filter({ hasText: firstPort }).click();
    }
    await click(other);
    if (lastPort && await page.locator('#modal[open]').count()) {
      await page.locator('.port-options button').filter({ hasText: lastPort }).click();
    }
  };
  for (let i = 1; i <= 4; i++) {
    await wire('主机 H' + i, i <= 2 ? '交换机 S1' : '交换机 S2', '', i % 2 ? 'p1' : 'p2');
    assert.equal(await links(), i);
    assert.equal(await page.locator('#surface.tool-cable').count(), 1);
  }
  await wire('交换机 S1', '交换机 S2', 'p3', 'p3');
  assert.equal(await links(), 5);
  await click('选择 (V)');
  await click('交换机 S1');
  await click('p3');
  await click('删除端口 p3');
  await text('确认删除').click();
  assert.equal(await links(), 4);
  await click('撤销 (Ctrl+Z)');
  assert.equal(await links(), 5);
  await click('交换机 S2');
  await click('p2');
  await btn('→ H4 · eth0').click();
  await click('移除链路');
  await click('确认删除');
  await click('连接设备 (C)');
  await wire('主机 H4', '交换机 S2', '', 'p4');
  await click('标签');
  assert.equal(await page.locator('#surface.tool-pick').count(), 1);
  await click('标签');
  assert.equal(await links(), 5);
  await click('实验编排');
  await click('选择实验目标');
  await label('最高层').selectOption('transport');
  await label('测试目标').selectOption('udp');
  await click('推荐组合');
  await click('应用目标');
  await click('添加 UDP 任务');
  assert.equal(await label('目标主机').inputValue(), 'H4');
  const input = JSON.parse(await ctx.save());
  const project = input.format === 'netlab-snapshot' ? input.project : input;
  assert.equal(project.nodes.length, 6);
  assert.equal(project.links.length, 5);
  assert.equal(project.links.at(-1).b.portId, 'p4');
  assert.deepEqual(project.nodes.slice(0, 4).map(n => n.ports[0].ip), [1, 2, 3, 4].map(i => '192.168.30.' + i));
  await click('新建工程');
  assert.equal(await nodes(), 0);
  await ctx.upload(input);
  await click('仅导入草稿');
  assert.deepEqual(JSON.parse(await ctx.save()), input);
  console.log('空白建网、预算、端口删除与撤销、改线、保存和重开通过');
  return input;
}

export async function buildLan(ctx) {
  const { page, click, fill, label, nodes, links, save } = ctx;
  await click('新建工程');
  assert.equal(await nodes(), 0);
  await click('批量添加');
  await fill('主机数量', 3);
  await fill('交换机数量', 1);
  await click('放入画布');
  for (const [i, name] of ['A', 'B', 'C'].entries()) {
    await click('主机 H' + (i + 1));
    await click('修改设备编号');
    await fill('设备编号', name);
    await click('确定');
    await fill('IPv4 地址', '192.168.1.' + (i + 1) * 10);
    await fill('前缀长度', 24);
    await click('连接设备 (C)');
    await click('主机 ' + name);
    await click('交换机 S1');
    await page.locator('.port-options button').filter({ hasText: 'p' + (i + 1) }).click();
    await click('选择 (V)');
  }
  assert.equal(await links(), 3);
  await click('实验编排');
  await click('选择实验目标');
  await label('最高层').selectOption('transport');
  await label('测试目标').selectOption('udp');
  await click('推荐组合');
  await click('应用目标');
  await click('添加 UDP 任务');
  await label('源主机').selectOption('B');
  await label('目标主机').selectOption('A');
  await fill('间隔 (ms)', 1000);
  await click('添加 UDP 任务');
  await label('目标主机').last().selectOption('B');
  for (const [name, value] of [['间隔 (ms)', '1000'], ['起点 (ms)', '1250']]) {
    const field = label(name).last();
    await field.fill(value);
    await field.press('Tab');
  }
  const file = JSON.parse(await save());
  const plan = file.format === 'netlab-snapshot' ? file.plans[0] : file;
  assert.deepEqual(plan.flows.map(f => [f.source, f.target, f.startMs]), [['B', 'A', 250], ['A', 'B', 1250]]);
  console.log('从空白手搭三主机，改名、配址和双向发包通过');
}
