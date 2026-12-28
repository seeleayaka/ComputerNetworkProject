'use strict';
// This module renders excerpts from the recorded routes. Nothing is sent to the network.
(function () {
  const desktop={
    'PC-A':[60,86], S1:[173,86], R1:[288,86], R4:[532,86], S2:[647,86], 'PC-B':[760,86],
    R2:[227,208], R3:[593,208]
  };
  const edges=[['PC-A','S1'],['S1','R1'],['R1','R4'],['R4','S2'],['S2','PC-B'],
    ['R1','R2'],['R2','R3'],['R3','R4']];
  const icons={
    pc:'<rect x="-14" y="-11" width="28" height="18" rx="2"/><path d="M-9 12H9M0 7v5M-10 3h20"/>',
    sw:'<rect x="-18" y="-10" width="36" height="20" rx="3"/><path d="M-12-4H1l-3-3M12-4H8M12 4H-1l3 3M-12 4h4"/>',
    r:'<path d="M-4-4l-7-7m0 7v-7h7M4-4l7-7m-7 0h7v7M-11 11l7-7m0 7V4h-7M11 11 4 4m7 0H4v7"/>'
  };
  function chart(container,{path,broken=false,active=[],timed=false,dropped=false}) {
    const narrow=matchMedia('(max-width: 540px)').matches;
    const nodes=narrow?{
      'PC-A':[30,86],S1:[91,86],R1:[153,86],R4:[287,86],S2:[349,86],'PC-B':[410,86],
      R2:[90,208],R3:[350,208]
    }:desktop;
    const cx=narrow?220:410;
    const green='#00796c',blue='#1d63ad',amber='#a65314',red='#c34933',grey='#8499ad';
    const routeColor=dropped?red:path.includes('R2')?green:blue;
    const label=(x,y,t,color='#46627b',size=15,weight=500)=>
      '<text x="'+x+'" y="'+y+'" fill="'+color+'" font-size="'+size+'" font-weight="'+weight+'">'+t+'</text>';
    let html='<svg viewBox="0 0 '+(2*cx)+' 254" role="img" aria-label="当前路径 '+path.join(' 到 ')+
      (broken?'，R1 与 R4 之间主链路关闭':'')+'" text-anchor="middle">';
    if (narrow) {
      html+='<rect x="1" y="14" width="119" height="132" rx="16" fill="#edf5ff"/>'+
        '<rect x="320" y="14" width="119" height="132" rx="16" fill="#e4f7f1"/>'+
        label(60,44,'宿舍区',blue,18,600)+label(379,44,'图书馆',green,18,600);
    } else html+='<rect x="6" y="17" width="218" height="132" rx="16" fill="#edf5ff" stroke="#ccdeef"/>'+
      '<rect x="596" y="17" width="218" height="132" rx="16" fill="#e4f7f1" stroke="#c2e7dc"/>'+
      label(115,43,'宿舍区 · 192.168.10.0/24','#245882',15,600)+label(705,43,'图书馆 · 192.168.20.0/24','#186759',15,600);
    for (const [a,b] of edges) {
      const [x,y]=nodes[a],[u,v]=nodes[b];
      const ia=path.indexOf(a),ib=path.indexOf(b);
      const on=ia!==-1&&ib!==-1&&Math.abs(ia-ib)===1;
      const down=broken&&a==='R1'&&b==='R4';
      const midX=(x+u)/2,midY=(y+v)/2,angle=Math.atan2(v-y,u-x)*180/Math.PI+(ia>ib?180:0);
      const color=down?red:on?routeColor:'#b6c6d4';
      const hot=active.some(([,from,to])=>(from===a&&to===b)||(from===b&&to===a));
      if (hot) html+='<path d="M'+x+' '+y+'L'+u+' '+v+'" stroke="#ffd689" stroke-width="12" stroke-linecap="round"/>';
      html+='<path d="M'+x+' '+y+'L'+u+' '+v+'" stroke="'+color+'" stroke-width="'+(on?3.5:2.6)+'"'+
        (on?'':' stroke-dasharray="7 5"')+'/>';
      if (on) html+='<path d="M-5-7L6 0l-11 7z" fill="'+color+'" transform="translate('+midX+' '+midY+') rotate('+angle+')"/>';
      if (down) html+='<g transform="translate('+cx+' 86)"><circle r="14" fill="#ffede8"/>'+
        '<path d="M-5-5 5 5M-5 5 5-5" stroke="'+red+'" stroke-width="3" stroke-linecap="round"/></g>';
    }
    html+=label(cx,37,broken?'主链路已断开':'主链路 · MTU 1500 B',broken?red:blue,17,650)+
      label(cx,58,narrow?'G0/1 ↔ G0/1':'R1 G0/1 ↔ R4 G0/1','#577087',14)+
      label(cx,157,'备用链路 · R2 G0/1 出口',amber,16,650)+
      label(cx,181,'IP MTU 620 B',amber,16,600);
    for (const [id,[x,y]] of Object.entries(nodes)) {
      const shape=id.startsWith('PC')?'pc':id[0]==='R'?'r':'sw';
      const live=path.includes(id);
      const color=live?routeColor:grey;
      const hit=active.some(([,from,to])=>to===id);
      html+='<g transform="translate('+x+' '+y+') scale('+(narrow?0.76:1)+')">';
      if (hit) html+='<circle r="31" fill="#ffe9b6" stroke="#e4a242" stroke-width="2.5"/>';
      const fill=live?color:'#f5f8fb';
      html+=shape==='r'?'<circle r="22" fill="'+fill+'" stroke="'+color+'" stroke-width="1.6"/>':
        '<rect x="-25" y="-21" width="50" height="42" rx="10" fill="'+fill+'" stroke="'+color+'" stroke-width="1.6"/>';
      html+='<g fill="none" stroke="'+(live?'white':grey)+'" stroke-width="2" stroke-linejoin="round" stroke-linecap="round">'+icons[shape]+'</g></g>';
      const dx=id==='R1'?16:id==='R4'?-16:0;
      html+=label(x+(narrow?dx*.48:dx),y+(narrow?38:42),id,live?'#173752':'#597089',17,700);
    }
    if (dropped) html+=label(narrow?150:288,63,'丢弃',red,16,700);
    if (timed) html+=label(cx,244,'橙色标记为当前事件','#84602f',14);
    container.innerHTML=html+'</svg>';
  }
  window.PTMap=chart;
})();
