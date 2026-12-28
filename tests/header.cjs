'use strict';
const assert=require('node:assert/strict');
const C=require('./load.cjs');
require('../src/header.js');
const lab=new C.Lab().advance(6500);
const row=lab.packets().find(p=>p.seq===13), origin=row.events[0].header;
const parts=row.events.find(e=>e.kind==='SPLIT').fragments;
const before=JSON.stringify(lab.result());
let count=0;
function test(name,body) {
  body();
  console.log('通过 '+String(++count).padStart(2,'0')+'　'+name);
}
const active=(html,key)=>Array.from(html.matchAll(new RegExp('data-ip-'+key+'="([^"]+)" aria-pressed="true"','g')),m=>m[1]);
const values=html=>Array.from(html.matchAll(/data-ip-byte="\d+"[^>]*><small>\d+<\/small>([\dA-F]{2})/g),m=>m[1]);

// Run the same delegated click handler without importing a browser or a DOM package.
function mount(header) {
  const html=C.Header.view(header), focus=()=>{};
  const panel={
    innerHTML:html,dataset:{ipSource:html.match(/data-ip-source="([^"]+)"/)[1]},
    contains:()=>true,
    querySelector(selector) {
      if (selector==='.ip-trace') return {open:this.open};
      return {focus};
    }
  };
  C.Header.bind({querySelector:selector=>selector==='.ip-panel'?panel:null});
  function click(name,key) {
    const attr='data-ip-'+name+'="'+key+'"';
    assert.ok(panel.innerHTML.includes(attr) && !panel.innerHTML.includes(attr+' disabled'));
    const dataset={['ip'+name[0].toUpperCase()+name.slice(1)]:String(key)};
    panel.onclick({target:{closest:()=>({dataset})}});
    return panel.innerHTML;
  }
  return {panel,click};
}

test('实际 20 字节与 5 行 32 位的布局一致，源地址和目的地址完整',()=>{
  for (const h of [origin,...parts]) {
    const html=C.Header.view(h);
    assert.equal(values(html).join(' '),h.hex);
    assert.deepEqual([...html.matchAll(/grid-column:span (\d+)/g)].map(m=>+m[1]),
      [4,4,8,16,16,3,13,8,8,16,32,32]);
    assert.ok(html.includes(h.src) && html.includes(h.dst));
    assert.match(html,/校验通过/);
    assert.doesNotMatch(html,/undefined|NaN/);
  }
});
test('首字节和第 6 字节均跨字段，高亮覆盖相关字段及对应位范围',()=>{
  const {click}=mount(parts[1]);
  const first=click('byte',0);
  assert.deepEqual(active(first,'field'),['version','ihl']);
  assert.match(first,/位 0–3 · 字节 0/);
  assert.match(first,/位 4–7 · 字节 0/);
  assert.match(first,/5 × 4 = 20 B/);
  const flags=click('byte',6);
  assert.deepEqual(active(flags,'field'),['flags','off']);
  assert.match(flags,/MF = 1（后面还有分片）/);
  assert.match(flags,/位 51–63 · 字节 6–7/);
  assert.match(flags,/75 × 8 = 600 B/);
  assert.match(flags,/\[600, 1200\)/);
  assert.deepEqual(active(click('byte',7),'field'),['off']);
  assert.match(mount(parts[2]).click('field','flags'),/MF = 0（这是末片）/);
});
test('字段反向选中对应字节，覆盖全部 160 位，标识、长度和 TTL 与事件一致',()=>{
  const {click}=mount(parts[1]);
  const mapping={version:[0],ihl:[0],tos:[1],len:[2,3],id:[4,5],flags:[6],off:[6,7],
    ttl:[8],proto:[9],sum:[10,11],src:[12,13,14,15],dst:[16,17,18,19]};
  for (const [key,indexes] of Object.entries(mapping)) {
    const html=click('field',key);
    assert.deepEqual(active(html,'byte').map(Number),indexes);
    assert.deepEqual(active(html,'field'),[key]);
  }
  assert.match(click('field','id'),/十进制值为 13/);
  assert.match(click('field','len'),/620 − 20 = 600 B/);
  assert.match(click('field','ttl'),/下一跳转发时变为 61/);
  assert.match(click('field','dst'),/位 128–159 · 字节 16–19/);
});
test('清零后逐个回卷 10 个 16 位字，第二片计算结果为 BAC4',()=>{
  const html=C.Header.view(parts[1]);
  assert.equal((html.match(/<tr><td>/g)||[]).length,10);
  assert.match(html,/10–11<\/td><td>0000/);
  assert.match(html,/1667D<\/td><td>667E/);
  assert.match(html,/折叠和 0x453B 按位取反，得到 0xBAC4/);
  assert.match(html,/含当前字段的折叠和为 0xFFFF/);
});
test('试减 TTL、校验失败、重算通过、还原均限本地副本，展开状态保留',()=>{
  const {panel,click}=mount(parts[1]);
  panel.open=true;
  const altered=click('act','ttl');
  assert.match(altered,/校验失败/);
  assert.match(altered,/字段 0xBAC4，应为 0xBBC4/);
  assert.match(altered,/含当前字段的折叠和为 0xFEFF/);
  assert.match(altered,/class="ip-trace" open/);
  assert.equal(values(altered)[8],'3D');
  assert.match(click('byte',10),/校验失败/);
  const fixed=click('act','sum');
  assert.deepEqual(values(fixed).slice(8,12),['3D','11','BB','C4']);
  assert.match(fixed,/校验通过/);
  assert.match(fixed,/data-ip-act="sum" disabled/);
  assert.equal(values(click('act','reset')).join(' '),parts[1].hex);
  assert.equal(JSON.stringify(lab.result()),before);
});
test('TTL 到零停止递减，多个面板之间不会串改，拒绝无效输入',()=>{
  const packet=C.pack({src:origin.src,dst:origin.dst,id:9,ttl:1,df:true,proto:1,data:new Uint8Array(8)});
  const h=C.fields(C.parse(packet)), first=mount(h), second=mount(h);
  assert.match(first.click('field','flags'),/DF = 1（禁止分片）/);
  assert.match(first.click('act','ttl'),/data-ip-act="ttl" disabled/);
  assert.equal(values(first.panel.innerHTML)[8],'00');
  assert.equal(values(second.panel.innerHTML)[8],'01');
  assert.match(second.panel.innerHTML,/1 · ICMP/);
  assert.doesNotThrow(()=>C.Header.bind({querySelector:()=>null}));
  assert.throws(()=>C.Header.view({hex:'<script>'}),/20 字节/);
  assert.throws(()=>C.Header.view({hex:h.hex.replace(/^45/,'46')}),/无选项/);
});
console.log('共 '+count+' 项 IPv4 首部测试全部通过。');
