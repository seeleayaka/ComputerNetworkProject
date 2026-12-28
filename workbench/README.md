# 校园网实验台

本项目对应课题二《网络层工作机制分析》。用软件对象实现主机、交换机、路由器、端口和线缆。所有控制报文和数据报在仿真内存中传递。新工程不读取 Packet Tracer 记录，也不发真实探测包。

## 运行

- 直接用 Edge 或 Chrome 打开 [index.html](index.html)。右上角显示“离线仿真内核”。发布包内的“校园网仿真工作台.html”也可以单独复制。
- 在 Windows 上双击 [启动仿真后端.cmd](启动仿真后端.cmd)，或在项目根目录执行 `node workbench/server.cjs`，打开 [本机工作台](http://127.0.0.1:8791/workbench/)。右上角显示“Node.js 本机后端”。保持终端开启，按 Ctrl+C 退出。
- [核心算法与代码导读](design.html) 可离线打开。阅读时点各节末的标题展开实际代码。打印功能仅保留原理、公式、实验表和分工建议。

压缩包的源程序目录附有可编辑的《项目计划书与核心设计》，包括三天排期、原报实验、五人分工建议和空白复测表。提交前用实际学号和姓名替换最外层目录的“学号+姓名”，由小组按实填写分工和签名。计划书不含个人设计体会，正式报告还应结合本组的修改和复测结果撰写。

## 三分钟演示

1. 选择“文件 → 标准校园网”。点“主路”选中 R1，查看 192.168.20.0/24 经 10.0.14.2 转发。试着拖动 R2，确认只改变坐标。
2. 点“断链”。R1 本地撤销下一跳，度量变为 16。单步或拖动时间轴查看第 11、12 号原报丢失。
3. 点“分片 → 协议计算 → RIP 选路”。6.053 s，R1 接收 R2 的通告 3，候选度量为 4。直连局域网记为 1，备用路径包含三段路由器间链路。
4. 返回“网络拓扑”，点带 75 的信封。第 13 号原报在 R2 的 620 B 出口分成 620、620、300 B。第二片的首字节位于原 IP 载荷的 600 B 处，所以偏移为 75。
5. 在“IPv4 首部”试减 TTL，核对 0xBAC4 → 0xBBC4。在“逐跳封装”对照二层地址、PPP 帧和发送队列。回到“分片与重组”，逐次接收直到完整交付。
6. 点“回切 → 运行到底 → 实验曲线”。原报发送 30、交付 28、丢失 2。十份原报各分三片，共生成 30 片。源网关改道 1053 ms，采样业务中断 1500 ms，恢复后选回主路 53 ms。
7. 只改 R2 → R3 的出口 MTU 为 1500 B，再跑一次。R1 仍改道，分片数为 0。撤销后勾选 DF，R2 遇到超长数据报时尝试返回 ICMP 3/4。

## 自行搭建

用“文件 → 新建空白拓扑”，点设备工具后点画布，或直接拖入设备。连线按 L 后依次点击两端。先接 PC-1、S1、R1、R2、S2、PC-2，再添加另外两台路由器形成绕行链。设备从拓扑获得独立端口和地址。勾选定时故障前，先在“故障链路”中选择需断开的线。

每台主机仅有一个网络接口，单个以太网广播域最多有一个网关，不允许未运行生成树的二层环。路由器之间允许形成环，采用 PPP /30。双击主机可改地址、前缀和网关。双击点对点链路修改双向 MTU、延时、初始状态。主机地址留空时自动规划，可手动设置错误掩码观察 ARP 超时。

单击线路后切换开关可在当前时刻断开或接通，该线路之后的计划将被手动操作接管。空格播放，方向键按事件时刻步进，Home 回到 0，F 适应画布，Ctrl+Z 撤销，Ctrl+Y 重做，Delete 删除。修改参数会从输入重算，按时间轴游标展示。

## 代码结构

| 入口 | 主要工作 |
| --- | --- |
| [network.js](network.js) | 校验连线，用并查集划分广播域，构建地址、网卡和设备 |
| [model.js](model.js) | 规范工程，按仿真时钟预热、故障注入、发包和排空。根据游标重建快照 |
| [kernel.js](../src/kernel.js) | 按毫秒和插入次序执行事件，分方向串行占用链路，断线使旧帧失效 |
| [lan.js](../src/lan.js) | 子网判断、ARP 等待队列、MAC 学习、主机交付 |
| [wire.js](../src/wire.js) 与 [ppp.js](../src/ppp.js) | 字节编码、校验和、以太网 CRC、PPP 转义和 FCS、UDP 和 RIPv2 格式 |
| [rip.js](../src/rip.js) | 距离向量、周期与触发通告、毒性逆转、定时器、最长前缀匹配 |
| [ipv4.js](../src/ipv4.js) | TTL、DF、分片与再分片、区间重组、ICMP 差错 |
| [server.cjs](server.cjs) | 独立进程、HTTP 计算接口和命令行 |
| [canvas.js](canvas.js) 与 [ui.js](ui.js) | 画布编辑、仿真控制、按实际发送记录插值动画 |
| [inspect.js](inspect.js) | RIP 逐项决策、首部位图、子网、校验和、重组实时区间和逐跳封装 |
| [metrics.js](metrics.js) 与 [charts.js](charts.js) | 以原报为单位统计，从事件生成交互图、CSV 和 SVG |

## 工程、事件和接口

工作台保存的工程只含 version、topology、settings、actions。通过“打开”载入 JSON。标准、扩容和同网段工程见 [examples](examples/)。导出的仿真事件 JSON 包含完整的输入、初始快照、计划、事件、指标。复算请使用工程文件。

服务只在本机监听。GET /api/health 返回可用状态。POST /api/run 接受 UTF-8 的 application/json 工程对象，最大 1 MiB。成功返回 spec、plan、initial、context、end、events、metrics。输入不合法返回 400，超长返回 413，类型错误返回 415。接口按次运行，关闭后端后当前播放可继续，重新计算需要恢复服务或切到离线入口。

以下命令均从源码根目录执行，推荐 Node.js 22.15 或更新的 LTS 版本。命令行可不启动网页，输出一整轮 JSON。Windows PowerShell 5.1 的重定向可能使用 UTF-16，读取时注意编码。

```text
node workbench/server.cjs --run workbench/examples/campus.json > result.json
node --test "workbench/tests/*.test.cjs"
node workbench/tools/build.cjs
node workbench/tools/build.cjs --check
```

测试、运行和单文件构建无需第三方 npm 依赖。构建将重写 design.html、标准样例和 dist 下的离线文件。导读中的实验数据和源码行号由当前版本重建。修改过的实验请保存为独立文件。

仅自动化界面验收、录制需另备 Playwright 与本机 Edge。录制还需要 FFmpeg 和 H.264 编码器。将 Playwright 安装在源码根目录后可执行以下命令。录制文件名须未被占用。

```text
node workbench/tests/browser.cjs
node workbench/tools/record.cjs demo.mp4
python workbench/tools/package.py --out delivery --video demo.mp4
```

## 结果和边界

“导出数据”给出全程逐包 CSV。“实验曲线 → 导出曲线 SVG”取当前游标的统计，点击“查看整轮”后可导出全程图。已生成的 [标准实验图](examples/measurements.svg) 和 [逐包记录](examples/packets.csv) 用于核对。一个原报即使分成多片也只交付一次。第 10 包在 4.750 s 发送、5.100 s 交付，故障瞬间仍为待决，最终计入正常阶段。

仿真为教学模型。时钟采用毫秒，RIP 周期默认 2 s，超时 12 s，清理 8 s，支持 RIPv2 Response、单一路由与立即触发，只向 PPP 邻居通告局域网。IPv4 固定 20 B 首部，重组等待 1 s。没有实现所有 RIP 特性、IPv4 选项、生成树或传输层拥塞控制。每轮最多 32 台设备、48 条链路、60 个单向 UDP 原报。事件过多时需减少流量。实验时延和路由表值仅表示本模型。
