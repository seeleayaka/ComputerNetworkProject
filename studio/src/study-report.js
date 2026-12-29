import { operators, outcomes } from './study.js';

export const unit = value => value ? ' ' + value : '';
const scope = rule => [rule.nodeId, rule.flowId, rule.ordinal ? '第 ' + rule.ordinal + ' 包' : ''].filter(Boolean).join(' · ');
export const metricTitle = (rule, result) => [result.label + unit(result.unit), scope(rule)].filter(Boolean).join(' · ');
export const observed = r => r.actual === null ? '无样本' : String(r.actual);
export const target = r => r.op === 'observe' ? '仅观察' : operators[r.op] + ' ' + r.expected;

const variableTitle = v => v.label + unit(v.unit);
const xml = text => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const md = text => xml(text).replace(/[\\|`*_[\]~!]/g, '\\$&').replace(/[\r\n]+/g, ' ');

export function series({ study, rows, variable, metric }) {
  const selected = rows.map(row => row.results[metric]);
  const values = selected.map(r => r.actual).filter(Number.isFinite);
  const min = Math.min(0, ...values), max = Math.max(0, ...values);
  const scale = n => 100 * n / (max - min || 1);
  return {
    x: variableTitle(variable), y: metricTitle(study.rules[metric], selected[0]), zero: scale(-min),
    bars: selected.map((r, i) => ({
      value: rows[i].value, actual: observed(r), start: scale(Math.min(r.actual, 0) - min),
      width: r.actual === null ? null : scale(Math.abs(r.actual)),
    })),
  };
}

export function studySvg(report) {
  const { x, y, zero, bars } = series(report);
  const height = 122 + bars.length * 44;
  const titles = [x, y].map((text, i) => {
    const length = [...text].reduce((n, ch) => n + (ch.codePointAt(0) > 127 ? 19 : 12), 0);
    return '<text x="24" y="' + (32 + i * 28) + '"' +
      (length > 872 ? ' textLength="872" lengthAdjust="spacingAndGlyphs"' : '') + '>' + xml(text) + '</text>';
  });
  const content = bars.map(({ value, actual, start, width }, i) => {
    const rect = width == null ? '' : '<rect x="' + (110 + start * 6.2) + '" width="' + width * 6.2 + '" height="18"/>';
    return '<g transform="translate(0 ' + (84 + i * 44) + ')"><text x="24" y="15">' + value + '</text>' +
      '<rect x="110" width="620" height="18" fill="#eee"/><rect x="' + (110 + zero * 6.2) + '" width="1" height="18"/>' +
      rect + '<text x="748" y="15">' + xml(actual) + '</text></g>';
  });
  return '<svg xmlns="http://www.w3.org/2000/svg" width="920" height="' + height +
    '" viewBox="0 0 920 ' + height + '" font-family="sans-serif" font-size="16" fill="#202020">' +
    '<title>' + xml(x + ' → ' + y) + '</title><rect width="920" height="' + height + '" fill="white"/>' +
    titles.join('') + content.join('') + '<text x="24" y="' + (height - 15) + '" font-size="13">' +
    'NetLab · 按运行顺序排列 · 已完成 ' + bars.length + ' / ' + report.study.sweep.values.length + ' 组</text></svg>';
}

export function studyMarkdown(report) {
  const { study, rows, variable, source, topology } = report;
  const values = study.sweep?.values ?? [null];
  const lines = [
    '# ' + md(study.name), '',
    ...(report.challenge ? ['故障排查 · ' + md(report.challenge) + ' · **' + report.verdict + '**', ''] : []),
    'NetLab · ' + source + ' · ' + topology + ' · 完成 ' + rows.length + ' / ' + values.length + ' 组', '',
    variable ? '单变量为 ' + md(variableTitle(variable)) + '（' + md(variable.id) + '），草稿原值为 ' +
      variable.current + '。各组使用同一份工程，仅改变该变量。' : '在当前工程的完整回放上判定。', '',
    '| 组 | 取值 | 结论 | 运行编号 | 服务版本 |', '|---:|---:|---|---|---|',
  ];
  values.forEach((value, i) => {
    const row = rows[i];
    const status = row ? outcomes[row.status] : i === report.lastIndex ? '未完成' : '未运行';
    lines.push('| ' + [i + 1, value ?? '单轮', status, row ? md(row.runId) : '—', row ? md(row.build) : '—'].join(' | ') + ' |');
  });
  if (variable && rows.length) {
    const { x, y, bars } = series(report);
    lines.push('', '## ' + md(y), '', '| ' + md(x) + ' | 实测 | 相对条长 |', '|---:|---:|---|');
    for (const { value, actual, width } of bars) {
      lines.push('| ' + value + ' | ' + actual + ' | ' + (width == null ? '—' : '█'.repeat(Math.round(width / 5))) + ' |');
    }
  }
  for (const row of rows) {
    const { replay } = row;
    lines.push('', '## 第 ' + (row.index + 1) + ' 组 · ' + outcomes[row.status], '',
      '整轮共 ' + replay.events.length + ' 条事件，结束时刻 ' + replay.result.endMs + ' ms。事件序号仅对应本组运行编号。', '');
    if (replay.result.inputDigest) lines.push('输入摘要 `' + replay.result.inputDigest + '`', '');
    lines.push('| 指标及范围 | 期望 | 实测 | 判定 | 事件定位 | 说明 |', '|---|---|---:|---|---|---|');
    row.results.forEach((r, i) => {
      const event = r.seq === null ? null : replay.events[r.seq - 1];
      const evidence = event ? ['#' + event.seq, event.tMs + ' ms', event.kind, event.nodeId, event.traceId].filter(Boolean).join(' · ') : '无对应事件';
      lines.push('| ' + [metricTitle(study.rules[i], r), target(r), observed(r), outcomes[r.status], evidence, r.note || '—'].map(md).join(' | ') + ' |');
    });
  }
  return lines.join('\n') + '\n';
}
