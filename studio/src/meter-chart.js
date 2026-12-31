import { html, icon, svg, nothing } from './ui.js';
import { signalChart } from './signal-view.js';
import { eventPair, lineSample, sampleStart } from './readings.js';
import { roleTitle } from './library.js';
import { labels } from './report.js';
import { meterSeries, fragmentRanges } from './series.js';
import { physicalView } from './physical-view.js';
import { waveform } from './waveform.js';

export function miniChart({ bins, count, latest }) {
  const max = Math.max(...bins, 1);
  return html`<div class="layer-trend" title=${'近 2 秒 · 每格 100 ms · 累计 ' + count + ' 条' +
    (latest ? ' · 最近 #' + latest.seq : '')}>
    <small>${count ? count + ' 条' : '等待事件'}</small>
    <svg viewBox="0 0 80 18" aria-hidden="true">
      <path stroke="#d6d6d6" d="M0 17.5H80"/>
      ${bins.map((n, i) => n ? svg`<rect x=${4 * i} y=${17 - Math.ceil(16 * n / max)}
        width="3" height=${Math.ceil(16 * n / max)} fill="currentColor"/>` : nothing)}
    </svg></div>`;
}

function plot({ keys, title, names, unit, points }) {
  if (!points.length) return nothing;
  const max = names ? 1 : Math.max(1, ...points.flatMap(p => p.values.filter(Number.isFinite)));
  const height = names ? names.length * 17 + 6 : 76;
  const y = n => names ? 13 + n * 17 : height - n / max * (height - 10);
  const axis = names || [max, 0];
  const step = 426 / Math.max(6, points.length), w = Math.min(12, step / 3);
  const first = points[0], last = points.at(-1);
  const reading = values => names ? names[values] :
    keys.map((k, i) => Number.isFinite(values[i]) ? `${k} ${values[i]} ${unit}` : null).filter(Boolean).join(' · ');
  const tip = p => `#${p.seq} · ${p.tMs} ms · ${p.node ?? '链路'} · ${p.label} · ${reading(p.values)}`;
  const scale = names ? '' : `（${unit}）`;
  return html`<figure class="measurement" data-through=${last.seq}>
    <figcaption><strong>${title}${scale}</strong>
      ${names ? nothing : html`<span class="chart-key"><i></i>${keys[0]} <i></i>${keys[1]}</span>`}
      <small class="right">按事件先后 · ${points.length} 条</small>
    </figcaption>
    <svg viewBox=${`0 0 484 ${height + 22}`} role="img" aria-label=${title + '，最近 ' + tip(last)}>
      ${axis.map((v, i) => svg`<path stroke="#e1e1e1" d=${`M42 ${y(names ? i : v)}H476`}/>
        <text x="35" text-anchor="end" y=${y(names ? i : v) + 4}>${v}</text>`)}
      ${points.map((p, i) => {
        const x = 42 + (i + .5) * step;
        const newest = p === last;
        return svg`<g data-point=${p.seq}>
          <title>${tip(p)}</title>
          <rect x=${x - step / 2} y="1" width=${step} height=${height} fill=${newest ? '#212121' : 'transparent'} opacity=".055"/>
          ${names ? svg`<circle cx=${x} cy=${y(p.values)} r=${newest ? 5 : 3.5} fill=${newest ? '#161616' : '#636363'}/>` :
            p.values.map((value, j) => Number.isFinite(value) ? svg`<rect x=${x + (j ? 1 : -w - 1)}
              y=${y(value)} width=${w} height=${height - y(value)} fill=${j ? '#aeaeae' : '#222'}/>
              ${value === 0 ? svg`<circle cx=${x + (j ? 1 : -1) * (1 + w / 2)} cy=${height} r="2" fill=${j ? '#aaa' : '#222'}/>` : nothing}` : nothing)}
          ${p === first || newest ? svg`<text x=${x} y=${height + 16} text-anchor="middle">#${p.seq}</text>` : nothing}
        </g>`;
      })}
    </svg>
  </figure>`;
}

function fragments(event, ranges) {
  const start = ranges[0][0], end = ranges.at(-1)[1];
  const x = offset => (offset - start) * 464 / (end - start) + 10;
  const caption = event.kind === 'SPLIT' ? '分片载荷' : '重组载荷';
  return html`<figure class="measurement" data-through=${event.seq}>
    <figcaption><strong>${caption}（B）</strong>${ranges.length} 片 · 共 ${end - start} B
      <small class="right">按原报字节偏移排列</small></figcaption>
    <svg viewBox="0 0 484 80" role="img" aria-label=${caption + '，字节范围 ' +
      ranges.map(([a,b]) => `[${a}, ${b})`).join('、')}>
      ${ranges.map(([a,b], i) => svg`<g data-piece-range=${a + '-' + b}>
        <title>第 ${i + 1} 片 · [${a}, ${b}) · ${b - a} B</title>
        <rect x=${x(a)} y="11" width=${x(b) - x(a)} height="38" fill=${i % 2 ? '#c1c1c1' : '#282828'}
          stroke="white" stroke-width=".7"/>
        ${x(b) - x(a) > 52 ? svg`<text x=${(x(a) + x(b)) / 2} y="34" text-anchor="middle"
          fill=${i % 2 ? '#161616' : '#fff'}>${b - a} B</text>` : nothing}
      </g>`)}
      <text x="10" y="69">${start}</text><text x="474" y="69" text-anchor="end">${end}</text>
    </svg>
  </figure>`;
}

function displayChart(run, layer, scope, sample, entry = 0, pinned = false) {
  const ranges = fragmentRanges(scope.event);
  if (ranges?.length) return fragments(scope.event, ranges);
  if (!sample) return plot(meterSeries(layer, scope, entry));
  const offset = pinned ? 0 : sampleStart(scope.event, sample, run.state.tMs);
  return waveform(sample, sample.inputs, sample.result, sample.event.seq, offset);
}

export function meterChart(ui, scope) {
  const { event } = scope, { layer, entry } = ui.meter;
  const sample = layer === 'line' && lineSample(ui.live, event);
  const [input, output] = eventPair(event, entry, ui.live.project);
  const chart = signalChart(ui, layer, scope, false, fragments) ?? displayChart(ui.live, layer, scope, sample, entry, !!ui.meter.selected);
  return html`<div class="live-meter" data-chart=${layer}>
    <div class="io-summary">
      <div><small>输入</small><strong data-reading="input">${input}</strong></div>
      ${icon('ArrowRight', 17)}
      <div><small>输出</small><strong data-reading="output">${output}</strong></div>
    </div>
    ${chart}
    ${layer === 'line' && event ? physicalView(ui.live, event) : nothing}
    ${sample?.preheat ? html`<details class="encoding">
      <summary>预热时编码 · ${sample.event.tMs - sample.event.data.queuedMs} ms 入队 · 查看完整样值</summary>
      <pre>${sample.result.raw}</pre></details>` :
      sample?.result?.raw && sample.event !== event ? html`<details class="encoding">
      <summary>${sample.direct ? '直接输入样值' : '本帧编码'} · #${sample.event.seq} · ${sample.event.nodeId} · 查看输入与输出</summary>
      <div>输入帧 · ${sample.inputs?.payload == null ? '未采集' : sample.inputs.payload.length / 2 + ' B'}</div>
      <pre>${sample.inputs?.payload}</pre>
      <div>输出电平 · ${sample.result.raw.length * 4} 个样值</div>
      <pre>${sample.result.raw}</pre>
    </details>` : nothing}
  </div>`;
}

export function overview(run, meters, showLayer, ui) {
  return html`<div class="meter-overview scroll" aria-label="五层实时读数" style=${`--n:${Math.max(1, meters.length)}`}>
    <div class="overview-head">
      <strong>${ui.meter.task ? '当前任务' : '各层最近事件'}</strong><span>输入</span><span>输出</span><span>图表 · 点击行查看详情</span>
    </div>
    ${meters.map(({ layer, label, scope }) => {
      const e = scope.event;
      const [input, output] = e ? eventPair(e, 0, run.project) : [];
      const sample = e && layer === 'line' && lineSample(run, e);
      return html`<button class="overview-row" data-overview=${layer} data-latest=${e?.seq ?? nothing}
        aria-label=${'展开' + label} @click=${() => showLayer(layer)}>
        <div class="overview-event">
          <strong>${label} ${icon('ChevronRight', 14)}</strong>
          ${e ? html`<small>${e.nodeId || e.data.linkId} · ${e.kind === 'PROTOCOL' ?
            roleTitle(e.data.protocol, e.data.role) : labels[e.kind]}</small>
            <small>#${e.seq} · ${e.tMs} ms</small>` : nothing}
        </div>
        ${e ? html`<div data-reading="input">${input}</div><div data-reading="output">${output}</div>
          ${signalChart(ui, layer, scope, true, fragments) ?? displayChart(run, layer, scope, sample)}` :
          html`<small class="overview-empty">${scope.next ? '等待本层事件' :
            run.result.captureBuiltins ? '当前条件下暂无记录' : '暂无记录 · 本轮未完整采集'}</small>`}
      </button>`;
    })}
  </div>`;
}
