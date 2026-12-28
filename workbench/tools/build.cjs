'use strict';
// Bundle only local files. Imported projects always contain inputs, never a recorded run.
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const C=require('../server.cjs').loadCore();
const folder=path.resolve(__dirname,'..');
const read=file=>fs.readFileSync(path.resolve(folder,file),'utf8').replaceAll('\r\n','\n');
const checking=process.argv.includes('--check');
require('./guide.cjs');
require('../charts.js');

function fixture(name,content) {
  const file=path.resolve(folder,'examples',name);
  if (checking) {
    assert.ok(fs.readFileSync(file,'utf8')===content,'样例需要更新，请运行 node workbench/tools/build.cjs');
  } else {
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,content);
  }
}
for (const name of ['campus','teaching','lan','dual']) {
  const spec=C.project(name);
  fixture(name+'.json',JSON.stringify(spec,null,2)+'\n');
  if (name==='campus') {
    const run=C.simulate(spec);
    fixture('packets.csv',C.packetCsv(run.metrics));
    fixture('measurements.svg',C.plotFigure(run));
  }
}

const scripts=[];
let html=read('index.html')
  .replace('<link rel="stylesheet" href="classroom.css">',()=>'<style>\n'+read('classroom.css')+'</style>')
  .replace('<link rel="stylesheet" href="ui.css">',()=>'<style>\n'+read('ui.css')+'</style>')
  .replace(/\s*<script defer src="([^"]+)"><\/script>/g,(_,file)=>{
    assert.match(file,/^(?:\.\.\/src\/)?[a-z0-9]+\.js$/);
    const code=read(file);
    assert.doesNotMatch(code,/<\/script\b/i);
    scripts.push('<script>\n'+code+'\n</script>');
    return '';
  });
assert.equal(scripts.length,16);
const guide=Buffer.from(read('design.html'),'utf8').toString('base64');
scripts.push('<script>\n(() => {\n'+
  "  const bytes=Uint8Array.from(atob('"+guide+"'),c=>c.charCodeAt(0));\n"+
  "  const blob=new Blob([bytes],{type:'text/html;charset=utf-8'});\n"+
  "  document.getElementById('design').href=URL.createObjectURL(blob);\n"+
  '})();\n</script>');
html=html.replace('</body>',()=>scripts.join('\n')+'\n</body>');
assert.doesNotMatch(html,/<script[^>]*\bsrc=|<link rel="stylesheet"/i);
if (!checking) {
  const dest=path.resolve(folder,'../dist/校园网仿真工作台.html');
  fs.mkdirSync(path.dirname(dest),{recursive:true});
  fs.writeFileSync(dest,html);
  fs.writeFileSync(path.join(path.dirname(dest),'七路由器双故障演示.html'),
    html.replace("if(location.hash==='#demo') tour();","tour();"));
  fs.writeFileSync(path.join(path.dirname(dest),'网络层动画实验.html'),html.replace('<body>','<body data-lessons>'));
  console.log('已生成 '+path.basename(dest)+'，包括离线代码导读。');
} else console.log('标准工程、扩容工程、ARP 工程和逐包 CSV 已核对。');
