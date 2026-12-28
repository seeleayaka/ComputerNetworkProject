'use strict';
// Build a portable code walkthrough from the actual lesson sources and one verified run.
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../..');
const C=require('../server.cjs').loadCore();
const baseline=C.simulate(C.project());
const {metrics:m,events}=baseline;
const p=m.packets.find(x=>x.parts>0);
assert.equal(p.seq,13);
assert.deepEqual([m.sent,m.received,m.lost,m.fragments],[30,28,2,30]);
const split=events.find(e=>e.kind==='SPLIT'),h=split.fragments[1];
const trial=C.headerMath(h,h.ttl-1);
const fsec=n=>(n/1000).toFixed(3);
const text=x=>String(x).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const wb='workbench/';
function listing(file,match,end,label) {
  const name=file.endsWith('.cjs')?file:file+'.js';
  const lines=fs.readFileSync(path.join(root,name),'utf8').trimEnd().split(/\r?\n/);
  const start=lines.findIndex(l=>l.includes(match));
  assert.ok(start>=0,name+' '+match);
  const limit=typeof end==='number'?start+end:lines.findIndex((l,i)=>i>start && l.includes(end));
  assert.ok(limit>start,name+' '+end);
  const excerpt=lines.slice(start,limit);
  const offset=Math.min(...excerpt.filter(l=>l.trim()).map(l=>l.search(/\S/)));
  return '<details class="listing"><summary><b>'+text(label)+'</b>　<code>'+name+'　L'+(start+1)+'–'+limit+'</code></summary>'+
    '<pre>'+excerpt.map((l,i)=>'<span class="ln">'+(start+i+1)+'</span> '+text(l.slice(offset))).map(line=>line.trimEnd()).join('\n')+'</pre></details>';
}
function example(s,edit) {
  const spec=C.project();Object.assign(spec.settings,s);if (edit) edit(spec);
  const r=C.simulate(spec);
  return [r.metrics.received,r.metrics.lost,r.metrics.fragments];
}
const sections=[];
function chapter(id,title,body) {sections.push({id,title,body});}
chapter('map','如何解释自主实现',`
<p class="intro">在画布上改变拓扑或 MTU，系统重新生成设备、交换报文、执行转发，产生有时间戳的事件。每个移动信封都对应一条发送记录。关闭浏览器，命令行仍能复算完全相同的事件。</p>
<div class="diagram"><span>工程输入<small>设备 · 参数 · 操作</small></span><i>→</i><span>仿真后端<small>时钟 · RIP · 协议栈</small></span><i>→</i><span>事件记录<small>帧 · 路由 · 重组</small></span><i>→</i><span>动画与统计<small>游标 · 表格 · 曲线</small></span></div>
<h3>课程要求怎样落到程序里</h3>
<table><tr><th>原文位置</th><th>考核重点</th><th>可以现场操作的证据</th></tr>
<tr><td>§3.2 课题二</td><td>IP 首部、校验和、子网、路由转发、RIP、分片过程</td><td>点“分片”，点空中第二个信封，打开首部布局并逐字演算。改变 MTU 后复算。</td></tr>
<tr><td>表 4.1</td><td>架构、仿真、动画、后端和文档的成员分工</td><td>用同一个输入分别运行浏览器和独立 Node.js 后端，解释两个入口共用的内核。</td></tr>
<tr><td>表 4.2 目标 2</td><td>交换机与路由器关键问题的设计、实现和原理解释，权重 0.7</td><td>从空缓存看 ARP 与 MAC 学习。关闭 RIPv2，比较同网段与跨网段通信。</td></tr>
<tr><td>§4.2、§5.2.2</td><td>现场考核 40%，报告 60%。正文用原理、公式和图表阐述</td><td>保留自己的工程、逐包 CSV 和实验曲线，写明实验条件与指标口径。代码导读用于理解和调试。</td></tr></table>
<p>分工表没有限定必须使用 Web 服务器。工作台提供独立 Node.js 计算服务和命令行，离线版也能直接计算。Packet Tracer 工程可以复核路径和分片，Cisco 设备内部算法归属该软件。工作台不加载 .pkt 或预录实验结果。</p>
<div class="call">一次有区分力的验证是将 R2 → R3 的 MTU 改成 1500 B。等价拓扑仍要绕行，分片数随之变为零。接着关闭 RIP，两个远端网络失去通告，只有本地网络仍可交付。</div>
`);
chapter('topology','从画布生成设备',`
<p>设备记录包含编号、类型和位置。链路记录包含两个端点、传播时延、初始状态与两侧的出口 MTU。坐标只影响绘图。增加或删除连线时，构建器检查端口占用、重复地址与非法回路，再创建 Host、Switch、Router、Port 和 Link 实例。</p>
<h3>怎样让新增设备参与计算</h3>
<p>把交换机与主机视作并查集节点，沿以太网连线合并，路由器终止广播域。若一条新线把同一集合再次连起来，会构成二层环路。当前实现未模拟生成树，在运行前拒绝该连线。每个局域网至多使用一个路由器接口，多台交换机可以级联。路由器间自动生成 /30 点对点子网。</p>
<p>先保留手工设置的地址，再为缺省主机分配空闲地址，生成网卡和端口。自动分配发生在建模时，未模拟 DHCP 报文。新增设备后可在左栏选择新主机为源端，用“跟踪一包”检查真实转发。</p>
${listing(wb+'network','function inspectTopology','// Reserve explicit','广播域划分与拓扑校验')}
${listing(wb+'network','function buildNetwork','C.buildNetwork=','生成设备和链路')}
<h3>为什么拓扑改了以后还能演示自愈</h3>
<p>校园网只是一份初始工程。故障操作使用链路编号，设备不读取任何“主路答案”或“备用路径”。默认工程让较长分支先建立，再接通标为 warmLast 的主路，以便等价路径保留先前下一跳。选中其他故障点不会重新指定预热顺序。</p>
`);
chapter('clock','时钟与链路排队',`
<p>时钟把发送、接收、RIP 周期更新、超时、断链等任务按整数毫秒排序。同一时刻的任务按插入顺序执行。入队用二分定位，数组插入和出队移动元素，适合本实验的小规模设备。单次时钟事件可能产生多条日志。界面“单步”推进到下一个有记录的时刻。</p>
<div class="formula">发送起点 = max(报文就绪时刻, 该方向发送器空闲时刻)<br>序列化时延 / ms = ceil(8 × 帧字节数 / 链路速率 kbps)<br>到达时刻 = 发送起点 + 序列化时延 + 传播时延</div>
<p>每个方向有自己的先进先出队列。点对点接口先对 PPP 帧做字节转义和 FCS 校验码封装，再使用实际帧长计时。关闭链路时递增代次，先前排队或传输中的帧即使在恢复后才到达也不能复活。</p>
<table><tr><th>#13 在 R2 发出</th><th>IP 总长</th><th>实际 PPP 帧</th><th>排队</th><th>序列化</th><th>到达 R3</th></tr>
${events.filter(e=>e.kind==='TX' && e.seq===13 && e.from==='R2' && e.proto==='DATA').map(e=>'<tr><td>'+fsec(e.t)+' s</td><td>'+e.header.len+' B</td><td>'+e.frameBytes+' B</td><td>'+e.queued+' ms</td><td>'+e.serialization+' ms</td><td>'+fsec(e.t+e.delay)+' s</td></tr>').join('')}</table>
<p>两片 IP 长度相同，实际帧长可能相差一个字节，因为 PPP 会对内容中的特殊字节做转义。默认 PPP 为 256 kb/s，局域网为 1000 kb/s，每条线的传播时延为 50 ms。</p>
${listing('src/kernel','class Clock','class Port','按时刻入队与出队')}
${listing('src/kernel','const ready=this.clock.now','return true;', '全双工发送和到达回调')}
${listing('src/ppp','function ppp(', '// One bounded','PPP 封装和字节转义')}
`);
chapter('lan','子网、ARP 和交换',`
<div class="formula">本地网络号 = 源地址 AND 源掩码<br>目的网络号 = 目的地址 AND 同一掩码</div>
<p>源主机 PC-A 使用 192.168.10.10/24。访问图书馆主机 192.168.20.10 时，两个网络号分别是 192.168.10.0 和 192.168.20.0。因此下一跳是网关 192.168.10.1，IP 目的仍是 PC-B。若把 PC-A 错设成 /16，两者都得到 192.168.0.0，主机会在宿舍网段寻找 PC-B 的 MAC 并等待到超时。</p>
<p>ARP 缓存未命中时先缓存待发 IP 字节、广播请求，收到合法应答后再发送。交换机用入帧的源 MAC 学习端口，用目的 MAC 决定单播、泛洪或同端口过滤。点对点 PPP 直接发给邻居，链路上不广播 ARP。</p>
<p>在“协议计算 → 逐跳封装”点击同一原报的不同行，可以对照两段以太网的源和目的 MAC，并查看中间 PPP 的帧首、FCS 与排队时长。点击“定位到拓扑”可将游标移到该帧的实际发送时间。</p>
${listing('src/lan','send(seq,dst,size,ttl,df)','handleIp(port,p)','主机生成 UDP 和 IP 数据报')}
${listing('src/lan','class Switch','class Endpoint','按 MAC 转发')}
${listing('src/lan','resolve(port,target,packet)','sendIp(port,target,bytes)','ARP 等待队列与缓存')}
`);
const rx=events.find(e=>e.kind==='RIP_RX' && e.node==='R1' && e.t===m.routes[2].t);
assert.ok(rx.decisions.some(d=>d.reported===3 && d.candidate===4 && d.changed));
chapter('rip','距离向量与逐跳选路',`
<h3>RIP 维护表，转发时再查表</h3>
<p>每台路由器只掌握本机直连网和邻居通告。以距离向量算法为基础，对邻居 v 声明的网络 N 增加本地接口代价 1。上限 16 表示不可达。本模型将直连局域网的度量记为 1，故本地 R1 到 PC-B 的目标网络包含最后一段局域网，读数与仅数路由器之间的跳数相差 1。</p>
<div class="formula">候选距离 D(N, v) = min(16, 邻居通告值 + 1)<br>有效出口 = 活动端口上匹配目的地址、前缀最长的可达路由</div>
<p>同一下一跳上报变差也要接受，否则会一直使用故障路径。其他邻居必须严格更优才替代现有路径。等价时保留旧下一跳。路由器向学到路由的接口回告 16，避免二节点互相重复学习，这称为毒性逆转。变化立即触发通告，周期通告也能刷新与恢复路由。</p>
<table><tr><th>仿真时刻</th><th>R1 去 192.168.20.0/24</th><th>度量</th><th>原因</th></tr>
${m.routes.map((r,i)=>'<tr><td>'+fsec(r.t)+' s</td><td>'+(r.via?r.peer+' · '+r.via:'不可达')+'</td><td>'+r.metric+'</td><td>'+['预热完成，直达 R4','R1—R4 断开，本地立即撤销','R2 声明 3，加 1 得 4','R4 重连并通告 1，更短'][i]+'</td></tr>').join('')}</table>
<h3>为什么在 6.053 s 改道</h3>
<p>主链路在 5 s 断开，R2 已经有经 R3 的可达路由。第 6 s 的 R2 周期更新经 PPP 发送和传播，53 ms 后到达 R1。事件 #${rx.n} 将报文逐项解码。第一项对宿舍网毒性逆转，第二项通告图书馆网的度量 3。收到 16 的具体原因需要结合发送端日志判断，单看报文字节无法区分。</p>
<div class="hex"><small>R2 → R1　UDP 520 → 520　组地址 224.0.0.9　TTL 1　RIPv2 Response</small><code>${[0,4,24].map((a,i)=>rx.hex.split(' ').slice(a,[4,24,44][i]).join(' ')).join('<br>')}</code></div>
<p>首部 4 B，命令和版本均为 2。每项 20 B 依次为地址族 2 B、路由标记 2 B、网络地址 4 B、掩码 4 B、下一跳 4 B 和度量 4 B。报文内下一跳为 0，接收端采用邻居地址。每报最多 25 项，还受出口 MTU 限制。</p>
${listing('src/wire','function rip(entries)','Object.assign(C,','RIPv2 编码与解码')}
${listing('src/rip','announce(reason,','install(route,','周期通告、触发通告与毒性逆转')}
${listing('src/rip','applyEntry(port,src,e)','receiveRip(port,p)','逐项比较候选路径，安装或撤销')}
${listing('src/rip','install(route,','applyEntry(port,src,e)','超时失效与垃圾回收')}
${listing('src/rip','lookup(dst)','start(period)','最长前缀匹配')}
${listing('src/rip','handleIp(port,p)','Object.assign(C,','查出口，调用 IPv4 转发和封装')}
`);
const hex=n=>'0x'+C.hex(n,4);
const original=C.headerMath(h);
chapter('checksum','首部与校验和',`
<p>数据报使用 Uint8Array 储存字节，用 DataView 按网络字节序写入。原报 1500 B 由 20 B 无选项 IPv4 首部、8 B UDP 首部和 1472 B 应用数据构成。路由器收到报文先验证首部，再查表。每转发一跳只减一次 TTL，随后为每个输出包单独生成首部和校验和。</p>
<h3>#13 第二片的 20 B 首部</h3>
<div class="hex"><small>R2 → R3　总长 ${h.len} B　标识 ${h.id}　TTL ${h.ttl}　偏移 ${h.off}　MF 1</small><code>${h.hex}</code></div>
<p>将校验和位置清零。按 16 位大端字依次求和，把越过 16 位的进位加回低 16 位，最后逐位取反。接收端连同校验和一起求和应为 0xFFFF，取反后结果为零。这里仅覆盖 IPv4 首部，UDP 另做校验。</p>
<div class="formula">折叠和 = (临时和 AND 0xFFFF) + (临时和右移 16 位)<br>校验和 = 逐位取反(最终折叠和) AND 0xFFFF</div>
<table><tr><th>字节位置</th><th>16 位字</th><th>进位前</th><th>回卷后</th></tr>
${original.steps.map(s=>'<tr><td>'+s.offset+'–'+(s.offset+1)+'</td><td>'+hex(s.word)+'</td><td>'+hex(s.raw)+'</td><td>'+hex(s.sum)+'</td></tr>').join('')}</table>
<div class="call">原首部计算得到 ${hex(original.sum)}。将 TTL 从 62 改成 61，保留旧校验和，验证失败。用新首部重算得到 ${hex(trial.sum)}。在“协议计算 → IPv4 首部”可随时重做，试算只操作首部副本。</div>
${listing('src/ipv4','function pack({','function fields(','序列化首部与接收校验')}
${listing('src/wire','function checksum','// Reflected','逐字反码加法')}
${listing(wb+'model','function headerMath','Object.assign(C,','界面如何复用校验函数试算')}
`);
chapter('fragments','分片与目的端重组',`
<p>${fsec(p.sent)} s，PC-A 发原报 #13。沿 ${p.path.join(' → ')} 转发。R1 通过 MTU 1500 的出口交给 R2。到 ${fsec(split.t)} s，R2 的下一跳为 10.0.23.2，出接口 MTU 仅 620 B。此时 DF=0，才发生分片。接收端凭源、目的、协议、标识四元组归组。</p>
<div class="formula">原 IPv4 载荷 = 1500 − 20 = 1480 B<br>非末片载荷上限 = floor((620 − 20) / 8) × 8 = 600 B<br>片偏移字段 = 在原始 IP 载荷中的起始字节 / 8</div>
<table><tr><th>分片</th><th>原载荷范围</th><th>载荷</th><th>总长</th><th>偏移</th><th>MF</th><th>首部校验和</th></tr>
${split.fragments.map((f,i)=>'<tr><td>'+(i+1)+'</td><td>'+(8*f.off)+'–'+(8*f.off+f.len-21)+'</td><td>'+(f.len-20)+' B</td><td>'+f.len+' B</td><td>'+f.off+'</td><td>'+Number(f.mf)+'</td><td>'+hex(f.sum)+'</td></tr>').join('')}</table>
<p>同一原报的三片沿用标识 13。三片总长 1540 B，多出两个 20 B 首部。若后面出口仍更小，可对已有分片继续切分，新偏移要加上旧偏移，子片的最后一片继承原 MF。</p>
<h3>知道最后一片就能交付吗</h3>
<p>收到 MF 为 0 的片只能知道总边界。PC-B 按偏移排好区间，要求从 0 到末端连续无洞，忽略内容一致的重复片，遇到冲突或重叠就丢弃整组。完整后重建 IP 首部、验证 UDP 和应用载荷，${fsec(p.delivered)} s 仅向应用交付一次。缺片时从首个到达片起等 1000 ms，超时释放。</p>
<p>若 DF 为 1 且报文超长，转发设备丢包并尝试返回 ICMP 3/4，携带下一跳 MTU。转发前 TTL ≤ 1 则为 ICMP 11/0。无反向路由时差错报文可能无法返回。点击“丢弃首组的第 2 片”可观察等待和超时。</p>
${listing('src/ipv4','function forward(p, mtu)','const keyOf','TTL、DF 与分片切割')}
${listing('src/ipv4','const keyOf','// Quote','区间归组、重复与冲突检测')}
${listing('src/lan','handleIp(port,p) {','Object.assign(C,','目的主机超时与完整交付')}
`);
chapter('backend','独立后端和动画接口',`
<p>运行入口是 <code>simulate(spec)</code>。同一份纯计算模块既可在浏览器离线执行，也可由 Node.js 进程运行。独立版在本机 127.0.0.1 的 8791 端口提供静态界面和计算接口，前端将工程送到 <code>POST /api/run</code>。服务每次从工程重新建网，不共享上一轮设备，也不要求数据库或网络设备。</p>
<table><tr><th>数据</th><th>字段与用途</th></tr>
<tr><td>输入</td><td>version、topology.nodes / links、settings、actions。工程由自己编辑或从文件打开。服务接收 UTF-8 application/json，大小上限 1 MiB。</td></tr>
<tr><td>返回</td><td>spec 为规范化输入，plan 为编址与端口，initial 为预热快照，context 为统计上下文，end 是终点毫秒数。events 为有序事件流，metrics 为整轮统计。</td></tr>
<tr><td>事件</td><td>每条都有 n、t、kind、node、message。TX 带链路、收发端、延时与首部。RIP_RX 带报文字节、决策和发送端事件号。SPLIT、BUFFER、DELIVER 通过 seq 关联原报。</td></tr>
<tr><td>独立复算</td><td>从源码根目录打开终端，执行下行命令。对照结果的 metrics 与界面“运行到底”。可用自己的工程替换 campus.json。</td></tr></table>
<pre>node workbench/server.cjs --run workbench/examples/campus.json &gt; result.json</pre>
<h3>一条发送记录怎样变成动画</h3>
<p>引擎一次算完本轮。前端用时间游标截取已经发生的事件，叠加初始路由、ARP 和 MAC 快照。回退时从快照重算，避免提前显示未来的交付结果。暂停修改物理参数会重新执行，单纯拖动设备只改变坐标。</p>
<div class="formula">进度 u = clamp((游标毫秒数 − TX 时刻) / TX 时延, 0, 1)<br>绘制位置 = 起点 + u × (终点 − 起点)</div>
<p>信封在图标边缘之间插值，断链会清除在途显示。颜色标识当前转发表推导的通路，实际转发由逐跳日志证明。动画按浏览器刷新帧绘制，倍速只推进游标。小信封可能在高倍速下一闪而过，可暂停、单步或用“分片”定位。</p>
${listing(wb+'server.cjs','function loadCore()', 'function tooLarge()', 'Node.js 加载与浏览器一致的核心模块')}
${listing(wb+'server.cjs',"if (url==='/api/run')","if (req.method!=='GET')",'独立计算接口')}
${listing(wb+'model','function simulate(input)','// Project state','一次实验的预热、发送、故障注入与排空')}
${listing(wb+'model','function stateAt(run,time)','// Any later','从日志重建指定毫秒的设备状态')}
${listing(wb+'ui','async function load(spec','async function undo','前端工程装载和后端调用')}
${listing(wb+'ui','function frame(now)','function play(until','播放与时间游标')}
${listing(wb+'inspect','function frames(p)', 'function fragment(p)', '按原报关联链路帧与首部字段')}
${listing(wb+'canvas','function animate()', 'function clearWire()', '将事件插值成可点击的 SVG 信封')}
`);
const comparisons=[
  ['标准校园网',example({}),'主链故障期间第 11、12 号原报无路由'],
  ['R2 → R3 出口 MTU 1500 B',example({},s=>{s.topology.links.find(e=>e.id==='R2-R3').mtu=1500;}),'路径仍改变，整包通过'],
  ['DF 设为 1',example({df:true}),'改道后超长的 10 包另被丢弃，尝试报告 ICMP 3/4'],
  ['丢弃首组第 2 片',example({lose:true}),'第 13 号原报缺片，重组超时'],
  ['关闭 RIP 学习',example({rip:false}),'R1 没有去远端局域网的路由'],
  ['初始 TTL 设为 1',example({ttl:1}),'到第一台路由器即过期，ICMP 11/0']
];
chapter('evidence','对照实验和数据口径',`
<p>标准工程从 0.250 s 开始每 500 ms 发一次，持续 30 包。定位“运行到底 → 实验曲线”。下表由生成本页时的仿真程序直接复算。结果对应固定输入，修改工程后应使用新导出的数据。</p>
<table><tr><th>按发送时刻分组</th><th>发送</th><th>交付</th><th>丢失</th><th>生成片数</th></tr>
${m.phases.map((g,i)=>'<tr><td>'+['正常　t &lt; 5 s','断链　5 ≤ t &lt; 11 s','恢复　t ≥ 11 s'][i]+'</td><td>'+g.sent+'</td><td>'+g.received+'</td><td>'+g.lost+'</td><td>'+g.fragments+'</td></tr>').join('')}
<tr><th>合计</th><th>${m.sent}</th><th>${m.received}</th><th>${m.lost}</th><th>${m.fragments}</th></tr></table>
<ul>
<li><b>路由稳定耗时</b>从链路事件到源网关对目的地址最后一次切换到可达路由，并观察至少一个完整通告周期确认稳定。断开后 ${m.intervals[0].routeMs} ms，恢复后 ${m.intervals[1].routeMs} ms。该数值只代表此网关和目的地址。</li>
<li><b>采样业务中断</b>从本阶段首次失败原报的发送到其后首次成功交付。这里为 ${fsec(m.intervals[0].firstDelivered)} − ${fsec(m.intervals[0].firstFailed)} = ${fsec(m.intervals[0].outageMs)} s。受发包频率与传输时间影响。缺少完整样本时留空。</li>
<li><b>丢包率</b>按丢失原报 / 发送原报计算，整轮为 2 / 30 ≈ 6.67%。待决单列。分片数按每次分片动作生成的子片累加，普通整包计 0，逐跳重复转发不重复计数。</li>
</ul>
<h3>一次只改变一个条件</h3>
<table><tr><th>实验条件</th><th>交付</th><th>丢失</th><th>片数</th><th>观察结果</th></tr>
${comparisons.map(([label,values,note])=>'<tr><td>'+label+'</td>'+values.map(x=>'<td>'+x+'</td>').join('')+'<td>'+note+'</td></tr>').join('')}</table>
<p>“导出曲线 SVG”按当前游标生成路由、时延与收发时间线，适合插入报告。要导出全程，先选“查看整轮”。逐包 CSV 能在表格软件中重画曲线。事件 JSON 可复核报文字段和先后次序。可编辑工程只保存输入，打开时不读入先前的路由表或统计结果。</p>
${listing(wb+'charts','function timeline()', '// The exported figure', '以同一原报为单位连接收发时刻')}
${listing(wb+'metrics','function analyzeRun','function packetCsv','按发送阶段归组与迟到事件回填')}
`);
chapter('demo','三天排期与现场演示',`
<h3>三分钟操作顺序</h3>
<ol><li>打开“文件 → 标准校园网”，演示可拖动设备、连线、删除与撤销。左栏设置源端、目的端和出口参数，在“协议计算”说明两台主机的网络号与默认网关。</li>
<li>点“主路”和“断链”。看 R1 的路由表和底部 RIP 更新。点“分片”，打开“协议计算 → RIP 选路”，解释 R2 上报的 3 为什么变成本机的 4。</li>
<li>回到网络拓扑，点击第二个信封。用 600 ÷ 8 解释 75，打开 IPv4 首部，试减 TTL。切回分片与重组，按“下一次接收”到完整交付。</li>
<li>点“回切”和“运行到底”，查看曲线并导出。保持故障计划，改 R2 → R3 的出口 MTU 为 1500，再跑一轮。请听众判断路径与分片数各会怎样变化。</li></ol>
<table><tr><th>成员与模块</th><th>第 1 天　读代码与基线</th><th>第 2 天　独立改动和对照</th><th>第 3 天　验收和留证</th></tr>
<tr><td>1　架构与后端</td><td>复跑接口和时钟</td><td>调整速率与传播时延</td><td>提交工程、命令和对账结果</td></tr>
<tr><td>2　拓扑与二层</td><td>复现接线与地址分配</td><td>加交换机和主机，改掩码</td><td>对照 MAC、ARP 与失败日志</td></tr>
<tr><td>3　RIP 选路</td><td>手算报文和距离向量</td><td>改周期，分别断开不同链路</td><td>给出路由变化时间线</td></tr>
<tr><td>4　IPv4</td><td>复核首部和校验和</td><td>改 MTU、DF，注入一次缺片</td><td>核对各片和重组缓存</td></tr>
<tr><td>5　动画与统计</td><td>对齐事件和画面</td><td>核对分阶段 CSV 和图</td><td>组织演示、报告和分工签名</td></tr></table>
<p>建议每人留下自己实际修改和测试的记录。以上只作分工计划，报告署名、分工签字和学号需按实际情况填写。</p>
<h3>模型边界</h3>
<p>单源单目的 UDP 业务，最多 32 台设备、48 条链路、60 份原报。每台主机一个网口，一个局域网至多一个路由器接口，PPP 作为路由器间链路。默认 ARP 和路由预热，RIP 周期 2 s、超时 12 s、垃圾回收 8 s，采用立即触发、只通告局域网前缀、每前缀单一路由。没有实现认证、全套请求处理、生成树、拥塞控制协议或 IPv4 选项。时间为教学仿真值，与 Packet Tracer 或实体设备分别计量。</p>
<p>设备和报文在内存中运行。只需普通电脑、键鼠及现代 Edge 或 Chrome。浏览器离线版无需安装依赖，独立进程使用 Node.js 22 或更新版本。具体启动步骤见环境配置说明。</p>
<h3>设计依据与延伸阅读</h3>
<p>《计算机网络课程设计动员+成绩评定标准》§3.2、§4.1、§4.2、§5.2.2、表 4.1 和表 4.2。《计算机网络课程设计课题六七八参考资料》阅读器页序 2–3、42–48，参考字段组织和计算方法。代码清单从本地工程源码截取。</p>
<p>协议规范可查 RFC 791 §3.1–3.2（IPv4）、RFC 792（ICMP）、RFC 826（ARP）、RFC 1071（反码校验）、RFC 1662（PPP 帧）、RFC 2453 §3.4–3.10 和第 4 节（RIPv2）。本页和工作台均可离线使用。</p>
`);
const num=i=>String(i+1).padStart(2,'0');
const html=`<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>核心算法与代码导读 · 校园网实验台</title>
<style>
*{box-sizing:border-box}
:root{--ink:#20354a;--muted:#586c81;--border:#cbd5de;--blue:#1e5b96;--soft:#f2f6fa;color-scheme:light}
html{scroll-padding-top:65px}
body{margin:0;background:var(--soft);color:var(--ink);font:15px/1.85 "Microsoft YaHei","PingFang SC",sans-serif}
header{background:white;position:sticky;top:0;border-bottom:1px solid var(--border);z-index:2}
.bar{max-width:1180px;height:52px;margin:auto;display:flex;align-items:center;gap:14px;padding:0 22px}
.bar b{font-weight:600;color:var(--blue)}
.bar span{border-left:1px solid var(--border);padding-left:15px}
button{font:inherit;font-size:13px;color:var(--blue);border:1px solid #aac0d4;background:#f9fbfd;cursor:pointer;padding:3px 11px;border-radius:2px}
button:hover,summary:hover{background:#e7f0fa}
#all{margin-left:auto}
main{display:grid;max-width:1180px;margin:20px auto;grid-template-columns:225px minmax(0,1fr);gap:20px;padding:0 22px}
nav{position:sticky;top:72px;align-self:start;background:white;border:1px solid var(--border);padding:10px 0;max-height:calc(100vh - 90px);overflow:auto}
nav a{display:block;text-decoration:none;color:var(--ink);padding:7px 12px;font-size:14px;border-inline-start:3px solid transparent}
nav a:hover,nav a.current{background:#e8f1fa;border-inline-start-color:var(--blue);color:var(--blue)}
nav small,h2 small{color:var(--blue);margin-right:9px;font:14px Consolas,monospace}
article{min-width:0;background:white;border:1px solid var(--border);padding:26px 38px;overflow-wrap:anywhere}
h1,h2,h3{font-weight:600;line-height:1.52}
h1{font-size:25px;margin:0 0 2px}
.sub{color:var(--muted);font-size:13px;margin:0 0 22px}
h2{font-size:20px;margin:0 0 16px;border-top:1px solid var(--border);padding-top:22px}
h2 small{font-size:17px}
h3{font-size:16px;margin:22px 0 8px}
p{margin:10px 0 15px}
section{margin:0 0 28px}
ol,ul{padding-left:24px}
li{margin:8px 0}
.intro{font-size:16px}
.diagram{display:flex;align-items:center;justify-content:space-between;background:#f6f9fc;border:1px solid #dae3eb;padding:15px 8px;margin:18px 0;gap:4px}
.diagram span{flex:1;text-align:center;font-weight:600}
.diagram small,.hex small{display:block;color:var(--muted);font:13px/1.8 "Microsoft YaHei",sans-serif}
.diagram i{font-style:normal;color:var(--blue)}
table{width:100%;border-collapse:collapse;font-size:14px;margin:14px 0 18px;line-height:1.65}
section#map tr>:first-child{width:136px}section#map tr>:nth-child(2){width:31%}td,th{border:1px solid var(--border);padding:7px 10px;text-align:left;vertical-align:top}
th{font-weight:600;background:#edf3f8}tr:nth-child(odd) td{background:#fcfdff}
.call,.formula,.hex{border-inline-start:3px solid #5282ae;background:#f1f6fa;margin:16px 0;padding:12px 16px}
code,pre,.formula{font-family:Consolas,"Microsoft YaHei",monospace;color:#1b4d7a}
.hex code{letter-spacing:.03em;word-break:keep-all}
details{border:1px solid var(--border);margin:8px 0;background:#f8fafc;min-width:0}
summary{padding:7px 12px;cursor:pointer;font-size:14px;color:#274761}
summary b{font-weight:500}summary code{font-size:13px}
pre{padding:12px 14px;font-size:13px;line-height:1.7;border:1px solid var(--border);background:#f6f8fa;overflow:auto;color:#20374f}
details pre{border-width:1px 0 0;margin:0;max-height:480px;background:#fff}
.ln{display:inline-block;width:28px;text-align:right;user-select:none;color:#738397;font-size:12px;margin-right:6px;border-right:1px solid #dce4ec;padding-right:6px}
@media(max-width:920px){
main{display:block;padding:0 9px;margin:10px auto}nav{position:static;max-height:none;display:grid;grid-template-columns:1fr 1fr;margin-bottom:10px}
nav a{padding:4px 8px;font-size:13px}article{padding:18px}td,th{padding:6px}table{font-size:13px}
}
@media(max-width:580px){
.bar{padding:0 12px;gap:6px}.bar span{display:none}
.diagram{display:grid;grid-template-columns:1fr 1fr;gap:14px 4px}.diagram i{display:none}
h1{font-size:21px}article{padding:15px 12px}.wide{overflow:auto}table{min-width:500px}summary code{display:block;padding-left:18px}
}
@media print{
@page{size:A4;margin:16mm}
body{font-size:11pt;background:white}header,nav,details{display:none}main,article{display:block;margin:0;padding:0;border:0}
h1,h2,h3{break-after:avoid}tr,.diagram,.formula,.hex,.call{break-inside:avoid}pre{white-space:pre-wrap}table{font-size:10pt}section{margin-bottom:18px}
}
</style>
</head>
<body>
<header><div class="bar"><b>校园网实验台</b><span>算法与源码</span><button id="all">展开全部代码</button><button id="print" title="打印原理、公式和实验表，不含源代码">打印原理</button></div></header>
<main>
<nav aria-label="章节目录">${sections.map(({id,title},i)=>'<a href="#'+id+'"><small>'+num(i)+'</small>'+title+'</a>').join('')}</nav>
<article>
<h1>校园网链路自愈与 IPv4 分片</h1>
<p class="sub">核心算法与代码导读　·　标准校园网　·　各节末可展开源码，行号对应源码包</p>
${sections.map(({id,title,body},i)=>'<section id="'+id+'"><h2><small>'+num(i)+'</small>'+title+'</h2>'+body.replaceAll('<table>','<div class="wide"><table>').replaceAll('</table>','</table></div>')+'</section>').join('\n')}
</article></main>
<script>
const all=document.getElementById('all'),items=Array.from(document.querySelectorAll('details'));
function sync(){all.textContent=items.every(d=>d.open)?'折叠全部代码':'展开全部代码';}
all.onclick=()=>{const show=items.some(d=>!d.open);items.forEach(d=>d.open=show);sync();};
items.forEach(d=>d.addEventListener('toggle',sync));
document.getElementById('print').onclick=()=>window.print();
const links=Array.from(document.querySelectorAll('nav a')),sections=Array.from(document.querySelectorAll('section'));
function highlight(){
  const y=document.documentElement.scrollHeight-innerHeight-scrollY;
  const id=y<2?sections.length-1:Math.max(0,sections.findLastIndex(s=>s.getBoundingClientRect().top<=110));
  links.forEach((link,i)=>link.classList.toggle('current',i===id));
}
window.addEventListener('scroll',highlight,{passive:true});highlight();
</script>
</body></html>
`;
const filename=path.join(root,'workbench/design.html');
if (process.argv.includes('--check')) {
  assert.ok(fs.readFileSync(filename,'utf8').replaceAll('\r\n','\n')===html,'代码导读需要更新，请运行 node workbench/tools/guide.cjs');
} else fs.writeFileSync(filename,html);
console.log('代码导读已核对，'+sections.length+' 节，'+(html.match(/<details /g)||[]).length+' 处代码。');
