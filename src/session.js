'use strict';
(() => {
  const C=globalThis.Campus;
  const maxBytes=32*1024*1024, maxCommands=512, maxEvents=65536;
  const record=x=>x!==null && typeof x==='object' && !Array.isArray(x);
  const integer=(n,max)=>Number.isSafeInteger(n) && n>=0 && n<=max;
  const keysOnly=(x,names)=>record(x) && Object.keys(x).every(k=>names.includes(k));

  // A step may emit no records or several records, and jobs can share a timestamp.
  // The next queue ID disambiguates pauses between jobs in version 1.
  function seek(lab,t,before,order,legacy=false) {
    C.check(integer(t,C.endTime) && t>=lab.now,'仿真时间越界或操作顺序错误');
    C.check(integer(before,maxEvents) && before>=lab.log.length,'操作对应的日志位置无效');
    C.check(legacy || order===null || integer(order,Number.MAX_SAFE_INTEGER),'队列编号无效');
    while (lab.clock.queue[0]?.t<=t) {
      const job=lab.clock.queue[0];
      if (lab.now===t && lab.log.length===before && (legacy || job.order===order)) break;
      C.check(job.order!==order,'队列顺序与日志位置不一致');
      lab.step();
      C.check(lab.log.length<=before,'日志位置落在一次事件处理过程中');
    }
    if (lab.now<t) lab.advance(t);
    C.check(lab.log.length===before,'日志条数与本机复算不一致');
    C.check(legacy || (lab.clock.queue[0]?.order??null)===order,'队列顺序与本机复算不一致');
  }

  function restore(raw) {
    C.check(keysOnly(raw,['version','cursor','config','commands','now','stats','packets','events']),
      '需要本实验台导出的 JSON 对象');
    const legacy=!Object.hasOwn(raw,'version');
    C.check(legacy ? !Object.hasOwn(raw,'cursor') : raw.version===1,'不支持该日志版本');
    const {config,commands,now,cursor,events}=raw;
    const keys=Object.keys(C.defaults);
    C.check(keysOnly(config,keys) && keys.every(k=>Object.hasOwn(config,k) || (legacy && k==='bitError')),
      '实验参数缺失或含未知字段');
    C.check(integer(now,C.endTime),'暂停时间超出实验范围');
    C.check(Array.isArray(commands) && commands.length<=maxCommands,'手动操作必须是数组且不超过 512 条');
    C.check(Array.isArray(events) && events.length>0 && events.length<=maxEvents,'日志条数无效');
    C.check(record(raw.stats) && Array.isArray(raw.packets) && raw.packets.length<=30,'缺少统计或原报记录异常');
    if (!legacy) {
      C.check(keysOnly(cursor,['before','order']) && cursor.before===events.length,'暂停位置与日志条数不一致');
    }
    // Lab validates all configuration values. Only configuration and verified commands drive it.
    const lab=new C.Lab(config);
    for (const cmd of commands) {
      C.check(keysOnly(cmd,['t','before','order','up']) && typeof cmd.up==='boolean' &&
        integer(cmd.t,now) && cmd.t<C.endTime && integer(cmd.before,events.length),'手动操作字段无效');
      seek(lab,cmd.t,cmd.before,cmd.order);
      lab.setPrimary(cmd.up);
    }
    seek(lab,now,events.length,cursor?.order,legacy);
    // Never copy imported messages, packets, route tables or statistics into the live model.
    for (let i=0;i<events.length;i++) {
      C.check(events[i]?.n===i && events[i]?.t===lab.log[i].t,'事件序号或时间与本机复算不一致');
    }
    C.check(raw.packets.length===lab.packets().length,'原报条数与本机复算不一致');
    return lab;
  }

  function restoreText(text) {
    C.check(typeof text==='string','日志必须是 JSON 文本');
    C.check(text.length<=maxBytes && new TextEncoder().encode(text).length<=maxBytes,'日志不能超过 32 MiB');
    let raw;
    try { raw=JSON.parse(text.replace(/^\uFEFF/,'')); }
    catch { throw new Error('JSON 格式错误，请选择本实验台导出的日志'); }
    return restore(raw);
  }
  C.Session=Object.freeze({restore,restoreText,maxBytes});
})();
