# NetLab · Python 可编程网络实验平台

默认进入自由实验。可以从空白画布搭网，也可以直接打开「协议库」做单层测试。只看路由通告或链路故障时，实验输入可以留空。

| 我想做什么 | 从哪里开始 | 看什么 |
| --- | --- | --- |
| 观察交换机学习 | 网络工作台 → 批量添加。放 3 台主机和 1 台交换机，接好线，按 V 回到选择工具。点 H1 → 发送数据 → 以太网帧 → 在图中选 H2 → 立即发送。 | 点 S1 看 MAC 表。再发 H2 到 H1、H1 到 H2，比较第一次和第三次的出口。 |
| 自己设计实验 | 实验编排 → 实验输入 → 选择实验目标。选最高层和协议，按需选配下层。 | 查看相应的比特、帧或主机任务。只观察 RIP 时用 PPP 连接路由器，不用添加主动输入。 |
| 模拟故障 | 实验编排 → 时序与故障。用「新增动作」切换整条线路。新版服务还可「添加动态操作」。 | 看端口通断、单向阻断、协议停用与恢复、ARP 清表的生效时刻和结果。 |
| 重写协议 | 协议库 → 单层测试 → 选协议 → 复制编辑。回到网络工作台，点设备 → 本机协议。 | 在固定接口内改写 Python，为设备和角色指定版本。详见[协议编程示例](docs/python-lab/extensions.md)。 |
| 看实际运行过程 | 运行后点「分步动画」，或到「仪表查看」选择设备和观测项。 | 可逐事件回退。动画中点「定位到工作台」跳转到所选事件，按 Esc 保持原位置。 |
| 复用实验 | 实验编排 → 管理编排。同一张网可放多套输入和故障。 | 「保存网络拓扑」只带走设备、端口、接线和布局，「保存网络快照」带走配置、程序和编排，「保存实验记录」保留该轮回放。 |

顶栏右侧切换四个页面，网络工作台的运行、撤销、缩放和属性开关在画布右上角。左栏「实验目录 → 本地文件夹 → 选择本地文件夹」可关联本机的「NetLab实验目录」。未关联时默认保留浏览器副本，保存时同时下载。多选导入先归类，打开时再核验。详见[三类文件和兼容范围](docs/python-lab/redesign/workbench-integration.md#交给同学时保存什么)。

点工程名下的文字可单独**标注研究重点**。例如用 UDP 驱动网络，标注要研究的是网络层 RIP 切换。分享给其他人继续编辑时请保存网络快照。标注不会改变输入或执行顺序。

[统一版入口、文件兼容与联调记录](docs/python-lab/redesign/workbench-integration.md) · [重构前的基准版复测](docs/python-lab/redesign/acceptance.md)

**统一版从 `main` 获取。** [下载源码 ZIP](https://github.com/seeleayaka/ComputerNetworkProject/archive/refs/heads/main.zip) 或克隆默认分支即可获得内核、标准协议、场景、五层仪表、真实回放和 11 节教学实验。旧的开发分支与演示分支用于追溯。

## 第一次运行

Windows 需要 Python 3.12、Node.js 22 或以上版本。解压后在含 `netsim` 和 `studio` 的目录打开 PowerShell。首次安装依赖需要网络或本地缓存。

```powershell
py -3.12 -m venv .venv
$py = ".\.venv\Scripts\python.exe"
& $py -m pip install -r requirements-dev.lock
npm.cmd --prefix studio ci --ignore-scripts --no-audit --no-fund
npm.cmd --prefix studio run build
```

仅查看示例可直接打开构建生成的 `studio/dist/index.html`。要编辑并运行自己的实验，先审阅本地程序。Python 代码会以当前账户权限执行。信任后启动本机服务，访问 [NetLab 工作台](http://127.0.0.1:8792/)。

```powershell
.\.venv\Scripts\python.exe -m netsim serve --stack protocols --trusted-local --port 8792
```

1. 点左侧「实验目录 → 实验记录 → 校园网故障切换」再点播放。要修改实验，可在空白画布点「快速选择 → 网络快照」。只想复用接线则选「网络拓扑」。
2. 点左上角「NetLab → 教学实验」，在 11 个课题中选一课。看完原理后点「开始搭建」，从空白画布按提示接线、配置、运行并核对结果。左上角书本表示教学，点「NetLab → 自由实验」可继续原草稿。回放栏的「分步动画」只跟踪本轮实验。
3. 新工程默认开启完整记录。要补采旧工程，在「实验编排 → 时序与故障 → 实验准备与记录设置」开启「完整记录（含内置处理）」，重新运行。

**[四人测试目录](docs/python-lab/team-tests/README.md)** · [新版使用报告](docs/python-lab/team-tests/使用报告.md) · [44 组样例与预期结果](docs/python-lab/team-tests/样例索引.md) · [生成离线检查表与配套样例](tests/studio/team/README.md)

**[当前工作台与联调验收](docs/python-lab/redesign/workbench-integration.md)** · [从源码复测](docs/python-lab/source.md) · [整版联调和打包](docs/python-lab/integration.md) · [旧版逐键手册与八个实验](docs/python-lab/web-guide.md)

## 设计与实验

[工作台 UI 规范与提交前检查](docs/python-lab/ui/README.md) · 界面布局、控件、五层图表、动画配色和数据来源。

**[408 五层实验](docs/python-lab/five-layers.md)** · [逐设备配置协议](docs/python-lab/device-roles.md) · **[启动与三组上手实验](docs/python-lab/handoff.md)** · [从空白复现课题二](docs/python-lab/acceptance.md) · [编辑步骤与传值](contracts/v1/experiments/README.md) · [对比参数](docs/python-lab/studies.md)

**[第二版开发规划](docs/python-lab/iteration-2.md)** · 协议独立复测、跨层组合和整网实验的范围、分工、七日安排与验收依据。

**开发组从这里同步**　[当前设计](docs/python-lab/README.md) · [协议编程与服务接口](docs/python-lab/protocols.md) · [多模块联调](docs/python-lab/module-tests.md) · [机器可读回调目录](contracts/v1/protocol-catalog.json)

完整目录有 10 种协议或编码服务、20 个角色、22 个回调。标准库保留原有的 16 个角色，物理层和 DNS 模板另带 4 个角色。每台设备可分别继承、换版本或关闭支持的角色。零设备时从「协议库 → 单层测试」直接做同层实验。整网运行时开启完整记录，按层、按设备、按业务查实际输入和输出。

**[最新联调说明](docs/python-lab/integration.md)** · [双网段输入](contracts/v1/examples/direct.project.json) · [校园网输入](contracts/v1/examples/campus.project.json) · [源码环境](docs/python-lab/source.md) · [Windows 操作说明](docs/python-lab/portable.md)

**[设备与协议模块](docs/python-lab/runtime.md)** · **[按提交复测 A+C](docs/python-lab/ac.md)**。在 Git 克隆中运行 `python -m netsim.integration --with-studio` 核对三个模块的提交。统一版默认锁定同一提交。审阅后，`python -m netsim.integration --with-studio --verify --trusted-local` 会在新目录导出并验证完整工作台。

`python -m netsim check PROJECT` 可检查三类设备、地址分配、单向 MTU 和定时故障。检查过程中不会执行工程脚本。`report` 和 `compare` 可从已有回放查看逐包 CSV、时段统计和首处差异。

**[接口总览与启动命令](contracts/v1/README.md)** · [B 读取回放样例](contracts/v1/examples/README.md) · [C 接入 Python 回调](netsim/api/README.md)

**[在本机运行三主机对照实验](docs/python-lab/d2.md)**。用同一份拓扑和流量，改写交换机的 Python 决策就能改变第三台 PC 收到的帧。内核根据实际字节、速率、传播时延和队列计算结果。

安装[开发依赖](contracts/v1/README.md#复现环境)并检查工程内的程序后，在仓库根目录运行以下命令。工作进程拥有当前用户权限，只运行可信代码。

```powershell
.\.venv\Scripts\python.exe -m netsim run contracts/v1/examples/lan3.project.json --stack protocols --trusted-local
```

**[从这里阅读完整方案](docs/python-lab/README.md)** · [五人分工与七天排期](docs/python-lab/team.md) · [三个 Codex 的协作约定](AGENTS.md) · [验收与答辩](docs/python-lab/acceptance.md)

新方案以课题二「网络层工作机制分析」为主线。学生在一台电脑的一个页面上从空白画布开始，自选 PC、交换机和路由器的数量，逐端口接线、编写 Python 程序，观察交换、选路、分片和交付过程。下方工作台的运行说明、实验数据和旧分支流程只适用于原版。

## 历史原型 · 自研校园网实验台

**[下载工作台分支 ZIP](https://github.com/seeleayaka/ComputerNetworkProject/archive/refs/heads/feature/simulation-workbench.zip)**　[观看或下载 71 秒演示](workbench/media/demo.mp4)　[查看源码分工与实验步骤](workbench/README.md)

完整解压后用 Edge 或 Chrome 打开 **[workbench/index.html](workbench/index.html)**。点“分片”，再点偏移为 75 的信封，即可查看第 13 号数据报的首部、分片和重组。初次演示无需安装依赖。

![校园网实验台中主链路断开，R2 正将三个 IPv4 分片发送给 R3](workbench/media/workbench.png)

### 参与开发

已有本地仓库的同学可以先执行 `git fetch origin`，再从 `origin/feature/simulation-workbench` 新建个人分支。首次下载可在终端执行以下命令。

```sh
git clone --branch feature/simulation-workbench https://github.com/seeleayaka/ComputerNetworkProject.git
cd ComputerNetworkProject
git switch -c my-lab-change
```

拓扑与界面在 [workbench](workbench/)，共享协议实现在 [src](src/)。如果要运行独立后端，请安装 Node.js 22 或更新版本，执行 `npm run studio`，也可在 Windows 双击 [启动仿真后端.cmd](workbench/启动仿真后端.cmd)。改完源码后运行 `npm run build:studio` 更新代码导读与样例，再用 `npm run test:studio` 复测。

推送个人分支后，请将合并请求的目标选为 `feature/simulation-workbench`。没有原仓库写权限时可先 Fork，取消仅复制默认分支的选项，在个人仓库中修改后提交合并请求。

- [使用与源码入口](workbench/README.md) · [核心算法与实际源码](workbench/design.html) · [项目计划书与核心设计](workbench/项目计划书与核心设计.docx) · [环境说明](workbench/环境配置说明.txt)
- [标准工程](workbench/examples/campus.json) · [本版逐包数据](workbench/examples/packets.csv) · [路由与收发曲线](workbench/examples/measurements.svg)

默认工作台的路由切换时刻是 6.053 s 和 11.053 s。下方 Cisco 工程与早期仿真器仅供独立对照，计时与流量模型分别说明。

## Cisco Packet Tracer 校园网实验台

**要拖动、增删主机、交换机和路由器，请先打开 [自由布局版 Campus-Free.pkt](packet-tracer/Campus-Free.pkt)。** 现场演示从 [主工程 Campus-RIP.pkt](packet-tracer/Campus-RIP.pkt) 开始。在此分支选择 **Code → Download ZIP**，完整解压后进入 [packet-tracer](packet-tracer/) 目录。五份工程均已在 Cisco Packet Tracer 9.0.1.0858 中验证。

![故障切换路径与三片示意](packet-tracer/atlas/topology.svg)

- [工程入口与复测步骤](packet-tracer/README.md) · [拓扑接线与扩容](packet-tracer/BUILD.md) · [六页实验手册与三天计划](packet-tracer/handbook.pdf)
- [预置断链](packet-tracer/Campus-Failover.pkt) · [教学楼扩容](packet-tracer/Campus-RIP-Teaching.pkt) · [周期测量](packet-tracer/Campus-Measure.pkt)
- [离线分析页](packet-tracer/companion/index.html) 请在解压后用浏览器打开。可回放仿真记录、计算片偏移与校验和，并导出自己的复测结果。拓扑操作在 .pkt 内完成。

新实验使用 Packet Tracer 的以太网、RIPv2 和 ICMP，采用仿真面板的时钟。[三阶段测量](packet-tracer/evidence/transitions.md)和[双向路由观测](packet-tracer/evidence/gateways.md)独立计时。下方保留早期 JavaScript 实现及其简化时钟、PPP 和 UDP 样例，实验参数和统计值分别使用。

## 早期 JavaScript 仿真版

**先完整解压，在 Edge 或 Chrome 中打开 [index.html](index.html)。** 打开时停在 0.350 仿真秒，已完成首包交付。主机、交换机、路由器和线缆均由本地 JavaScript 对象实现。运行时不访问真实网卡，不依赖服务器、外网、数据库、管理员权限或专用网络设备。

[详细设计 PDF](系统设计说明书.pdf) 共 11 页，配有拓扑、地址表、事件接口、协议算例、五人分工、实验记录和课程资料页码。[同源 HTML](系统设计说明书.html) 可用文本编辑器修改。用浏览器的打印功能保存为 PDF 时，选择 A4、无边距、原始比例、背景图形，关闭浏览器页眉页脚。

### 快速复现

1. 点“绕行”，查看第 13 号原报。点“链路帧”可以核对 620 B 的 IP 分片为何在线路上占用 633 B。
2. 点第二片校验和 0xBAC4，在首部副本上试减 TTL，再重算得到 0xBBC4。关闭弹窗后原记录仍为 0xBAC4。
3. 在“RIP 更新”中选择接收路由器、目的前缀和历史通告。打开“报文字节与决策”核对原路由、候选度量、处理结果与原因。
4. 打开“阶段分析”，选择“跑完本轮并刷新”，可下载 CSV 或点击图中的序号定位原报。参考 [统计口径](docs/analysis.md)。
5. 在“对照实验”选择“PPP 单帧误码”，检查第 13 号原报的“链路帧”。首部字节 45 变为 44，R3 校验失败并丢弃，B 等待重组直至超时。参考 [PPP 帧格式](docs/ppp.md)。

## 现场演示顺序

| 操作 | 观察与解释 |
|---|---|
| 复位，选 0.05×，开始或单步 | 蓝色标记只在业务报文传输期间出现。绿色线是设备当前可用路径。一次单步只处理一个队列事件，同一毫秒可能包含多个事件。 |
| 正常 → 逐跳记录 → A、S1、R1 | 查看按位与、下一跳、以太网地址及 TTL。点拓扑中的交换机查 MAC 表，点主机查 ARP 缓存。要从空缓存演示，先在实验参数勾选“冷启动 ARP”。 |
| 断链 → RIP 更新 | 看 R1 到 192.168.20.0/24 的本地度量变为 16。此时第 11 号原报因无路由丢弃。 |
| 绕行 → 逐跳记录 → 逐跳播放 | 默认第 13 号原报从 A 经 S1、R1、R2、R3、R4、S2 到 B。点 R2 看分片计算，点 B 看重组覆盖范围。回放按事件时刻分组，每组停留 1.5 秒，屏幕停留时间不参与统计。 |
| 关闭逐跳记录，点第二片校验和 | 核对总长 620 B、偏移 75、MF 为 1、TTL 为 62、出口首部校验和 0xBAC4。 |
| RIP 更新 → 报文字节 | 6.010 秒收到 R2 的通告。邻居通告 3，本地加 1 得 4。距出口 R4 的链路数为 3。 |
| 回切 → 跑完 → 导出日志 | R1 在 11.010 秒重新选用 R4。全程发送 30 个原报，交付 28 个，丢失第 11、12 号，10 个原报共生成 30 片。 |
| 对照实验 → 漏一次 RIP | R2 到 R1 的首条故障后通告被丢弃，R1 选路耗时从 1.010 变为 3.010 仿真秒。用 MTU 1500 组验证选路时间不变却不再分片。 |

“断链”“绕行”“回切”按当前参数重新执行并查找对应记录。手动按钮只切换 R1–R4，并取消本轮剩余定时操作。复位会重建当前配置。恢复标准实验请选“实验参数 → 填入默认值 → 应用并复位”。对照实验的八组条件始终以默认参数独立运行，点击组名会切换到该组的最终状态。

### 继续上次实验

“导出日志”保存当前配置、队列游标、手动操作、事件和统计。“导入日志”只读取本地 JSON 文件，重新执行操作后核对序号、时刻与游标，不直接载入文件中的路由表或统计结果。还原后可以继续单步或播放。格式错误会保留当前实验。

支持最多 32 MiB、512 条手动操作和 65536 条事件。新版日志精确定位到队列事件。旧版日志缺少游标，同一毫秒存在多个无输出事件时，只能恢复到首个匹配的日志位置。

## 代码入口

| 文件 | 职责 |
|---|---|
| [src/wire.js](src/wire.js) | 地址、掩码、反码和、Ethernet II、CRC、ARP、UDP、RIP 编解码 |
| [src/ppp.js](src/ppp.js) | PPP 成帧、转义、FCS-16 校验和解帧 |
| [src/ipv4.js](src/ipv4.js) | 20 B 首部解析、校验、TTL、分片、重组与 ICMP 差错 |
| [src/kernel.js](src/kernel.js) | 仿真时钟、端口、链路、在途数据失效与日志 |
| [src/lan.js](src/lan.js) | 交换机学习、主机封装、ARP 暂存和目的交付 |
| [src/rip.js](src/rip.js) | 邻居更新、毒性逆转、超时、最长前缀匹配与实际转发 |
| [src/lab.js](src/lab.js) | 网络装配、定时故障、实验参数、统计与对照组 |
| [src/view.js](src/view.js)、[src/replay.js](src/replay.js)、[src/app.js](src/app.js) | 从设备表和事件记录绘制拓扑、回放和交互界面 |
| [src/frames.js](src/frames.js)、[src/header.js](src/header.js) | 逐帧检查，20 字节 IPv4 首部与字段双向选择，副本试算 |
| [src/control.js](src/control.js) | 四台路由器的路由变化、历史通告和处理理由 |
| [src/session.js](src/session.js) | 校验日志格式并复算实验，精确定位同刻单步 |
| [src/analysis.js](src/analysis.js) | 按发送事件归属统计，绘制路由与收发时间线，导出 CSV |

## 可重复验证

单文件演示版可用 `npm run build` 生成。把 `dist/校园网实验台.html` 复制到演示电脑即可运行，页面内已包含所需脚本、样式和设计说明书。源码目录仍可直接打开 `index.html`。

演示只需浏览器。开发建议使用 VS Code 和 Git。自动测试可选装 Node.js 22 或更新版本，在本目录执行以下命令，无需安装第三方软件包。

~~~powershell
node tests/all.cjs
npm run examples
~~~

第一条等同于 `npm test`，独立运行 [7 组 90 项检查](examples/verification.txt)，包含 240 种长度与 MTU 组合。第二条重新执行测试，更新测试记录并覆盖下列六个标准样例文件。自行导出的日志请另存。

浏览器集成测试另用 Playwright。开发机装有 Edge 和可供 Node.js 加载的 Playwright 时，执行 `npm run test:browser`。测试在离线页面验证六个视口，覆盖导入、导出、逐包检查和图表定位。可选环境变量 `CAMPUS_CHANNEL=chromium` 使用 Playwright 的 Chromium，`CAMPUS_SCREENSHOTS` 指定截图目录。浏览器测试工具不参与页面运行。

- [八组对照数据](examples/comparison.csv) 记录收发、丢失序号、分片、改道、业务恢复和回切。
- [阶段分析](examples/analysis.csv) 含各阶段、原报与路由变化明细。
- [路由决策](examples/decisions.csv) 对应默认组 86 条接收通告中的 148 个路由项。
- [全部原报](examples/packets.csv) 每个原始数据报一行，便于重画时间线。
- [第 13 号逐跳记录](examples/packet-13.csv) 每个事件一行，含首部字节、TTL、片偏移、链路帧长和 FCS。
- [完整 JSON 日志](examples/default-log.json) 含参数、命令、统计、原报摘要和事件。负时刻为预热。程序不会读入样例以决定运行结果。

也可以在项目根目录用 Node.js 直接操作内核。以下代码适用于 CommonJS 文件或 Node.js 交互环境。

~~~js
const { Lab, endTime } = require('./tests/load.cjs');
const lab = new Lab({ mtu: 620, skipRip: true });
lab.advance(7000);
console.log(lab.nodes.R1.lookup('192.168.20.10'));
lab.advance(endTime);
console.log(lab.stats());
~~~

第 7 秒查询返回 null，表明 R1 尚未学到替代路由。随后会在 8.010 秒收到有效通告。可把 skipRip 改成 false 对照。

## 实验口径与边界

- 直连网段的度量取 1。R1 到 B 网段的本地度量依次为 2、16、4、2。早期计划中的 1、3 对应 R1 到 R4 的链路跳数。报告应将两者分列。
- 每条物理连接单向延迟 10 ms。两端模拟 Ethernet II，路由器之间使用已建链的异步 PPP 帧承载 IPv4。PPP 的标志、地址、控制、协议、FCS 和转义开销不计入 IP MTU。只将 R2 的 p23 发送 MTU 限为 620 B，反向为 1500 B。
- 先启动较长的备用路径再接通主线，保留先学到的等价路由。RIP 周期默认 2 秒，失效 12 秒，清理 8 秒，仅通告两个 LAN 前缀。省略认证、请求、随机抖动、触发限速及 PPP 的 LCP、IPCP 协商。
- 正常、断链、恢复以原报发送时刻分组。选路时间针对首次故障时 R1 到 B 的目标前缀，确认稳定需再观察一个更新周期。首包恢复从断链算至故障后发出的首个原报完成交付。反复手动切换时，首页耗时仅对应首次故障，阶段分析逐次列出各轮收发。
- 测试业务为 A 到 B 的单向 UDP。业务序号写入应用数据前四字节，本场景也用它作为 IPv4 标识。目的端验证重组范围、UDP 和完整应用数据。仅演示 ICMP 差错消息。
- 全部性能数字均为离散事件模型结果。模型没有拥塞排队、传输串行化或真实网卡时延，不能据此推断实际校园网的收敛时间。
