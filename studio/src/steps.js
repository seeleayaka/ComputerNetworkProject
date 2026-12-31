import {html,render,icon,deviceIcon,choiceMenu} from './ui.js';

import {exercises} from './practice.js';
import { sceneFor } from './scene-steps.js';
import C from './lesson-model.js';

const {names,experiments}=C.lessons;
const dual=C.dualLesson;
const pad=n=>String(n+1).padStart(2,'0');
const current=names.length;
let host,previous,enterPractice,activePractice,scene;
const options=names.map(()=>({ttl:64,size:1500,bits:24,reverse:false,lose:false,rate:1,capacity:4,gap:3}));
const flags=names.map(()=>new Map());
let index=4,lab,stage=1,q=.55,playing=false,frame,last,rate=1;
const key=i=>lab.stages[i].event?.seq ?? (i+'-'+lab.stages[i].name);
const checked=i=>flags[index].get(key(i))??true;
const detailed=()=>checked(stage);
export const inSteps=()=>!!host;

function combined(){
  const data=dual.prepare();
  const stages=dual.chapters.map((c,i)=>({...c,a:c.start,b:dual.chapters[i+1]?.start??19000,desc:c.note,ms:c.points.reduce((sum,p)=>sum+p[1],0)}));
  const scale=dual.timeline(Object.fromEntries(Object.keys(dual.options).map(k=>[k,true])));
  return {stages,controls:[],time(i,f){
    const s=stages[i];
    return Math.floor(scale.toTime(scale.toPlay(s.a)+s.ms*f));
  },draw(i,t,f,full){
    const s=C.stateAt(data.r,t),focus=stages[i];
    const detail=Object.fromEntries(Object.keys(dual.options).map(k=>[k, full && (focus.category===k || stages.some((item,j)=>item.category===k && checked(j)))]));
    const rows=dual.routers.map(id=>{
      const a=dual.route(s,id);
      return `<tr class="${a?.active?'':'unreachable'}"><td>${id}</td><td>${a?.active?a.peer||'直连':'不可达'}</td><td>${a?.metric??'—'}</td></tr>`
    }).join('');
    return `<svg class="cl-diagram wide" viewBox="0 -6 1120 478" aria-label="七路由器双故障">${dual.graph(data,s,detail)}</svg>
    <div class="walk"><div>${dual.processView(data,s,focus,detail)}
    <p>发出 ${s.metrics.sent}　交付 ${s.metrics.received}　丢失 ${s.metrics.lost}　分片 ${s.metrics.fragments}</p></div>
    <table><thead><tr><th>路由器</th><th>下一跳</th><th>度量</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  }};
}
names[9]='七路由器双故障';
function stop(){playing=false;cancelAnimationFrame(frame)}
function loadScene(id, anchor, expanded){
  stop();index=current;lab=scene.lesson(id, anchor, expanded);
  stage=lab.start;q=lab.progress;
  refresh();host.querySelector('.lesson-content').scrollTop=0;
}
function load(i,reset=true){
  if(i===current)return loadScene();
  stop();index=i;
  lab=i===9?combined():experiments[i](options[i]);
  if(reset){stage=0;q=0}
  refresh();host.querySelector('.lesson-content').scrollTop=0;
}
function go(i,f){
  stop();stage=Math.max(0,Math.min(i,lab.stages.length-1));
  const s=lab.stages[stage];
  if(index===current)host.querySelector('.lesson-content').scrollTop=0;
  q=f??(s.event?.kind==='TX' ? .5 : index === 2 ? .98 : s.b > s.a ? .50 : .95);
  refresh()
}
function tick(now){
  if(!playing)return;
  let delta=Math.min(now-last,160)*rate;last=now;
  const s=lab.stages[stage],ms=detailed()?s.ms:Math.min(680,s.ms/3.5);
  q=Math.min(1,q+delta/ms);
  if(q===1){
    if(stage===lab.stages.length-1)stop();
    else{stage++;q=0}
    refresh();
  }else paint();
  if(playing)frame=requestAnimationFrame(tick);
}
function play(restart=false){
  if(lab.empty)return;
  if(playing&&!restart){stop();refresh();return}
  if(restart||(stage===lab.stages.length-1&&q===1))go(0,0);
  playing=true;last=performance.now();refresh();frame=requestAnimationFrame(tick)
}
function setFlags(ids,v){for(const i of ids)flags[index].set(key(i),v);last=performance.now();refresh()}
function close(){
  stop();host.remove();host=null;scene=null;lab=null;flags[current]=null;
  document.querySelector('#app').inert=false;
  previous?.focus({preventScroll:true});
}
function paint(){
  const s=lab.stages[stage];
  const t=lab.time?lab.time(stage,q):s.a+Math.floor((s.b-s.a)*q);
  if(index===current){
    const el=host.querySelector('.scene-picture');
    if(['TX','SPLIT'].includes(s.event?.kind) || el.stage!==s || el.full!==detailed()){
      render(lab.picture(stage,q,detailed()),el);el.stage=s;el.full=detailed();
    }
  }else{
    const el=host.querySelector('.example-picture');
    // Project data only passes through lit templates, never through the legacy renderer.
    const text=lab.draw(stage,t,q,detailed());
    if(text!==el.lastPicture){el.innerHTML=text;el.lastPicture=text}
  }
  host.querySelector('.lesson-seek').value=Math.round((stage+q)*1000);
  host.querySelector('.lesson-time').textContent=index<3||lab.empty?'':t<0?'启动前':(t/1000).toFixed(3)+' s';
}
function practiceMenu() {
  return choiceMenu({
    id: 'practice-menu', label: '动手练习', className: 'practice-select',
    trigger: html`${icon('FlaskConical', 15)}动手练习${icon('ChevronDown', 14)}`,
    choices: Object.entries(exercises).map(([key, item]) => ({
      key, name: item.name, graphic: deviceIcon(item.device, 22),
    })),
    selected: activePractice,
    choose: id => { close(); enterPractice(id); },
  });
}
function refresh(){
  const s=lab.stages[stage],ids=lab.stages.map((_,j)=>j);
  const page=Math.floor(stage/120)*120;
  const all=ids=>html`<input type="checkbox" .checked=${ids.every(checked)} .indeterminate=${ids.some(checked)&&!ids.every(checked)} @change=${e=>setFlags(ids,e.target.checked)}>`;
  render(html`
  <svg width="0" height="0" style="position:absolute"><defs><g id="rtIcon" stroke="#393939" stroke-width="1.5" stroke-linejoin="round">
<path fill="#a9a9a9" d="M-32-8V9a32 13 0 0 0 64 0V-8Z"/>
<path fill="#efefef" d="M-32-8V4a32 13 0 0 0 64 0V-8Z"/>
<ellipse cy="-8" rx="32" ry="14" fill="white"/>
<path d="M-19-8h38m-6-4 6 4-6 4m-26 0-6-4 6-4M0-17V1m-5-4 5 4 5-4m-10-10 5-4 5 4" stroke="#232323" stroke-width="2.4" fill="none"/>
<path d="M-23 7l5 2m2 1 4 1" stroke-width="2.8"/></g>
<g id="swIcon" stroke="#393939" stroke-width="1.5" stroke-linejoin="round">
<path fill="white" d="M-32-3l8-12h49l7 12Z"/><rect x="-32" y="-3" width="64" height="16" rx="2" fill="#e5e5e5"/>
<path d="M-27 5h42" stroke-width="6" stroke-dasharray="5 2"/><path d="M20 4h7M20 7h7M-11-9H11m-3-2 3 2-3 2m-16 0-3-2 3-2" fill="none"/></g>
<g id="pcIcon" stroke="#313131" stroke-width="1.6" fill="#dfdfdf"><path d="M-5 13h10l2 11h-14Z"/><path d="M-16 25H16" stroke-width="2.4"/><rect x="-32" y="-23" width="64" height="39" rx="4"/><rect x="-32" y="-24" width="64" height="34" rx="3" fill="#393939"/><path d="M-22-16l6 5-6 5m9 0h9" fill="none" stroke="white" stroke-width="2"/></g>
</defs></svg>
  <div class="lesson-nav">
    <button class="text leave" @click=${close}>${icon('ArrowLeft')}返回工作台</button>
    <button class="text scene-entry ${index===current?'picked':''}" @click=${()=>loadScene()}>${icon('Network')}当前实验</button>
    <h3>教学案例</h3>
    ${names.map((n,i)=>html`<button class="text topic ${i===index?'picked':''}" @click=${()=>load(i)}><span>${pad(i)}</span>${n}</button>`)}

  </div>
  <header class="lesson-title">
    <select class="lesson-mobile" aria-label="选择实验" @change=${e=>load(+e.target.value)}>${[...names,"当前实验"].map((n,i)=>html`<option .selected=${i===index} value=${i}>${n}</option>`)}</select>
    <h2>${index===current?scene.name:names[index]}</h2>
    ${index===current&&!lab.empty?html`
      <select class="scene-choice" aria-label="跟踪对象" @change=${e=>loadScene(e.target.value,0)}>
        ${scene.choices.map(c=>html`<option value=${c.id} .selected=${c.id===lab.id}>${c.label}</option>`)}
      </select>
      <button class="text" @click=${()=>{const target=scene;close();target.locate(s.event.seq)}}>定位到工作台</button>`:null}
    ${(lab.controls||[]).map(c=>html`<label>${c.label}<select @change=${e=>{options[index][c.key]=c.list[+e.target.value][0];load(index)}}>
    ${c.list.map(([v,name],j)=>html`<option value=${j} .selected=${options[index][c.key]===v}>${name}</option>`)}</select></label>`)}
    ${practiceMenu()}
    <button class="text lesson-mobile" @click=${close}>返回工作台</button>
  </header>
  <div class="lesson-stage">
    <div class="lesson-caption"><b>${s.name}</b><output class="lesson-time"></output></div>
    <div class="lesson-content">${index===current?html`<div class="scene-picture"></div>`:html`<div class="example-picture"></div>`}</div>
    <p class="lesson-note">${s.desc}</p>
  </div>
  <div class="lesson-steps">
    ${lab.empty?html`<button class="text" @click=${close}>返回工作台配置实验</button>`:html`
    <div class="lesson-check"><b>详细动画</b><label>${all(ids)}全部</label></div>
    ${index===9?html`<div class="categories">${Object.entries(dual.options).map(([key,title])=>html`<label>${all(ids.filter(j=>lab.stages[j].category===key))}${title}</label>`)}</div>`:null}
    ${lab.optional?html`<label class="scene-protocol"><input type="checkbox" .checked=${lab.full}
      @change=${e=>loadScene(lab.id,s.event.seq,e.target.checked)}>显示协议调用</label>`:null}
    ${ids.length>120?html`<div class="scene-pages"><button ?disabled=${page===0} @click=${()=>go(page-1)}>上一页</button>
      ${page+1}–${Math.min(page+120,ids.length)}
      <button ?disabled=${page+120>=ids.length} @click=${()=>go(page+120)}>下一页</button></div>`:null}
    <div class="lesson-list">${ids.slice(page,page+120).map(i=>{const st=lab.stages[i];return html`<div class="lesson-item ${stage===i?'picked':''}"><label><input aria-label="慢放 ${st.name}" type="checkbox" .checked=${checked(i)} @change=${e=>setFlags([i],e.target.checked)}></label><button class="text" @click=${()=>go(i)}><span>${st.event ? "#"+st.event.seq : pad(i)}</span>${st.name}</button></div>`})}</div>
    `}
  </div>
  <footer class="lesson-player" ?inert=${!!lab.empty}>
    <button class="icon-button" title="从头播放" aria-label="从头播放" @click=${()=>play(true)}>${icon('RotateCcw')}</button>
    <button class="icon-button" title="上一步" aria-label="上一步" ?disabled=${stage===0} @click=${()=>go(stage-1)}>${icon('StepBack')}</button>
    <button class="primary start-steps" @click=${()=>play()}>${icon(playing?'Pause':'Play')}${playing?'暂停':'播放'}</button>
    <button class="icon-button" title="下一步" aria-label="下一步" ?disabled=${stage===ids.length-1} @click=${()=>go(stage+1)}>${icon('StepForward')}</button>
    <input type="range" class="lesson-seek" aria-label="动画进度" min="0" max=${ids.length*1000} @input=${e=>{const v=e.target.valueAsNumber/1000;go(Math.floor(v),v===ids.length?1:v%1)}}>
    <output>${stage+1} / ${ids.length}</output>
    <select aria-label="动画速度" @change=${e=>rate=+e.target.value}>${[.5,1,2,4].map(v=>html`<option .selected=${v===rate} value=${v}>${v}×</option>`)}</select>
  </footer>`,host);
  const row=host.querySelector('.lesson-item.picked');
  if(!row)return paint();
  const list=row.parentElement;
  const top=row.getBoundingClientRect().top-list.getBoundingClientRect().top;
  if(top<0||top+row.offsetHeight>list.clientHeight)list.scrollTop+=top-list.clientHeight*.35;
  paint();
}
export function openSteps(ui, follow=false){
  if(host)return;
  enterPractice=ui.switchMode;activePractice=ui.practice;
  ui.pause();ui.space=false;ui.draw();previous=document.activeElement;
  host=document.createElement('div');host.className='school';host.tabIndex=-1;
  document.body.append(host);document.querySelector('#app').inert=true;
  host.onkeydown=e=>{
    if(host.querySelector(':popover-open') || (e.code==='Space' && e.target.closest('[popovertarget]')))return;
    if(e.key==='Escape'){
      // Closing removes the overlay before this key reaches the workbench listener.
      e.preventDefault();e.stopPropagation();return close();
    }
    if(e.target.matches('select,input')||e.ctrlKey||e.altKey)return;
    if(e.code==='Space'){e.preventDefault();if(!e.repeat)play()}
    if(['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();go(stage+(e.key==='ArrowLeft'?-1:1))}
  };
  scene=sceneFor(ui);flags[current]=scene.flags;
  host.focus();
  if(follow)loadScene();
  else load(index===current?4:index)
}
