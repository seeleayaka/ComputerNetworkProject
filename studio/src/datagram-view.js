import { html, kv, field, nothing, showDialog } from './ui.js';
import { displayHex } from './report.js';
import { byte } from './frames.js';
import { calculation, parseDatagram, segment, sentDatagram, subnet } from './datagrams.js';
import { subnetBits } from './measurements.js';

function sumDetails(check, pseudo = '') {
  if (!check) return nothing;
  return html`<details class="sum-steps">
    <summary>校验和计算 · ${check.valid ? '通过' : '不通过'}</summary>
    ${pseudo ? html`<p>伪首部 · 源地址、目的地址、零、协议号和段长</p>
      <pre class="hex">${displayHex(pseudo)}</pre>` : nothing}
    <p>将校验和字段置零，按 16 位相加。${check.padded ? '末尾补 00 参与运算，不写回报文。' : ''}</p>
    <pre class="hex">${check.groups.join(' + ')}</pre>
    ${kv('累加与回卷进位', check.folds.join(' → '))}
    ${kv('逐位取反', '0x' + check.result)}
    ${kv('记录值', '0x' + check.recorded)}
    <small class=${check.valid ? '' : 'bad'}>含校验和的 16 位反码和为 0x${check.residual}</small>
  </details>`;
}

export function header(h, title) {
  const head = h.hex;
  return html`<div class="ip-block"><h4>${title} <span class="tag">${h.len} B</span></h4>
    <div class="ip-grid">
      <span>版本 / IHL <b>${byte(head, 0) >> 4} / ${byte(head, 0) & 15}</b></span>
      <span>服务字段 <b>${head.slice(2, 4)}</b></span>
      <span>总长 <b>${h.len} B</b></span>
      <span>标识 <b>${h.ident}</b></span>
      <span>偏移 <b>${h.offset} × 8 B</b></span>
      <span>DF / MF <b>${+h.df} / ${+h.mf}</b></span>
      <span>TTL <b>${h.ttl}</b></span>
      <span>协议 <b>${h.protocol}</b></span>
      <span>校验和 <b>${head.slice(20, 24).toUpperCase()}</b></span>
    </div>
    <p class="mono">${h.src} → ${h.dst}</p>
    <pre class="hex">${displayHex(head)}</pre>
    ${sumDetails(calculation(head, 10))}
  </div>`;
}

// Decode a complete segment only when a registered IP carrier sends bytes.
// Custom programs may intentionally emit another format or an invalid checksum.
export function segmentDetails(run, event, spec) {
  if (spec?.lower !== 'ipv4' || spec.number !== 6 || event.data.action !== 'down') return nothing;
  const sent = run.history(event.traceId).find(e => e.kind === 'SEND');
  if (!sent) return nothing;
  const { src, dst } = sent.data, raw = event.data.outputs?.hex;
  const t = sent.nodeId === event.nodeId ? segment(raw, src, dst) : segment(raw, dst, src);
  if (!t?.check) return html`<small>发送字节不符合标准 TCP 首部格式。</small>`;
  const values = [['源端口', t.srcPort], ['目的端口', t.dstPort], ['序号', t.seq], ['确认号', t.ack],
    ['首部长度', t.width + ' B'], ['标志', t.flags], ['窗口', t.window], ['校验和', t.check.recorded],
    ['紧急指针', t.urgent], ['数据长度', t.size + ' B']];
  return html`<div class="ip-block"><h4>TCP 首部 · ${t.src} → ${t.dst}</h4>
    <div class="ip-grid">${values.map(([label, value]) => html`<span>${label}<b>${value}</b></span>`)}</div>
    <pre class="hex">${displayHex(raw.slice(0, t.width * 2))}</pre>
    ${sumDetails(t.check, t.pseudo)}
  </div>`;
}

export function ipTools(ui, initial = '') {
  ui.pause();
  const run = ui.live;
  let sample = initial;
  if (!sample && run) {
    for (let i = run.state.seq - 1; i >= 0 && !sample; i--) sample = sentDatagram(run.events[i]);
  }
  let raw = sample || '', parsed, error = '', local = '', peer = '', bits = 24, address, invalid = '';
  const parse = () => {
    parsed = address = null;
    error = invalid = '';
    try {
      parsed = parseDatagram(raw);
      local = parsed.header.src;
      peer = parsed.header.dst;
    } catch (e) { error = e.message; }
  };
  const clearSubnet = refresh => {
    if (address || invalid) {
      address = null;
      invalid = '';
      refresh();
    }
  };
  if (raw) parse();
  return showDialog('IPv4 报文与子网', (done, refresh) => html`<div class="lab-editor stack ip-tools">
    <label class="field">完整 IPv4 报文（十六进制）
      <textarea rows="4" aria-label="完整 IPv4 报文（十六进制）" spellcheck="false" maxlength="204800"
        .value=${raw} @input=${e => { raw = e.target.value; parsed = null; error = ''; refresh(); }}></textarea>
    </label>
    <div class="row wrap">
      <button @click=${() => { parse(); refresh(); }}>解析并校验</button>
      ${sample ? html`<button class="text" @click=${() => { raw = sample; parse(); refresh(); }}>还原回放报文</button>` : nothing}
    </div>
    ${error ? html`<p class="bad" role="alert">${error}</p>` : nothing}
    ${parsed ? html`${header(parsed.header, 'IPv4 首部')}
      <details><summary>载荷 · ${parsed.payload.length / 2} B</summary>
        <pre class="hex">${displayHex(parsed.payload)}</pre></details>` : nothing}
    <h3>判断是否同一子网</h3>
    <div class="fields">
      ${field('本机 IPv4', local, v => { local = v || ''; clearSubnet(refresh); })}
      ${field('前缀长度', bits, v => { bits = v; clearSubnet(refresh); }, { min: 0, max: 32, required: true })}
      ${field('对端 IPv4', peer, v => { peer = v || ''; clearSubnet(refresh); })}
      <button @click=${() => {
        address = null;
        invalid = '';
        try { address = subnet(local, bits, peer); } catch (e) { invalid = e.message; }
        refresh();
      }}>检查地址与子网</button>
    </div>
    ${invalid ? html`<p class="bad" role="alert">${invalid}</p>` : nothing}
    ${address ? html`<strong role="status">${address.same ? '同一子网' : '不同子网'}</strong>
      ${kv('掩码', address.mask)}${kv('本机网络号', address.localNet)}${kv('对端网络号', address.peerNet)}
      ${subnetBits(address)}` : nothing}
  </div>`, (done, back) => html`<button @click=${back}>完成</button>`, 'wide');
}
