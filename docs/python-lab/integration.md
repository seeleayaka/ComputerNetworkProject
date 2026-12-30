# 三方联调、重建与交付

使用者先看[操作与反馈](handoff.md)。从 GitHub 获取完整源码时使用 `main`。按提交复测需要 Git 克隆，如果下载的是源码 ZIP，请按[源码说明](source.md)直接构建、测试和运行。

## 统一版复测与打包

在仓库根目录执行。先按[源码说明](source.md)准备 Python 和 Node 环境，并运行一次 `npm.cmd --prefix studio ci --ignore-scripts --no-audit --no-fund` 填充本机缓存。联调脚本在独立目录按锁文件离线安装。检查下方命令输出，A、C、B 应指向同一提交。审阅该提交的源码、协议和输入后才运行打包。

```powershell
$py = (Resolve-Path .\.venv\Scripts\python.exe).Path
$refs = @("--core", (git rev-parse HEAD))
& $py -m netsim.integration @refs --with-studio
```

```powershell
& $py -m netsim.integration @refs --with-studio --package --trusted-local
if ($LASTEXITCODE -ne 0) { throw "装配或复测失败" }
$run = Read-Host "本轮装配目录"
npm.cmd --prefix "$run/src/studio" run test:browser
if ($LASTEXITCODE -ne 0) { throw "离线网页复测失败" }
& $py -m tests.core.recheck_service --run $run --trusted-local --port 59351 --browser
if ($LASTEXITCODE -ne 0) { throw "解压版服务或浏览器复测失败" }
& $py -m tests.core.recheck_studies --run $run --trusted-local --port 59352 --out (Join-Path $run "实验方案复测")
```

重点复测「五层联动回放 → 分步动画 → 返回工作台」。离线用例遍历十项动画，按 Esc 时保留已选设备。实连用例重跑五层工程，核对五行读数、波形、暂停位置、窄屏返回与同毫秒回退。分步动画使用独立教学数据，切换过程中不应再次提交工程。

需要验证同事的独立改动时可显式传入 `--studio <提交>` 和 `--protocols <提交>`。只含 A 的历史分支沿用原有远端跟踪引用。整版中若某个模块缺件，命令会报告缺失，避免混入另一个版本。

`manifest.json` 中 `cases`、`roleCases` 保留原 25 组，`deviceCases` 增加 16 组。[联调手册](module-tests.md)列出需核实的协议输入、反例及对应指标。浏览器与服务复测独立于装配，须分别记录结果。

实验方案版另从解压后的本机服务读取四套内置方案和三套故障，实际执行 20 组，核对回放归属、来源和判定，输出配套工程、方案、逐组回放及中文 CSV。三组额外检查覆盖 UDP 内置采集开关和 DNS 非请求方。命令要求新输出目录，避免覆盖上一轮证据。

### 重建网页手册的实验附件

[网页功能与实验手册](web-guide.md)对应的产品版本为 A `ecdc7e7`、B `ea24058`、C `8b4d95d`。复现手册数字时请用这三个提交完成上述装配，再从含导出工具的 A 工作区执行以下命令。`$run` 指向含 `manifest.json` 的装配目录。

```powershell
& $py -m tests.core.export_guide --run $run --out (Join-Path $run "408实验")
```

导出工具只读本轮结果，不运行导入的 Python。它比较源码与解压版的原始输入、事件和同层步骤，为缺省程序的同层模板装入本轮标准库。新目录含 20 份整网回放、20 份逐包 CSV、7 份可独立导入的同层实验和一份数据索引。重跑时换用新的输出目录。若修改了时序或事件格式，按手册第 11 章重新核对序号和数值再发给使用者。

## 第二轮联调

在 A 的根目录按[开发环境说明](source.md)准备 Python 3.12、Node 和离线构建依赖。审阅三个提交及本地测试程序后运行。这里的 `HEAD` 指本页所属的完整测试版本，重现某次交付时把三个引用都固定为对应的提交号。

```powershell
$py = (Resolve-Path .\.venv\Scripts\python.exe).Path
& $py -m netsim.integration --core 209db17 --protocols c379c3d --studio 71481eb --with-studio --package --trusted-local
if ($LASTEXITCODE -ne 0) { throw "装配或源码与解压版对照失败" }
$run = Read-Host "输入本轮目录的完整路径"
& $py -m tests.core.recheck_service --run $run --trusted-local --port 59351 --browser
if ($LASTEXITCODE -ne 0) { throw "实连复测失败" }
```

- 装配以各自已提交的路径为准，不切换工作树。结果在 `build/integration-*/manifest.json`，记录内容包括完整提交号、压缩包位置、25 组对照、协议库及离线回放检查。清单的 `verified` 只覆盖装配脚本本身。
- 浏览器复验使用新端口和独立页面。空白建网生成 `blank-*`，保留校园网和共享出口两套自建拓扑共四轮回放。按[多模块联调](module-tests.md)另测容量、异常恢复、离线导入和[教学样例重建](module-tests.md#从版本和空白建网记录重建教学样例)。
- 源码、解压版和浏览器比较同一输入的完整结果。运行编号独立分配。业务以流和原报序号对齐，帧以帧编号和端口对齐。工作台验证包括故障前后的游标、选路和分片，不只检查末端计数。

### 本轮交付记录

2026-12-29，在同一台 Windows x64 机器上验证 A `209db17`、B `71481eb`、C `c379c3d`。重建这一轮时把上方命令中的 `--core HEAD` 换成 `--core 209db17`。交付包 `NetworkLab-分层与整网实验.zip` 在基础包的同一份运行文件上补充实验和使用说明。文档修订另记，基础 ZIP 保留原样。

| 检查 | 结果 |
| --- | --- |
| 自动化测试与封装 | Python 666 项、66 个子测试和前端 64 项通过。基础包解压后逐个核对 530 个文件 |
| 整网与回调 | 25 组源码、解压版、工作台回放及逐包 CSV 一致。混合业务共有 830 次调用，覆盖 16 个角色、17 个回调，复测结果均与采集值一致 |
| 浏览器实连 | 25 组 WebSocket 结果共 14,942 个事件。空白搭建校园网、共享出口两种拓扑后，各改一个参数，四轮回放及逐包 CSV 与教学样例一致 |
| 异常与恢复 | 17 项标准回调和 3 种损坏输入、超时、忙时拒绝、连续取消三次、重跑和断开释放均通过。页面保留原草稿、游标、基线及逐包表，双入口拒绝 52 次篡改，另拒绝同一程序编号替换源码 |
| 教学样例 | 16 份整网回放合计 13,038 个事件，8 份组合实验。与 25 组检查有重叠，不累加为独立覆盖。8 组教学对照在页面均只有 1 项输入差异 |
| 容量与恢复 | 32 台设备、48 条链路的网络发出 60 报，完整交付 60 报。传播中断线交付 59 报，排队期间断线交付 56 报。异常后重跑与首轮结果一致 |

本轮采用 `recheck_limits --mixed`，独立运行 12 组容量与异常检查，逐项比较源码和 EXE。两个满载输入与上轮压力工程逐字节相同，分别得到回放超过 16 MiB、到达 120 秒虚拟时间上限两类 `LIMIT`。测试仍执行 15 秒墙钟限制。高负载并行运行曾先触发 `TIMEOUT`，复测时应同时记录机器负载和实际错误，不能把超时当作指定上限命中。

从[空白建网记录重建教学样例](module-tests.md#从版本和空白建网记录重建教学样例)，可得到 16 份回放、16 份逐包 CSV 和 8 份组合实验。另附的分层核对表按协议、角色和回调汇总 11 号的 830 次调用，列出首个事件、设备和端口。05、06 只改变 R2 出口 MTU，11 的事件 99 对应 ARP 查询，15、16 只改 RIP 接收角色。多前缀的独立验证见 [X 的记录](x-feedback.md)。已在本机使用解压版和独立 Edge 实测，尚未在另一台离线 Windows 电脑上验收。

### 已验证的回退版本

2026-12-29，A `6863dc8`、B `424979a`、C `26c53be`。Python 659 项、66 个子测试和前端 64 项通过。25 组实连复算共 14,942 个事件与源码一致。教学样例另计 16 份整网回放、13,038 个事件、8 份组合实验，和上述对照有重叠。空白搭建的四份工程、结果及逐包 CSV 与样例一致。混合业务中 830 次调用覆盖 17 个回调。X 的独立记录见[缺陷复验](x-feedback.md)。

该版本的满载 RIP 更新和极端输入同时发生时，个别运行先触发墙钟超时。A 在 `f208b11` 减少回调元数据复制和重复地址解析，C 在 `c379c3d` 减少重复的前缀转换和 PPP 校验开销。未缓存协议决策，未提高资源上限。标准库及工作台程序和该回退版相同，B 的 `71481eb` 仅更新验证记录。

## 早期内核接口复现

以下保留 `557ccb2` 以来的分模块操作与排错方法。跨网段运行见 [A+C 实测与复现](ac.md)。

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
