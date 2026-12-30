// Offline: use a real recorded DNS exchange to check the five views together.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [directory, pageFile] = process.argv.slice(2);
if (!directory || process.argv.length > 4) {
  console.error('用法：node tests/core/recheck_instruments.mjs <联调目录> [本地页面]');
  process.exit(2);
}
const work = resolve(directory);
const shots = join(work, 'instrument-shots');
const read = path => JSON.parse(readFileSync(join(work, path), 'utf8').replace(/^\uFEFF/, ''));
const { withBrowser } = await import(pathToFileURL(join(work, 'src/tests/studio/helpers.mjs')));
const url = pathToFileURL(resolve(pageFile || join(work, 'src/studio/dist/index.html'))).href;
const project = read('source-devices/five-layers.project.json');
const message = read('source-devices/five-layers.json');
const events = message.payload.events;
const answer = events.find(e => e.kind === 'DNS' && e.data.phase === 'returned' && e.data.address);
assert.ok(answer, '需要一笔有完整应答的查询');
const trace = events.filter(e => e.traceId === answer.traceId);
const sender = trace.find(e => e.kind === 'SEND').nodeId;
const calls = trace.filter(e => e.kind === 'PROTOCOL');
const sent = (protocol, callback, match = () => true) => {
  const row = calls.find(e => e.nodeId === sender && e.data.protocol === protocol &&
    e.data.callback === callback && match(e.data.inputs));
  assert.ok(row, protocol + ' · ' + callback + ' 未找到匹配输入');
  return row;
};
// These rows are linked by bytes, not by an assumed event number. Skip the
// ARP exchange between requesting IPv4 transmission and sending the frame.
const query = sent('dns', 'on_query');
const udp = sent('udp', 'on_encode', i => i.payload === query.data.outputs.raw);
const ip = sent('ipv4', 'on_send', i => i.payload === udp.data.outputs.raw);
const mac = sent('ethernet', 'on_encode', i => i.payload === ip.data.outputs.packets[0]);
const line = sent('line', 'on_encode', i => i.payload === mac.data.outputs.raw);
const tx = trace.find(e => e.kind === 'TX' && e.parentSeq === line.seq);
assert.equal(tx.data.frameHex, mac.data.outputs.raw);
const back = sent('dns', 'on_response', i => i.raw === answer.data.raw);
const decoded = calls.find(e => e.nodeId === sender && e.data.protocol === 'udp' &&
  e.data.callback === 'on_decode' && e.data.outputs.payload === back.data.inputs.raw);
assert.ok(decoded && decoded.seq < back.seq && back.seq < answer.seq);
mkdirSync(shots, { recursive: true });

// Pair the browser helper's computed SVG / CSS color check with a check
// of the actual paint. Windows ClearType adds isolated RGB fringes at glyph
// edges. Count solid colored runs separately, without recoloring the page.
async function grayscale(ctx, selector, name) {
  const { page } = ctx;
  await ctx.shot('instrument-' + name);
  const element = page.locator(selector);
  const png = await element.screenshot({ animations: 'disabled', path: join(shots, name + '.png') });
  const stats = await page.evaluate(async data => {
    const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const { width, height } = image;
    const ctx = new OffscreenCanvas(width, height).getContext('2d');
    ctx.drawImage(image, 0, 0);
    const pixels = ctx.getImageData(0, 0, width, height).data;
    let dark = 0, paper = 0, solidColor = 0;
    const paint = new Uint32Array(pixels.buffer);
    for (let i = 0; i < pixels.length; i += 4) {
      const hi = Math.max(pixels[i], pixels[i + 1], pixels[i + 2]);
      const lo = Math.min(pixels[i], pixels[i + 1], pixels[i + 2]);
      if (hi < 110) dark++;
      if (lo > 230) paper++;
      const k = i / 4;
      if (hi - lo > 3 && k % width >= 3 && paint[k] === paint[k - 1] &&
          paint[k] === paint[k - 2] && paint[k] === paint[k - 3]) solidColor++;
    }
    return { width, height, dark, paper, solidColor };
  }, png.toString('base64'));
  console.log(name, JSON.stringify(stats));
  assert.ok(stats.dark > 24 && stats.paper > 24, name + ' 缺少可辨的深浅对比');
  assert.equal(stats.solidColor, 0, name + ' 有连续的彩色笔画或色块');
}

await withBrowser(url, async ctx => {
  const { page, click, label } = ctx;
  await ctx.resize(1520, 1000);
  await ctx.upload({ format: 'python-lab-replay', version: 1, project, message });
  await click('仅导入草稿');
  await click('跳到终点');
  assert.equal(await ctx.events(), String(events.length));
  const before = JSON.parse(await ctx.save());
  await grayscale(ctx, '#surface', 'topology');
  await click('分层仪表');
  if (await ctx.btn('查看事件').isVisible()) await click('查看事件');
  await label('跟踪业务').selectOption(answer.traceId);
  const detail = page.locator('.meter-detail');
  const at = async (layer, row) => {
    await ctx.fill('事件序号', row.seq);
    await page.locator('[data-layer="' + layer + '"]').click();
    // The focused view shows the live reading. Open the event before
    // verifying raw callback fields, keeping the same business and cursor.
    if (await ctx.btn('查看事件').isVisible()) await click('查看事件');
    await page.locator('[data-observation="' + row.seq + '"]').waitFor();
    assert.equal(await label('跟踪业务').inputValue(), answer.traceId);
    assert.equal(await ctx.events(), String(row.seq));
  };
  const layers = [['line', line], ['link', mac], ['network', ip], ['transport', udp], ['app', query]];
  for (const [key, row] of layers) {
    await at(key, row);
    const data = row.data;
    assert.ok((await detail.innerText()).includes(data.callback));
    for (const [side, fields] of [['input', data.inputs], ['output', data.outputs]]) {
      for (const field of Object.keys(fields)) {
        const value = detail.locator('[data-' + side + '="' + field + '"]');
        assert.equal(await value.count(), 1, key + ' 缺少 ' + field);
        if (['payload', 'raw', 'packets'].includes(field)) {
          const displayed = await value.locator('pre').allTextContents();
          assert.deepEqual(displayed.map(t => t.replace(/\s+/g, '')), [fields[field]].flat());
        }
      }
    }
    if (key === 'link') assert.match(await detail.innerText(), /源 MAC.*目的 MAC/s);
    if (key === 'network') {
      const h = await detail.locator('[data-input="header"]').innerText();
      assert.match(h, /源 IP.*目的 IP/s);
      assert.doesNotMatch(h, /MAC/);
    }
    if (key === 'line') {
      const bits = [...data.outputs.raw.slice(0, 8)].map(x => parseInt(x, 16).toString(2).padStart(4, '0')).join('');
      assert.equal(await detail.locator('.signal svg').getAttribute('aria-label'), '电平样值 ' + bits);
      await grayscale(ctx, '.signal', 'waveform');
    }
    await grayscale(ctx, '.meter', key);
  }
  await at('line', tx);
  assert.match(await detail.innerText(), /排队.*发送.*传播/s);
  await grayscale(ctx, '.frame-timing', 'timing');
  await at('app', answer);
  assert.ok((await detail.innerText()).includes(answer.data.address));
  assert.match(await detail.innerText(), /RTT \d+ ms/);
  await grayscale(ctx, '.meter', 'answer');
  await at('app', query);
  assert.doesNotMatch(await detail.innerText(), /RTT \d+ ms/);
  assert.deepEqual(JSON.parse(await ctx.save()), before, '切换和回看改变了工程');
  assert.deepEqual(ctx.messages, [], '脱机回放意外发送运行消息');
  console.log('同一笔 DNS 的五层输入输出、回程、时间边界及黑白图表通过');
});
