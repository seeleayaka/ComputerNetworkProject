# A 组交接 · 跨网段装配、回放和打包

2026-12-29 · `lab/core` · 基线 `557ccb2` · 工程和事件 v1

**当前能验证的范围**。A 的内核已经能解析三种设备，按预热、定时通断和发送计划调度真实字节，运行独立的 Python 决策，检查回放，导出逐包 CSV。单独检出 A 时可以运行同网段联调栈，预检双网段和校园网输入。独立目录中已接入 C 的实现，见 [A+C 实测与复现](ac.md)。B 的画布和回退操作、E 的独立验收另测。

## 1. 无需执行代码，先看两份工程

[开发环境](source.md) · [Windows 联调包](portable.md) · [新建与绑定约定](wire.md) · [D2 交换对照](d2.md)

```powershell
$py = ".\.venv\Scripts\python.exe"
$direct = "contracts\v1\examples\direct.project.json"
$campus = "contracts\v1\examples\campus.project.json"
$plan = & $py -m netsim check $campus | ConvertFrom-Json
$plan.networks
$plan.nodes.R2.ports.ppp23
$plan.nodes.R3.ports.ppp23
$plan.changes
$plan.packets | Select-Object -First 2
& $py -m netsim check $direct
```

| 项目 | 双网段 direct | 校园网 campus |
| --- | --- | --- |
| 实体 | 两台 PC、两台交换机、一台双 LAN 路由器 | 两台 PC、两台交换机、四台路由器 |
| 地址 | 两个 /24，主机尾号 10，网关尾号 1 | 同样的 LAN，另有四个 /30 的 PPP 地址域 |
| 时序 | 冷 ARP，250 ms 发一份 1500 B 的 IP 报 | −5200 ms 开始预热，−2700 ms 接通 L14，5000 ms 断开，11000 ms 恢复 |
| 出口 MTU | 1500 B | 只有 R2 的 ppp23 为 620 B，R3 的反方向仍为 1500 B |
| 计划发包 | 1 份 | 250–14750 ms，每 500 ms 一份，共 30 份，按三个时段分为 10、12、8 |
| 最短观察截止 | 2750 ms | 17250 ms，仍有业务副本或短时等待时继续排空 |

`check PROJECT` 不加载、编译或执行工程源码，也不推测路由。它使用与运行器相同的地址分配和发包排序。输出的线路初态取零点前，`configuredUp` 则保留接线时的原始状态。检查错误掩码时，主机的 /16 保持不变，同时给出与接入网段不符的警告。地址冲突和二层环路会直接报错。

**B 接入**。同源页面将工程本身用 UTF-8 JSON 发送到 `POST /api/v1/plan`。该接口不要求用户先信任 Python 源码，不改草稿，不占用计算名额。返回结构和错误指针见[本机服务约定](wire.md#2-本机服务与消息)。此接口为可选增量，现有 v1 WebSocket 流程和 schema 不变。

**场景交接**。C 将供全组共享的 v1 输入放在 `scenarios/`，可按实验分子目录。B 读取同源 `GET /api/v1/scenarios`，按用户选择打开返回的 url。未安装 C 的场景时返回空列表，默认画布仍为空。下列命令可在另一个 PowerShell 窗口核对运行中的服务，无需信任源码或发起计算。

```powershell
$origin = "http://127.0.0.1:8792"
$catalog = Invoke-RestMethod "$origin/api/v1/scenarios"
$catalog.scenarios | Format-Table file, url
```

## 2. C 接通设备工厂

C 只在自己的 `protocols/` 中实现设备。在 `protocols/__init__.py` 提供可调用的 `register_devices(registry, settings)`，注册仓库内的三种工厂并返回 None。示意见[本机注册](d2.md#4-c-注册自有设备)。工厂通过只读 settings 获取周期、冷 ARP 开关和预热时长。每个注册表、命名空间、协议表和定时器都按轮重建。

```powershell
& $py -m netsim run $direct --trusted-local --stack protocols --output direct-run.json
& $py -m netsim run $campus --trusted-local --stack protocols --output campus-run.json
& $py -m netsim serve --trusted-local --stack protocols
```

以上三条仅在 **C 已接入且源码已审核** 后使用。协议包固定从与 `netsim` 并列的 `protocols` 加载，首次导入发生在新工作进程里。页面和工程均不能传入模块路径。没有安装时会拒绝运行。省略 `--stack protocols` 的可信运行只使用现有同网段联调栈。没有 `--trusted-local` 时，`serve` 仅回放 D1 样例，`run` 会拒绝执行。

## 3. 从已有回放定位问题

以下示例直接使用 D1 合成结果，只检查工具行为。把 `$replay` 换成自己的已完成结果，就可以复查计算数据。报告读取和比较都不会再次执行程序。

```powershell
$lan = "contracts\v1\examples\lan3.project.json"
$replay = "contracts\v1\examples\run.completed.json"
& $py -m netsim report $replay --project $lan --seq 26
& $py -m netsim report $replay --project $lan --csv packets.csv
& $py -m netsim inspect S1 --project $lan --replay $replay --seq 6
& $py -m netsim compare $replay $replay
```

- `--seq N` 包含第 N 条事件，0 为初态。第 26 条时，已发送 2、已交付 1、待决 1。第二份的完成时刻和最终路径仍为空。`inFlightTxSeq` 只列已发出的当前代际帧。LINK 立即隐藏该线旧代帧，重连后也不再显示。按原到达时刻记录的 WIRE_DROP 仍可追溯。未看到 TX 的排队帧不计作在途帧。
- `--project` 额外核对设备和端口、可观测的接线、动作、发送顺序、目标和程序绑定。注入丢弃时按 SEND、SPLIT、出口 TX 和 WIRE_DROP 核对 dropOnce 的流、序号、发送设备、出口和片序。未命中会保留警告。v1 没有源码摘要，也无法从未命中警告推回全部配置，务必同时保留输入工程原件。
- `--csv` 仅新建文件。每个原报一行，列为 traceId、flowId、ordinal、sentMs、doneMs、status、reason、fragments、path。时间单位 ms，路径按经过顺序排列。为避免被表格软件当成公式，危险前缀的文本会加单引号，原始 JSON 不变。
- `losses` 在游标到达 LOST 后列出已判失的原报。`doneMs` 是本轮结算时刻。向前查找实际丢弃时，读取 `cause.tMs` 和 `cause.nodeId`，例如 R1 在找不到路由时收到并丢弃原报，数据路径终止于 R1。回程 ICMP 不延长数据路径。若旧回放未记录可核对的 DROP 或 WIRE_DROP 父事件，cause 为 null。
- `compare FIRST SECOND` 忽略外层 runId，依次检查初态、事件、指标和其他结果字段。相同退出 0，有差异退出 1，输入无效退出 2。`firstSeq` 从 1 计，`path` 相对 payload 的 JSON 路径，数组下标从 0 计。`changedPackets` 用 flowId 和 ordinal 对齐。学习和泛洪的首处差异是第 6 条事件中的 learn，交付指标可以完全相同。

本节按 A 的 `contracts/v1/examples/campus.project.json` 举例，主链路 ID 为 `L14`。使用 C 的 `scenarios/campus.project.json` 时须同时换用对应的工程、回放和主链路 ID `R1-R4`。

```powershell
$r = & $py -m netsim report campus-run.json --project $campus --link L14 --route R1 192.168.20.0/24 --csv campus.csv | ConvertFrom-Json
$r.windows
$r.routes
$r.splits
$r.fragmentRx
$r.reassembled
$r.losses
```

按实际 LINK 事件分段，以 SEND 所在时段归属原报。`firstDeliveryMs` 为该组最先成功交付的绝对时间，可以在下一时段。`routeDelayMs` 是本时段起点到指定前缀首次切换或恢复有效下一跳的间隔。单纯刷新、失效和同一下一跳的度量更新不算改道。未观察到则为 null。该时间关系本身不能证明因果，需结合 ROUTE.causeSeq、RIP_RX 和实际经过的节点检查。重组记录使用 parentSeq 指向直接原因，relatedSeq 可追溯同一原报的其他入帧。

`fragmentRx` 按原报列出目的网卡收到的 IPv4 分片。每个 receipts 条目用 seq 和 txSeq 指向实际 RX 和对应 TX。按 v1 的 Ethernet、20 B IPv4 首部和 UDP 格式核对两端地址与标识，使用偏移乘 8 计算数据区间。unseenRanges 是当前游标尚未在目的网卡观察到的半开区间，例如 `[[600,1200]]` 表示第 600 到 1199 字节。空缺可能仍在路上。收齐时仍应等到 REASSEMBLED 再展示重组完成，等到 DELIVER 再计交付。报告不会推断协议栈内部是否已接纳某一片，也不增加 v1 事件类型。

## 4. 复测和交接

| 代码 | 复测入口 | 本轮验证范围 |
| --- | --- | --- |
| `0afd294` | [装配和时钟](../../tests/core/test_plan.py) | 双网段四段链路，1518 B 标记帧在 250 ms 发出、502 ms 到达。校园网 5000 ms 断线先于同刻到达，恢复后的新帧在 11052 ms 收到 |
| `7b18192` | [注册入口](../../tests/core/test_stack_cli.py)和[回环服务](../../tests/core/test_service.py) | 临时测试包接入、缺包报错、未授权拒绝、同源预检和大小限制 |
| `a5153f5` | [回放校验](../../tests/core/test_replay_transport.py)和[重组归属](../../tests/core/test_engine_registry.py) | 检查线路代际、同方向串行化、补丁归属、帧与收发匹配及缺片追踪 |
| `82d9189` | [统计与对比](../../tests/core/test_report.py) | 任意游标守恒、跨时段交付、路由时序标记、首个差异、CSV 防覆盖 |

标记帧只用于检验物理和调度接口。P0-01 至 08 的协议实测见 [A+C 交接](ac.md)。P0-09 的页面回退由 B 复查，P0-10 至 12 的全栈验收由 E 独立复算。A 的测试结果不能替代 E 的原始证据。

使用 `python -m netsim.package` 构建 Windows 核心联调包，输出中将源程序和可直接运行程序分开，各有一份环境及配置说明。只有前端构建、场景和 C 的注册文件都在本地时才使用 `--integrated`。当前压缩包用于协作，正式提交时按课程要求使用学号与姓名命名，报告及验收记录完成后再归档。
