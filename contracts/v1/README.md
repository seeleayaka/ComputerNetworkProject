# D1 联调入口 · Python 网络实验平台 v1

**[第二版组合实验接口和样例](experiments/README.md)** · [回放提取](../../docs/python-lab/protocols.md#从回放复测) · [开发计划](../../docs/python-lab/iteration-2.md)

**协议库扩展**　[角色与服务接口](../../docs/python-lab/protocols.md) · [回调目录](protocol-catalog.json) · [独立库 Schema](protocols.schema.json) · [两份程序及直连拓扑](protocols/) · [测试手册](../../docs/python-lab/module-tests.md)。下文保留原有 D1 输入、适配器和启动说明。

[后续联调入口](../../docs/python-lab/integration.md)说明跨网段预检、协议包注册、逐包 CSV 和回放对比。现有工程及 WebSocket 字段保持 v1。B 可额外使用 `POST /api/v1/plan` 检查工程，不触发源码执行。

A、B、C 从设计基线 `db0efed` 分出 `lab/core`、`lab/studio`、`lab/protocols`。本页及同目录是三路共用接口，后续集成目标仍为 `feature/rogersherlock`。先查看 [协作约定](../../AGENTS.md)，仅修改自己分工范围内的文件。

D1 提供设备描述、Python 类型与回调校验、工程及消息校验、可回放的教学样例和本机样例服务。所有 D1 演示结果标有 `d1-synthetic`。不要用这些数据证明协议已实现或已通过验收。

**[D2 本地运行说明](../../docs/python-lab/d2.md)**。在 A 的 `lab/core` 上，显式启用 `serve --trusted-local` 或 `run PROJECT --trusted-local` 后，`d2-lan-probe` 按虚拟时钟执行受信任的同网段工程。默认 `serve` 仍只回放示例。两个模式共用 v1 消息结构。

| 角色 | 先拿什么 | 今天可独立完成的事 |
| --- | --- | --- |
| B · 单页前端 | [空白工程](examples/blank.project.json)、[三主机工程](examples/lan3.project.json)、[回放和错误定位](examples/README.md) | 不启动 Python 也能加载样例。在页面显示空白画布和设备列表，选取 lan3 后逐条前进、回退并定位错误 |
| C · 协议 | [设备栈与回调 API](../../netsim/api/README.md)、[8 组策略输入输出](examples/policy-cases.json) | 用 RecordingContext 代替内核，向本设备注入端口和字节，核对输出口、定时器、观测事件及错误决策 |
| A · 自测 | [工程 Schema](project.schema.json)、[消息 Schema](message.schema.json)、[验收表](../../docs/python-lab/acceptance.md) | 核对结构、交付守恒及时间轴，提供可复跑的真实输入 |

## 固定边界，允许不同实现

**输入是事实，输出是动作，事件是供观察的记录。** C 可以自由组织协议内部的函数、查表算法和数据结构。B 只依赖工程及事件。A 负责核验动作、调度、追踪和公共字段。协议代码看不到全网未来动作，页面也不自行补出一条路由。

以交换机学习为例。C 在入端口解析帧，将帧头、端口和本机 MAC 表交给 `bridge.on_frame`。程序返回是否学习、输出口列表和理由。C 按决策提交发帧请求，A 记录 SWITCH 及 TX/RX，B 逐条更新 MAC 表和运动图元。两种算法可以给出不同出口，动画始终由实际事件决定。

| 组件 | 输入 | 可观察输出 |
| --- | --- | --- |
| Ethernet / PPP | 线上帧、介质、长度 | 解帧后的载荷或丢帧原因；TX、RX、WIRE_DROP、DROP 可看实际帧长和链路耗时 |
| 交换学习 | 源与目的 MAC、入端口、在线口和转发表 | learn、outputs、reason 映射到 SWITCH；泛洪副本各有自己的 frameId |
| ARP | 接口、目标 IPv4、缓存和应答 | 下一跳 MAC 或等待／超时，ARP 及缓存替换 |
| IPv4 | 首部、路由表、TTL、出口 MTU | 下一跳、分片、重组、差错，观察 SUBNET、FORWARD、SPLIT、REASSEMBLED、DROP |
| RIP | 邻居、本条通告及当前路由 | action、metric、reason；RIP_RX 解释候选，ROUTE 记录实际表变化 |
| ICMP / UDP | 错误事件或应用原报 | ICMP 差错阶段，SEND 以及唯一 DELIVER 或 LOST。不能把每个分片算成交付 |

首期可从编辑器改写的协议决策只有 `bridge` 和 `rip`。其余协议由 C 作为普通 Python 模块实现，上表描述层间职责，不要求所有算法共用一个含糊的通用回调。新协议先约定入参、结果、错误和观测事件，再增加新的接口版本和对照向量。

## 一台设备分四部分看

设备列表严格只有 [PC](devices/host.json)、[交换机](devices/switch.json)、[路由器](devices/router.json)。[链路](link.json)连接两个端口，不占设备名额。设备数由用户选择，首次打开无预置设备。硬件配置和状态分离，改程序不会隐式改线或改 MTU。

| 数据 | 界面读取位置 | 归谁维护 |
| --- | --- | --- |
| 物理属性 | physical 的端口约束和介质、工程中的端口及两端连接、链路方向和速率 | A 定能力，B 编辑工程 |
| 程序能力 | software.protocols 与 software.slots，回调的 inputs、outputs、event | A 定边界，C 提供实现 |
| 实例绑定 | nodes[].bindings 中的版本 ID，关联 programs[] 中的名称、revision 和 source | B 管理副本，C 交标准模板 |
| 动态观察 | initial 的 ports 和表项，叠加到当前 seq 的 data.patch、收发及差错事件 | A 记录，B 只消费已发生的变化 |

`python -m netsim.hardware router` 单独查看路由器。`python -m netsim.hardware S1 --project contracts/v1/examples/lan3.project.json` 查看 S1 每个端口接到谁、链路参数和绑定版本。调用 `describe_node(project, node_id, snapshot=当前快照)` 可加入本机状态。缺快照时 state 为空，不能把未知画成断电。该只读查看器不执行程序。

## 复现环境

在仓库根目录运行，Windows x64 / Python 3.12。下列步骤在新环境安装一次即可。依赖版本见 [Windows 开发锁文件](../../requirements-dev.lock)。纯前端读静态 JSON 无需安装任何 Python 包。

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.lock
.\.venv\Scripts\python.exe -m netsim.wire --check
.\.venv\Scripts\python.exe -m netsim check
.\.venv\Scripts\python.exe -m pytest -q tests/core
.\.venv\Scripts\python.exe -m netsim serve
```

最后一条前台运行，用 Ctrl+C 退出。仅监听 `127.0.0.1:8792`；若已有 B 构建的 `studio/dist/index.html`，在同源根目录展示工作台，否则根目录返回健康状态。可从 `/contracts/v1/examples/` 按明确文件名读取静态样例。所有请求同源，不开放跨站访问。

## B 的通信步骤

以下步骤 3 和 4 说明默认样例服务。可信模式下每次计算耗时取决于工程，编辑后会重新执行程序。前端通过 `session.ready.payload.build` 区分两种模式，展示 `run.accepted` 中的警告，在用户检查并主动同意本次运行后才置 `trusted` 为真。

1. 读取 `GET /api/v1/health` 和 `GET /api/v1/catalog` 获取状态、三种设备和链路描述。静态开发也可直接读本目录的四份描述文件。
2. 请求 `GET /api/v1/session`，取一次性 token，有效 60 秒。连接 `ws://127.0.0.1:8792/api/v1/ws` 后 5 秒内发送 `{"v":1,"type":"session.open","runId":null,"payload":{"token":"替换为本次值"}}`。收到 session.ready 后读 limits。不得把会话标识存到工程或提交进仓库。
3. 用 [run.start.json](examples/run.start.json) 验证成功路径。换用本轮唯一 runId（1–128 字符）。先收到 run.accepted，约 200 ms 后收到 run.completed。该墙钟间隔只用于测试取消。按 seq 消费全部事件。联调时只允许明确选择样例后运行，不自动信任导入项目。
4. 将 payload.project 换成 [错端口](examples/invalid-port.project.json) 时直接收到 run.error。换成 [脚本错误输入](examples/script.project.json) 时先接受，再给出示范错误行列。其他改写工程不会假装跑通，D1 只支持这几组输入。
5. 运行中用相同 runId 发送 run.cancel，payload 为空对象。成功取消后只有 run.cancelled。连接断开会释放名额。再次连接需新 token 和新编号。详见 [消息定义](../../docs/python-lab/wire.md)。

## A 的维护入口

- `netsim.wire.validate_project(data, for_run=False)` 校验草稿，默认执行前进一步检查引用、设备和端口。`validate_message(data)` 校验消息及完成结果中的因果和统计。先用 `loads_json` 拒绝重复键。WireError 的 path 相对工程根，源码行列从 1 开始。
- Schema 由 `python -m netsim.wire` 生成。不得手改生成物。JSON Schema 负责外形，设备引用、行为限制、时间先后及计数由 Python 复核。改动要同步样例、文档和反例，A、B、C 共同核对。
- D2 的可信模式每轮新建一个工作进程。主进程仅校验、发起、取消与回收，子进程沿同一虚拟时钟调用设备栈，输出有界事件集。WebSocket、编辑器与动画字段保持不变。执行失败不会回退到样例。
