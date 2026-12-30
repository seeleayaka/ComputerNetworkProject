import { html, icon, nothing, showDialog } from './ui.js';
import { layers } from './layers.js';
import { layerKey } from './signals.js';
import { openStudy } from './study-view.js';
import { openPeer, openChain, presets } from './chain-view.js';
import { openDefinition, createDefinition } from './extension-view.js';
import templates from '../build/extensions.json' with { type: 'json' };

function basics(ui, done, more) {
  const p = ui.draft.data;
  const needNetwork = !p.nodes.length ? '先搭建网络或打开场景，再比较不同取值。' :
    !ui.online || ui.session.build === 'd1-synthetic' ? '请连接本机仿真服务后再比较。' : '';
  const choices = [
    ['FlaskConical', '测试单层协议', '直接给协议输入，看两端收发，无需搭网。', more],
    ['Network', '搭建网络', '添加设备、连线，设置发包和故障。', () => done('network')],
    ['GitCompareArrows', '对比参数', needNetwork || '在当前网络改变一个参数，比较各组结果与预期。', () => done('study'), !!needNetwork],
  ];
  return html`<div class="scenario-list">
    ${choices.map(([glyph, title, hint, choose, disabled]) => html`<button aria-label=${title} aria-description=${hint}
        ?disabled=${disabled} @click=${choose}>
      ${icon(glyph, 19)}<span>${title}<small>${hint}</small></span>${icon('ChevronRight')}</button>`)}
  </div>`;
}

function options(ui, key, ids) {
  const layer = layerKey(key), custom = ui.draft.data.extensions || [];
  return [
    ...ids.map(peer => ({ peer, name: presets[peer] })),
    ...custom.filter(x => x.layer === layer).map(protocol => ({ protocol, name: protocol.name })),
    ...Object.entries(templates).filter(([id, x]) => id !== 'custom' && x.layer === layer &&
      !custom.some(y => y.id === id)).map(([create, x]) => ({ create, name: x.name })),
  ];
}

function protocols(ui, key, ids, choose) {
  return options(ui, key, ids).map(item => {
    const { peer, create, name, protocol } = item;
    const selected = ui.chainOpen ? peer && ui.chain.preset === peer : protocol && ui.extension?.id === protocol.id;
    return html`<button aria-label=${create ? '添加 ' + name : name} data-peer=${peer || nothing}
      ?disabled=${!!ui.session.active} aria-current=${selected ? 'true' : nothing}
      @click=${() => choose(item)}>${create ? icon('Plus', 14) : nothing}${name}</button>`;
  });
}

export function testSidebar(ui, brand) {
  return html`<aside class="left ${ui.sidebarVisible ? 'visible' : ''}" aria-label="单层测试">
    ${brand}
    <div class="scroll test-options">
      ${layers.map(([key, name,, ...ids]) => html`<section>
        <div class="section-title"><h3>${name}</h3></div>
        ${protocols(ui, key, ids, item => chooseTest(ui, item))}
      </section>`)}
    </div>
  </aside>`;
}

function chooseLayer(ui, done, back) {
  return html`<div class="section-title">
    <button class="text" @click=${back}>${icon('ArrowLeft')}返回</button>
    <h3>测试单层协议</h3>
  </div>
  <div class="layer-choices">
    ${layers.map(([key, name,, ...ids]) => html`<div>
      <strong>${name}</strong><div class="row wrap">
        ${protocols(ui, key, ids, done)}
      </div></div>`)}
  </div>
  <div class="row wrap">
    ${ui.chain ? html`<button @click=${() => done('continue')}>继续上次测试</button>` : nothing}
    <button @click=${() => done({ create: 'custom' })}>${icon('Code2')}新建协议</button>
    <button class="text right" @click=${() => done('advanced')}>编辑步骤</button>
  </div>`;
}

async function chooseTest(ui, choice) {
  if (choice.peer) {
    if (ui.chain?.preset === choice.peer) openChain(ui);
    else await openPeer(ui, choice.peer);
  } else if (choice.create) await createDefinition(ui, choice.create, true);
  else if (ui.extension?.id === choice.protocol.id && !ui.chainOpen) {
    ui.extension.tab = 'test';
    ui.extension.fromExperiment = true;
    ui.setView('library');
  } else openDefinition(ui, choice.protocol, 'test', true);
}

export async function experiments(ui) {
  ui.pause();
  let single = false;
  const choice = await showDialog('实验', (done, refresh) => single ?
    chooseLayer(ui, done, () => { single = false; refresh(); }) :
    basics(ui, done, () => { single = true; refresh(); }));
  if (!choice || ui.session.active) return;
  if (choice === 'study') return openStudy(ui);
  if (ui.old) ui.showDraft();
  if (choice === 'network') {
    ui.setView('topology');
    ui.left = 'devices';
    ui.palette = true;
    ui.setPanel('left');
  } else if (choice === 'advanced' || choice === 'continue') {
    if (choice === 'advanced' && ui.chain) ui.chain.simple = false;
    openChain(ui);
  } else await chooseTest(ui, choice);
}
