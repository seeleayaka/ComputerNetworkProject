import { html, nothing, table, showDialog, toast } from './ui.js';
import { controlSummary } from './runtime-evidence.js';
import { workspaceAPI } from './transport.js';
import { labels } from './report.js';

const groupNames = { actions: '通断', flows: '主机任务', inputs: '本层输入', controls: '动态操作', faults: '指定故障' };
const statusNames = { applied: '已执行', notTriggered: '未触发', waiting: '等待', scheduled: '已安排',
  triggered: '已触发', blocked: '受阻', partial: '部分执行', unchanged: '状态未变', outside: '超出本轮' };
const pageSize = 40;

// Freeze one visible prefix per request. Jumping or replacing the replay
// invalidates the response. A quiet tail is different from its last event.
export async function openObservations(ui, run) {
  ui.pause();
  const seq = run.state.seq, time = run.state.tMs, end = run.atEnd;
  const active = () => ui.live === run && !ui.playing && run.state.seq === seq && run.state.tMs === time;
  const read = async offset => {
    const result = await workspaceAPI('observe', { project: run.project, message: run.message,
      ...(end ? {} : { seq }), offset, limit: pageSize });
    if (result.cursor.seq !== seq || result.cursor.runId !== run.runId || !result.verifiedInput ||
      result.readings.some(r => r.seq > seq)) throw new Error('当前游标与服务返回的观测不一致');
    return result;
  };
  try {
    let result = await read(0), busy = false;
    if (!active()) return;
    const target = await showDialog('当前观测', (done, draw) => {
      const { totals, activeControls, readings, page, actions } = result;
      const go = async offset => {
        if (busy || offset === null) return;
        busy = true; draw();
        try { result = await read(offset); }
        catch (e) { toast(e.message, true); }
        finally {
          busy = false;
          if (document.querySelector('#modal [data-observations]') && active()) draw();
        }
      };
      const jump = n => n ? html`<button class="text" @click=${() => done(n)}>#${n}</button>` : nothing;
      const refs = (title, values) => values?.length ? html`<span>${title} ${values.map(jump)}</span>` : nothing;
      return html`<div class="stack" data-observations>
        <strong>截至 #${seq} · ${time} ms</strong>
        <div class="row wrap reading-counts">
          ${[['sent','已发送'],['blocked','输入受阻'],['delivered','已交付'],['lost','已判失'],
            ['unfinished','待决'],['nativeOutputs','本层交付'],['fragments','生成分片'],['wireDrops','链路丢帧']].map(([key, title]) =>
              html`<span>${title} <b data-total=${key}>${totals[key] ?? '未记录'}</b></span>`)}
        </div>
        ${activeControls.map(a => html`<div class="row" data-stop=${a.seq}>${jump(a.seq)}${controlSummary(a.command)}</div>`)}
        ${actions.length ? html`<details><summary>任务与触发依据 · ${actions.length}</summary>
          ${actions.map(a => html`<div class="row wrap fault-row">
            <b>${groupNames[a.group]} ${a.index == null ? '' : a.index + 1}</b>${statusNames[a.status] ?? a.status}
            ${a.causeSeq ? html`<span>原因 ${jump(a.causeSeq)}</span>` : nothing}
            ${a.triggerSeq ? html`<span>触发 ${jump(a.triggerSeq)}</span>` : nothing}
            ${a.dueMs != null ? a.dueMs + ' ms' : ''}${refs('执行', a.seqs)}${refs('影响', a.effects)}
          </div>`)}
        </details>` : nothing}
        <div class="row wrap"><strong>实际读数 · ${page.total} 条</strong>
          ${page.total > pageSize ? html`<span>${page.offset + 1} – ${page.offset + readings.length}</span>
            <button ?disabled=${busy || !page.offset} @click=${() => go(Math.max(0, page.offset - pageSize))}>上一页</button>
            <button ?disabled=${busy || page.nextOffset == null} @click=${() => go(page.nextOffset)}>下一页</button>` : nothing}</div>
        ${readings.length ? table(['事件', '设备与端口', '来源', '名称', '读数'], readings.map(r =>
          [jump(r.seq), [r.nodeId, r.portId].filter(Boolean).join(' · ') || '全网', r.programId || labels[r.kind] || r.kind,
            r.name, (r.value ?? '未记录') + (r.unit ? ' ' + r.unit : '')])) : html`<p>当前游标前暂无读数。</p>`}
        ${!result.capture?.inputs ? html`<small>本轮未采集程序输入，仍可查看运行事件。</small>` : nothing}
      </div>`;
    }, done => html`<button @click=${() => done(null)}>关闭</button>`, 'wide');
    if (Number.isInteger(target) && active()) ui.seek(target);
  } catch (e) { if (active()) toast(e.message, true); }
}
