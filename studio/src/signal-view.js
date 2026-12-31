import { html, svg, nothing, showDialog, select, icon } from './ui.js';
import { channelList, layerKey, seriesFor } from './signals.js';

import release from '../../contracts/v1/lab-catalog.json' with { type: 'json' };
import { eventInstrument } from './event-instruments.js';

async function selection(project, scope, previous, layer = '') {
  const available = channelList(project, scope);
  const options = available.map(f => [f.key, f.group + ' · ' + f.name + (f.unit ? ' (' + f.unit + ')' : '')]);
  const types = layer ? ['sequence', 'bits', 'state', ...(layer === 'physical' ? ['wave'] : []),
    ...(layer === 'network' ? ['ranges'] : [])] : [];
  if (types.length) options.unshift(['event', '回放事件与状态']);
  let signal = options.some(([k]) => k === previous?.signal) ? previous.signal : '';
  let overlay = signal ? previous?.overlay ?? '' : '', kind = previous?.kind ?? 'line';
  return showDialog('选择读数', (done, refresh) => {
    const primary = available.find(v => v.key === signal);
    const numeric = primary && typeof primary.value === 'number';
    if (signal === 'event' && !types.includes(kind)) kind = types[0];
    if (signal !== 'event' && (types.includes(kind) || !numeric)) kind = numeric ? 'line' : 'value';
    const second = numeric ? available.filter(v => v.key !== signal && typeof v.value === 'number' &&
      v.unit === primary.unit).map(v => [v.key, v.group + ' · ' + v.name]) : [];
    if (!second.some(([key]) => key === overlay)) overlay = '';
    return html`<div class="trial-form">
      <label class="field">测量项${select('测量项', signal, [['', '自动跟随事件'], ...options],
        v => { signal = v; overlay = ''; kind = 'line'; refresh(); })}</label>
      ${signal === 'event' ? html`<label class="field">事件仪表
        ${select('事件仪表', kind, types.map(k => [k, release.meters[k]]), v => { kind = v; refresh(); })}
      </label>` : nothing}
      ${numeric ? html`
        <label class="field">显示方式${select('显示方式', kind, [['line', '折线'], ['bars', '柱形'], ['value', '数值']],
          v => { kind = v; refresh(); })}</label>
        ${second.length ? html`<label class="field">叠加同单位读数${select('叠加读数', overlay,
          [['', '不叠加'], ...second], v => { overlay = v; })}</label>` : nothing}` : nothing}
      <small>${available.length ? '只列出当前范围内已有的读数。更换图表无需重跑。' :
        '还没有读数。可先运行测试或向前播放。'}</small>
    </div>`;
  }, (done, back) => html`<button @click=${back}>取消</button>
    <button class="primary" @click=${() => done(signal ? { signal, kind, ...(overlay ? { overlay } : {}) } : {})}>应用</button>`);
}

function preference(ui, layer) {
  return Object.hasOwn(ui.meter.views ?? {}, layer) ? ui.meter.views[layer] : ui.data.instruments?.[layer];
}

export async function chooseReadings(ui, scope) {
  ui.pause();
  const layer = layerKey(ui.meter.layer), p = ui.data;
  const result = await selection(ui.live.project, scope, preference(ui, layer), layer);
  if (!result || ui.data !== p) return;
  if (ui.old) {
    (ui.meter.views ??= {})[layer] = result.signal ? result : null;
    ui.draw();
    return;
  }
  ui.edit(draft => {
    if (result.signal) (draft.instruments ??= {})[layer] = result;
    else if (draft.instruments) {
      delete draft.instruments[layer];
      if (!Object.keys(draft.instruments).length) delete draft.instruments;
    }
  });
}

export function readingControl(ui, scope) {
  return html`<button @click=${() => chooseReadings(ui, scope)}>${icon('ChartLine', 15)}选择读数</button>`;
}

const compact = n => n === 0 ? '0' : String(Number(n.toPrecision(4)));

export function signalChart(ui, layer, scope, mini = false, fragments) {
  const choice = preference(ui, layerKey(layer));
  if (choice?.signal === 'event') {
    const chart = eventInstrument(ui, scope, choice.kind, mini, fragments);
    return html`<div class="event-instrument" data-instrument=${choice.kind}>${chart ??
      html`<small>${release.meters[choice.kind]} · ${choice.kind === 'wave' && !ui.live.result.captureBuiltins ?
        '未采集线路编码' : '当前范围暂无样本'}</small>`}</div>`;
  }
  return plot(seriesFor(ui.live.project, scope, choice), mini, !!ui.live.result.sourceDigests);
}

export function trialMeter(ui, state, project, rows, position) {
  const scope = { rows, position, event: rows[position] };
  const data = seriesFor(project, scope, state.instrument);
  const change = async () => {
    const choice = await selection(project, scope, state.instrument);
    if (!choice) return;
    state.instrument = choice.signal ? choice : null;
    ui.draw();
  };
  return html`<div class="trial-meter">
    <div class="row"><button class="text" @click=${change}>${icon('ChartLine', 15)}选择读数</button></div>
    ${plot(data, false, true)}
  </div>`;
}

function plot(data, mini, captured) {
  if (!data) return null;
  const { items, points, kind } = data;
  if (!points.length || !items[0]) return html`<p class="muted">${captured ?
    '当前范围没有这项读数' : '本轮未采集程序输入和输出'}</p>`;
  const last = points.at(-1);
  const values = points.flatMap(p => p.values).filter(Number.isFinite);
  const includeZero = kind === 'bars' || values.every(v => v === values[0]);
  const lo = includeZero ? Math.min(0, ...values) : Math.min(...values);
  const hi = includeZero ? Math.max(0, ...values) : Math.max(...values);
  const x = i => points.length === 1 ? 286 : 76 + i * 420 / (points.length - 1);
  const y = n => hi === lo ? 65 : 119 - (n - lo) * 107 / (hi - lo);
  const tip = p => '#' + p.seq + ' · ' + p.tMs + ' ms · ' + p.node + ' · ' +
    p.values.map((v, i) => v == null ? '' : items[i].name + ' ' + v + ' ' + items[i].unit).filter(Boolean).join(' · ');
  const label = items.filter(Boolean).map(v => v.group + ' · ' + v.name).join(' / ');
  const w = Math.min(12, 145 / points.length);
  return html`<figure class="measurement measured" data-through=${last.seq} data-channel=${items.find(Boolean).key}>
    <figcaption>${items.map((v, i) => v ? html`<span class="measured-value">
      <span>${items.length > 1 ? (kind === 'bars' ? (i ? '浅色 · ' : '深色 · ') : kind === 'value' ? '' :
        (i ? '虚线 · ' : '实线 · ')) : ''}${v.group} · ${v.name}</span>
      <strong>${v.value} ${v.unit}</strong>${v.seq !== last.seq ? html`<small>#${v.seq}</small>` : nothing}</span>` : nothing)}
      <small class="right">最近 #${last.seq} · ${last.tMs} ms</small>
    </figcaption>
    ${kind === 'value' || !values.length ? nothing : svg`<svg viewBox="0 0 535 145" role="img" aria-label=${label + ' · ' + tip(last)}>
      ${[...new Set([lo, hi, ...(lo < 0 && hi > 0 ? [0] : [])])].map(v => svg`<path stroke="#ddd" d=${`M62 ${y(v)} H516`}/>
        <text x="55" y=${y(v) + 4} text-anchor="end">${compact(v)}</text>`)}
      ${items.map((v, j) => {
        if (!v) return nothing;
        const dots = points.map((p, i) => ({ p, i, n: p.values[j] })).filter(o => Number.isFinite(o.n));
        const color = j ? '#787878' : '#212121';
        return svg`<g fill=${color}>
          ${kind === 'line' ? svg`<polyline points=${dots.map(d => x(d.i) + ',' + y(d.n)).join(' ')}
            stroke=${color} stroke-width="1.65" stroke-dasharray=${j ? '5 4' : 'none'} fill="none"/>` : nothing}
          ${dots.map(({ p, i, n }) => svg`<g data-point=${p.seq}><title>${tip(p)}</title>
            ${kind === 'bars' && n !== 0 ? svg`<rect x=${x(i) + (j ? 1 : -w - 1)} y=${Math.min(y(n), y(0))}
              height=${Math.abs(y(n) - y(0))} width=${w}/>` : j ? svg`<rect x=${x(i) - 3} y=${y(n) - 3} width="6" height="6"/>` :
              svg`<circle cx=${x(i)} cy=${y(n)} r="3.3"/>`}</g>`)}
        </g>`;
      })}
      <text x=${points.length === 1 ? 274 : 62} y="139">#${points[0].seq}</text>
      ${last !== points[0] ? svg`<text x="513" y="139" text-anchor="end">#${last.seq}</text>` : nothing}
    </svg>`}
    ${mini ? nothing : html`<small>按事件先后 · ${points.length} 个样本 · ${last.node}</small>`}
  </figure>`;
}
