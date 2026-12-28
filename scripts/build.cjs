'use strict';
// Bundle the same local resources as index.html, including the printable design.
const fs=require('node:fs');
const path=require('node:path');
const root=path.resolve(__dirname,'..');
const read=file=>fs.readFileSync(path.join(root,file),'utf8').replace(/\r\n/g,'\n');
const scripts=[];
let html=read('index.html')
  .replace(/<link rel="stylesheet" href="([\w-]+\.css)">/g,(_,file)=>{
    const css=read(file);
    if (/<\/style/i.test(css)) throw new Error('样式包含意外的结束标签');
    return '<style>\n'+css+'\n</style>';
  })
  .replace(/<script defer src="(src\/[\w-]+\.js)"><\/script>/g,(_,file)=>{
    const js=read(file);
    if (/<\/script/i.test(js)) throw new Error('脚本包含意外的结束标签');
    scripts.push('<script>\n'+js+'\n</script>');
    return '';
  });
const pdf=fs.readFileSync(path.join(root,'系统设计说明书.pdf')).toString('base64');
const inline=[
  '<script>',
  '(() => {',
  '  const raw=atob("'+pdf+'");',
  '  const bytes=Uint8Array.from(raw,c=>c.charCodeAt(0));',
  '  const file=new Blob([bytes],{type:"application/pdf"});',
  '  document.getElementById("design").href=URL.createObjectURL(file);',
  '})();',
  '</script>'
].join('\n');
html=html.replace('href="系统设计说明书.pdf"','id="design" href="#"')
  .replace('</body>',()=>scripts.join('\n')+'\n'+inline+'\n</body>');
if (!html.includes('id="design"') || /<(?:script|link)\b[^>]*\b(?:src|href)=/i.test(html)) {
  throw new Error('仍有外部依赖，请检查 index.html');
}
const target=path.join(root,'dist','校园网实验台.html');
fs.mkdirSync(path.dirname(target),{recursive:true});
fs.writeFileSync(target,html,'utf8');
console.log('单文件离线版已生成　'+target);
