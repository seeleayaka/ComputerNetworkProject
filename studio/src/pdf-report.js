import { fieldLabel, inputSummary } from './comparison-labels.js';
import { pageDocument } from './page-document.js';
import { differences, labels, summary, firstDifference } from './report.js';
import { taskCounts, taskMetrics } from './task.js';
import { objectiveText } from './objective.js';
import { download } from './ui.js';
import { names } from './lab-model.js';

const width = 1190, height = 1684, margin = 82;
const body = width - 2 * margin;
const font = '"Microsoft YaHei", "PingFang SC", system-ui, sans-serif';

function page(title, subtitle, number) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  function rect(x, y, w, h, color = '#dedede') {
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w, h);
  }
  function text(value, x, y, size = 21, max = body, bold = false, color = '#252525') {
    ctx.fillStyle = color;
    ctx.font = (bold ? '600 ' : '400 ') + size + 'px ' + font;
    let line = String(value ?? '—').replace(/\s+/g, ' ').slice(0, 240);
    if (ctx.measureText(line).width > max) {
      while (line && ctx.measureText(line + '…').width > max) line = line.slice(0, -1);
      line += '…';
    }
    ctx.fillText(line, x, y);
  }
  function section(label, y) {
    text(label, margin, y, 27, body, true);
    rect(margin, y + 17, body, 2, '#323232');
  }
  rect(0, 0, width, height, '#fff');
  text('NetLab   /   计算机网络实验', margin, 86, 23, body, true);
  rect(margin, 112, body, 2, '#333');
  text(title, margin, 191, 42, body, true);
  text(subtitle, margin, 243, 22, body, false, '#555');
  rect(margin, 1577, body, 2);
  text('整轮统计    ·    时间单位为毫秒    ·    事件编号可在实验记录中定位', margin, 1625, 19, body - 90, false, '#555');
  text(String(number).padStart(2, '0'), width - 125, 1625, 21);
  const encode = async () => {
    const data = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.95));
    if (!data || data.type !== 'image/jpeg') throw new Error('此浏览器无法编码 PDF 页面');
    return new Uint8Array(await data.arrayBuffer());
  };
  return { text, rect, section, encode };
}

function runPage({ name, run }, number) {
  const p = run.project, { result, events } = run;
  const { text, rect, section, encode } = page(name, objectiveText(p), number);
  section('实验条件', 325);
  text('来源    ' + result.build + '    /    ' + run.runId, margin, 385);
  text(`设备 ${p.nodes.length} 台     链路 ${p.links.length} 条     通断动作 ${p.actions.length} 项     截止 ${result.endMs} ms`, margin, 431);
  text('协议    ' + (p.lab?.enabled.map(id => names[id] || id).join('、') || '原整网配置'), margin, 477);
  text('采集    ' + (result.captureBuiltins ? '含内置处理' : result.captureInputs ? '协议输入' : '按原记录范围') +
    '     事件 ' + events.length + ' 条', margin, 523);
  section('整轮事件计数（次）', 601);
  const fields = Object.entries(taskMetrics(p)), counts = taskCounts(run, events.length);
  const max = Math.max(1, ...fields.map(([key]) => counts[key]));
  fields.forEach(([key, label], i) => {
    const y = 666 + 55 * i;
    text(label, margin, y, 22, 165);
    rect(260, y - 19, 696, 19, '#eee');
    rect(260, y - 19, 696 * counts[key] / max, 19, '#303030');
    text(counts[key], 995, y, 23, 110, true);
  });
  section('事件摘录', 980);
  const kinds = new Set(['LAB_INPUT', 'SEND', 'SWITCH', 'RIP_RX', 'ROUTE', 'LINK', 'TRIGGER', 'SPLIT',
    'LAB_OUTPUT', 'DROP', 'WIRE_DROP', 'LOST', 'DELIVER', 'ARP', 'EXTENSION', 'TX', 'RX']);
  const entries = events.filter(e => kinds.has(e.kind));
  const rows = entries.length > 9 ? [...entries.slice(0, 4), ...entries.slice(-5)] : entries;
  const columns = [margin, 201, 348, 494, 642];
  ['编号', '时间 (ms)', '设备', '处理', '观测'].forEach((v, i) => text(v, columns[i], 1050, 20, 160, true));
  if (!rows.length) text('当前记录没有对应样本。', margin, 1105);
  rows.forEach((e, i) => {
    const y = 1100 + 49 * i;
    rect(margin, y - 33, body, 1);
    ['#' + e.seq, e.tMs, e.nodeId, labels[e.kind], summary(e)].forEach((value, j) =>
      text(value, columns[j], y, 20, (columns[j + 1] ?? width - margin) - columns[j] - 7));
  });
  text('摘录 ' + rows.length + ' 条。完整因果路径和所有副本请查阅原记录。', margin, 1540, 18, body, false, '#555');
  return encode();
}

async function comparePages(entries) {
  const [left, right] = entries;
  const delta = differences(left.run.project, right.run.project);
  const pages = [], limit = 16;
  // A difference may contain source code. Include fields and scalar values,
  // not arbitrary source bodies in a report shared with other students.
  const value = (p, path, v) => v === undefined ? '未设置' :
    path.endsWith('/source') ? '源码有变化' : v && typeof v === 'object' ? inputSummary(p, path) || '详见快照' : typeof v === 'boolean' ? v ? '是' : '否' : String(v);
  const total = Math.max(1, Math.ceil(Math.min(160, delta.length) / limit));
  for (let i = 0; i < total; i++) {
    const { text, section, rect, encode } = page('两轮实验对比', firstDifference(left.run, right.run), i + 1);
    entries.forEach(({ name, run }, j) => text((j ? '右侧    ' : '左侧    ') + run.runId + '    ' + name, margin, 325 + 51 * j));
    section('配置差异    ' + delta.length + ' 项' + (delta.length > 160 ? '（摘录前 160 项）' : ''), 465);
    text('配置字段', margin, 532, 21, 340, true);
    text('左侧', 552, 532, 21, 250, true);
    text('右侧', 834, 532, 21, 250, true);
    if (!delta.length) text('仿真配置相同。', margin, 600);
    delta.slice(i * limit, (i + 1) * limit).forEach(([path, l, r], j) => {
      const y = 590 + j * 57;
      rect(margin, y - 36, body, 1);
      text(fieldLabel(path), margin, y, 19, 450);
      text(value(left.run.project, path, l), 552, y, 20, 261);
      text(value(right.run.project, path, r), 834, y, 20, 270);
    });
    text('以下按左右顺序分别列出整轮统计。请结合初始状态和全部输入差异解读。', margin, 1532, 20);
    pages.push(await encode());
  }
  return pages;
}

export async function exportReport(runs) {
  const entries = [...runs];
  const images = entries.length === 2 ? await comparePages(entries) : [];
  for (const entry of entries) images.push(await runPage(entry, images.length + 1));
  download(entries.length === 2 ? 'NetLab-两轮对比.pdf' : entries[0].name + '-实验报告.pdf',
    pageDocument(images, width, height));
}
