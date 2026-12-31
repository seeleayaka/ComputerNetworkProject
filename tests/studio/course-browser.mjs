// Complete the lessons through the normal workbench. No network or result is imported.
import assert from 'node:assert/strict';
import { courses, requirements, addressing } from '../../studio/src/course-catalog.js';
import { names } from '../../studio/src/lab-model.js';

async function build(ctx, course) {
  const { page, click, fill, save, label } = ctx;
  const { devices, edges } = requirements(course);
  await click('NetLab 切换模式');
  await click('教学实验');
  await page.locator('.topic').filter({ hasText: course.name }).click();
  for (const button of await page.locator('.lesson-item button').all()) await button.click();
  await click('开始搭建');
  assert.equal(await page.locator('[data-node]').count(), 0);
  if (course.id === 'dual') {
    for (const width of [395, 1440]) {
      await ctx.resize(width, 900);
      const positions = await page.locator('.practice-welcome svg[aria-label] > g').evaluateAll(nodes =>
        nodes.map(n => n.getBoundingClientRect().toJSON()));
      assert.equal(positions.length, 11);
      for (const [i, a] of positions.entries()) for (const b of positions.slice(i+1)) {
        assert.ok(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top);
      }
      if (width === 395) {
        const prompt = await page.locator('.guide-prompt').boundingBox();
        const bar = await page.locator('.practice-bar').boundingBox();
        assert.ok(prompt.y >= bar.y && prompt.y + prompt.height <= bar.y + bar.height);
      }
    }
  }
  await click('批量添加');
  for (const [type, name] of [['host', '主机'], ['switch', '交换机'], ['router', '路由器']]) {
    await fill(name + '数量', devices[type]);
  }
  await click('放入画布');
  if (course.id === 'dual') {
    for (const id of ['R1', 'R7']) {
      await click('路由器 ' + id);
      await page.locator('#inspector button').filter({ hasText: '+ PPP' }).click();
    }
  }
  await click('开始接线');
  for (const edge of edges) {
    for (const id of [edge.from, edge.to]) {
      await page.locator('[data-node="' + id + '"]').click();
      const ports = page.locator('.port-options button');
      if (await ports.count()) await ports.filter({ hasText: edge.medium.toUpperCase() }).first().click();
    }
  }
  await click('选择本课目标');
  assert.equal(await label('测试目标').inputValue(), course.goal);
  if (course.duration) await fill('截止时间 (ms)', course.duration);
  await click('应用目标');
  const network = JSON.parse(await save()).project;
  assert.deepEqual(network.flows, []);
  const links = {};
  for (const edge of edges) {
    const link = network.links.find(l => [edge.from, edge.to].every(id => [l.a, l.b].some(e => e.nodeId === id)));
    links[edge.key] = link.id;
    for (const id of [edge.from, edge.to]) {
      const expected = addressing(course, edge, id);
      if (!expected) continue;
      const { portId } = [link.a, link.b].find(e => e.nodeId === id);
      await click('查看 ' + id + ' · ' + portId);
      if (course.id === 'ipv4' && id === 'H1') {
        await fill('IPv4 地址', '192.168.10.99');
        assert.ok((await page.locator('.guide-task').innerText()).includes(expected.ip));
      }
      await fill('IPv4 地址', expected.ip);
      if (await label('前缀长度').inputValue() !== String(expected.bits)) await fill('前缀长度', expected.bits);
      if (expected.gateway) await fill('默认网关', expected.gateway);
    }
  }
  if (course.mtu) {
    await page.locator('.guide-action').click();
    await fill('出口 MTU', 620);
  }
  return links;
}

async function schedule({ click, fill, page }, course, links) {
  if (course.flow) {
    await click('编排输入');
    await click('添加 ' + names[course.goal] + ' 任务');
    await fill('IP 总长 (B)', course.flow.bytes);
    if (course.flow.count > 1) {
      await fill('次数', course.flow.count);
      await fill('间隔 (ms)', course.flow.interval);
    }
    await click('网络工作台');
  }
  for (const [i, act] of (course.actions || []).entries()) {
    if (!i) await click('编排故障');
    await click('新增动作');
    const card = page.locator('[data-action="' + i + '"]');
    await card.getByLabel('定时链路').selectOption(links[act.edge]);
    const time = card.getByLabel('时刻 (ms)', { exact: true });
    await time.fill(String(act.ms));
    await time.press('Tab');
    await card.getByLabel('通断').selectOption(String(act.up));
  }
  if (course.actions) await click('网络工作台');
}

async function queryGateway({ click, btn, label, page }) {
  await click('查看 H1');
  await click('发送数据');
  await label('发送类型').selectOption('arp');
  await label('目标设备').selectOption('R1/lan1');
  await click('立即发送');
  if (await btn('信任并运行').count()) await click('信任并运行');
  await page.locator('.quick-result').getByText('已解析').waitFor();
}

export async function courseBrowser(ctx, run) {
  const { page, click, shot } = ctx;
  const guide = page.locator('.practice-guide');
  // teachingMode covers the remaining course (bidirectional switch learning).
  for (const course of courses.filter(c => c.id !== 'lan')) {
    const links = await build(ctx, course);
    await schedule(ctx, course, links);
    assert.equal(await guide.locator('[aria-current=step]').getAttribute('data-step'), 'test', await guide.innerText());
    if (course.id === 'arp') await queryGateway(ctx);
    else {
      const { events } = await run();
      if (course.goal === 'rip') assert.ok(!events.some(e => e.kind === 'SEND'));
    }
    await click('跳到终点');
    assert.equal(await guide.locator('li.done').count(), await guide.locator('li').count(), await guide.innerText());
    console.log(course.name, (await guide.locator('.guide-task p').innerText()).trim());
    if (['fragments', 'dual'].includes(course.id)) await shot('practice-' + course.id);
    const locate = guide.locator('.guide-action');
    const seq = (await locate.innerText()).match(/#(\d+)/)[1];
    await locate.click();
    assert.equal(await ctx.events(), seq);
    await click('回到初态');
    assert.equal(await guide.locator('[data-step=observe].done').count(), 0);
    await click('NetLab 切换模式');
    await click('自由实验');
  }
}
