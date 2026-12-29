# 开发组多模块联调手册

新一轮重点为[实验判据和单变量对照](studies.md)。复用同一初始工程检查“正常、故意填错期望、没有采集、错组回放、取消后再运行”，同时保留原草稿。故障题另查“初始不通过、只改预期不生效、无关修改受阻、相似参数可交付但未恢复题设、正确修复全组通过”。

本轮新增[逐设备协议与分层观察的联调条件](device-roles.md#4-分工与合并条件)。测试时先固定同一套程序和拓扑，再只改一台设备的一个角色，保留对照、回放、逐包表和失败时原草稿。

[设计](README.md) · [协议接口与仪表](protocols.md) · [已有 A+C 对照及手算](ac.md) · [完整产品验收](acceptance.md)

目的在于找出一个输入经过哪道接口后偏离预期。开发组自行跑完测试再交完整初版。每次保留固定提交、输入副本、完整回放、逐包 CSV 和失败断言。目录存在、构建成功或动画播放完毕均不足以证明交付。

## 第三轮 · 同层、整网与本机角色

[按层实验](five-layers.md)在零设备下先跑七个正例，再分别破坏码型、帧校验、转发 TTL、分片完整性、UDP 伪首部和 DNS 事务号。每组只调用指定协议，输出不全时检查后继阻塞。观察层次切换前后，网络运行次数和工程内容应保持不变。

集成源码中审阅输入后执行 `python -m tests.core.recheck_roles --device-roles --trusted-local --out check-devices`，使用新的输出目录。16 组比较保留工程、完整事件及计数。全量装配时同时核对源码、程序包、工作台回放、逐包 CSV，记录在 `manifest.deviceCases`。

| 输入 | 不可省略的核查 |
| --- | --- |
| udp-versions、udp-one-off、udp-flood | B 和 C 分用两个 UDP 接收版本。仅关 B，C 的两次交付不变。泛洪时 C 丢弃旁听副本不改变 B 的失败原因 |
| rip-idle、rip-outage、rip-preheat | 零业务下有 RIP 更新和路由表变化。断开并恢复同一条 PPP 链路，不产生用户业务。低速端口的预热排队帧仍携带真实样值 |
| line-native、line-pair、line-off、line-mismatch | 改变编解码，用同一帧核对两端样值。错配和关闭都不交给链路层 |
| dns-native、dns-off、dns-lost-reply、dns-client-ignore | 分别检查正向交付、应答到达。丢最后一片时第一笔应答缺区间 [48, 50)，第二笔仍能确认名称不存在。回调主动忽略时需有客户端决定的序号 |
| five-layers、five-fragmented | 同一笔查询经过五层。提取五个新增回调与独立输出比对。分别核对去、回程分片载荷 89 B 与 105 B |

另对同一份回放构造矛盾。两台主机使用相同程序时，将发送或解码移到对端应被拒绝。内置 UDP 解码的端口、字节、载荷和接收结果必须与实际收到或重组的数据报一致。两方向同时关闭时，停用角色须与本机丢弃原因及父事件一致。自编程序仍可主动拒绝有效报文，此时须有同次丢弃，不能继续封装或交付。RIP 通告的触发端口与发送出口可以不同。

`tests.core.recheck_service --browser` 另在独立端口操作页面，检查不同设备独立选版本、同层七例和整网波形、DNS 往返、时间游标、完整记录与空白建网。

有 `five-layers` 时，浏览器检查先打开解压版的脱机页面。也可直接运行 `node tests/core/recheck_instruments.mjs "$run"` 复核构建页面。按实际输入字节找到 DNS → UDP → IPv4 → 以太帧 → 线路样值，跳过中间的 ARP 帧。检查同一业务的五层输入、输出、应答和游标回退，不得改动工程或发送运行消息。在 `instrument-shots` 查看九张实测图。检查图表元素颜色和截图里连续的彩色笔画，避免把 Windows 字体平滑的单个边缘像素当作曲线。

## 第二轮 · 同网对照

在包含 C `26c53be` 的集成副本审阅标准库后运行 `python -m tests.core.recheck_layers --trusted-local --out ../layers`，结果目录必须是新的。使用同一协议库跑整网和逐次独立调用，检查覆盖协议目录全部入口，逐项比较实际返回、版本，再修改一次 ARP 输入做对照。当前混合场景实测 8 种协议、17 个回调、830 次调用输出一致。次数由真实输入决定。加 `--exe` 可检查解压版导出和复测流程。集成脚本会比较两份 summary.json。

将 traffic 工程的 R3.ppp23 也设为 MTU 620，使 split 流两个方向各产生三片。测试脚本对同一份原报复核以下三种情形。报告中 Echo 的 splits、fragmentRx、reassembled 增加 direction，取 request 或 reply，各自计算尚未收到的字节区间。重组事件引用本方向的到达帧，回程不会改写去程的路径和交付计数。

| 丢片位置 | 去程缺口 | 回程缺口 | 去程交付 | RTT |
| --- | --- | --- | --- | --- |
| 无 | 无 | 无 | 1 | 1000 ms |
| R2.ppp23 第二片 | [600, 1200) | 未发起 | 0 | 空 |
| R3.ppp23 第二片 | 无 | [600, 1200) | 1 | 空 |

A `bd581ed`、C `92e4e60` 在隔离的集成源码目录运行下列命令，C 的 22 项业务测试通过。两个主机以 1000 kbit/s、50 ms 单向时延直接相连。UDP、Echo、静默 Echo 均在目的主机交付，只有第二条流回到源端。该次回放里请求和应答各花 1 ms 发送与 50 ms 传播，RTT 为 102 ms。静默组的 RTT 为空。改动时延、首包 ARP 或排队后应按新事件重新计算。

```powershell
python -m pytest -q tests/protocols -k traffic
python -m netsim run contracts/v1/experiments/services.project.json --stack protocols --trusted-local --output ../services.result.json
python -m netsim report ../services.result.json --project contracts/v1/experiments/services.project.json
```

同一次运行再用 `report --seq 26` 观察回执到达前一刻。换用其他版本时先定位实际 returned 序号再减一。A 的 `tests/core/test_flow_traffic.py` 另用短帧隔离时序、回放破坏和去程与回程故障。联调时在同一 pytest 进程收集 core 和 protocols 两个目录，确保用例没有重名。

## 角色 X 的独立检查

每轮由 A 给出三个提交号与候选包，X 在独立副本中先按用户路径操作，再用代码和事件定位偏差。黑盒预期来自课设标准、使用说明、协议语义和手算，白盒检查覆盖源码分支、状态隔离与异常恢复。下表列出每一层的起点，变更涉及的路径要增加反例。

| 层次 | 黑盒检查 | 白盒检查 |
| --- | --- | --- |
| 单元 | 给回调、参数校验器、逐包统计输入正常值、边界值和错误值，独立计算预期 | 查看默认值、可选字段、分支和异常路径，补测遗漏的组合 |
| 模块 | 分别验证前端编辑与撤销、设备与链路、协议库、调度与服务 | 查草稿和快照的引用关系、实例隔离、收发时序、定时器与资源回收 |
| 集成 | 真实前后端往返，跨协议发包，改一个条件，核对事件、图表和 CSV，失败后重跑 | 从入口追踪到返回值和页面状态，按轮次、原报和父事件核对数据来源，检查过期响应 |
| 整机 | 从解压包启动，搭网、编程、运行、回放、比较、保存并重开。再试离线、误操作、容量与恢复 | 对照构建清单和源码，查运行资源、启动分支、异常退出与残留进程，核对源码版和解压版结果 |

**交给 A 的记录**。在 `build/role-x-<A>-<B>-<C>/报告.md` 写明环境、版本、执行命令、结果和证据相对路径，区分通过、失败、环境受阻与未测。每个问题保留稳定编号、实际影响、最小输入、操作步骤、预期、实测、复现次数和定位依据。只有代码线索的标记为待证。遇到数据丢失、错误交付或阻断主流程，先把复现证据交 A，再继续其他检查。

A 将 X 的 Markdown 反馈同步到[整版检查记录](x-feedback.md)，保留编号、复现步骤与证据索引，并补充优先级、修复责任、最小改动和通过条件。X 对新版本重跑原用例及相邻场景，结果可追溯到修复提交再关闭。开发期问题留在开发组，原始日志、个人路径和临时测试数据不提交到 Git。

## 1. 复现环境和执行顺序

从 A 组 Git 工作区使用 [Python 3.12 环境](source.md)。以下命令适用于 PowerShell。先核对版本，不自动拉取或合并分支。源文件可信后才运行测试和程序。所有输出使用新目录。

```powershell
$py = (Resolve-Path -LiteralPath ".\.venv\Scripts\python.exe").Path
$lab = "contracts/v1/protocols"
$out = Join-Path "build" ("trial-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $out | Out-Null
& $py -m netsim.wire --check
& $py -m pytest -q tests/core/test_protocol_contracts.py tests/core/test_wire.py
& $py -m netsim.integration
```

**接口先行。** 仅有协议契约提交 `1551f3c` 时运行上面三项。A 的运行时版本可继续跑以下命令。C 缺失时仍可跑直连和交换实验。命令失败后停止本组，保留 stderr 和退出码，勿拿上轮文件替代。

```powershell
& $py -m pytest -q tests/core
foreach ($choice in "arp", "quiet") {
    & $py -m netsim protocol --library "$lab/$choice.library.json" --test "$lab/request.case.json" --trusted-local
    if ($LASTEXITCODE -ne 0) { throw "callback $choice" }
    & $py -m netsim run "$lab/two-host.project.json" --library "$lab/$choice.library.json" --trusted-local --output "$out/$choice.json"
    if ($LASTEXITCODE -ne 0) { throw "run $choice" }
    & $py -m netsim report "$out/$choice.json" --project "$lab/two-host.project.json" --library "$lab/$choice.library.json" --csv "$out/$choice.csv"
    if ($LASTEXITCODE -ne 0) { throw "report $choice" }
}
& $py -m netsim compare "$out/arp.json" "$out/quiet.json"
```

最后一条预期 `equal=false`、退出码 1。直连样例首次差异为 seq 7，对应 `/events/6/data/action`。比较两次同配置时应为 true、退出码 0。命令行输入异常或不能读取文件属于另一类失败。

## 2. 一次只变一个条件

| 编号 · 路径 | 输入与操作 | 必须看到的结果 | 偏差时优先检查 |
| --- | --- | --- | --- |
| M01 库 → Python | 空画布读取 arp.library.json，直接给 on_resolve 喂本机、下一跳和时刻。另试目标等于本机 | 正常 request，自身 skip。无需 nodeId、网线或运行中的服务器 | 程序是否错误引用设备、回调签名和输入快照 |
| M02 文件 → 校验器 | 角色 ID 改为不存在、跨协议引用、重复版本、在库中塞设备字段。另存含异常语句的未启用版本 | 非法引用被拒绝并指出字段。只读导入不执行源码，未选版本不运行 | JSON Schema、语义校验、信任开关 |
| M03 发起 → 应答 → 数据 | 两主机直连，冷 ARP，正常库，1000 kbit/s、50 ms、128 B IP 报 | 请求和应答各一帧，紧接一帧业务。H2 仅交付一次。理论总时长 51 + 51 + 52 = 154 ms | 先数 TX 帧，再沿 frameId 找 RX。核对两端缓存与数据帧目的 MAC |
| M04 ARP → 定时器 | 只把 responder 改为 quiet-v1，之后再试省略、null 三种状态 | quiet 收到请求并 ignore，无应答 TX。1500 ms 发生 arp_timeout，2500 ms 汇总为 LOST。省略走标准回复，null 关闭回复。三者保存重开不混淆 | 角色选择、拒答原因、发起方超时与等待队列 |
| M05 换拓扑 → 角色复用 | 同一份 arp.library.json 分别加载至两台直连、lan3 和 C 的 direct | 直连交付 1，lan3 交付 2，direct 交付 1。交换机只转发。跨网段先查网关，路由器在另一侧发起新查询 | 若查询目的主机越过广播域，查 SUBNET.nextHop；若交换机成为应答方，查接收分派 |
| M06 角色 → 旧栈 | 新库选 bridge.forward 或 rip.receive，移除相应旧绑定，再与旧工程对照 | 无需在每台设备写入同一份代码。全局选择生效，旧项目可重跑，未选版本不串状态 | 有效程序 ID、回放 SWITCH 与 RIP_RX、实例隔离 |
| M07 C 的服务 → A 的分派 | 每增加一个角色，分别试未声明、已声明无选择、选中合法程序、非法输出 | 依次为明确拒绝、默认实现、采用用户决策并记录、BAD_DECISION。错误程序不回退 | registry.support 声明、ctx.decide 调用、参数单位、错误路径 |
| M08 物理 → 协议 | direct 仅改首段速率 1000→100，或延迟 50→80，或 R1.lan2 的 MTU 1500→620 | 原组 660 ms，前两组 779、750 ms。最后一组 3 片、重组一次。推导见 [A+C 记录](ac.md) | 帧长是否含首尾、双向 FIFO、MTU 是否在正确出口 |
| M09 断链 → RIP → IP | campus 主链路断开再恢复，对照 campus-reject | 标准度量 2→16→4→2，送达 28/30。拒收备用通告组送达 18/30。对照真实 ROUTE 与原报路径 | 断链代际、通告、选路原因和 IP 实际出口 |
| M10 IP → PPP → 重组 | 620 B 出口，另做 MTU 1500、DF、丢第 2 片三轮 | 分片长度 620/620/300，偏移 0/75/150。大 MTU 不分片。DF 收到 ICMP 3/4。缺片覆盖缺口 [600,1200)，超时不交付 | 原报 traceId、PPP 转义后字节、片偏移单位、超时原因 |
| M11 后端 → 仪表 | 选一个决策，在前一事件、该事件、后一事件间往返，再走到结束 | 选择前看不到未来输出。发出、到达、上交分开计数。回退不重启 Python。LINK 断开后旧在途帧立即消失 | runId、seq、parentSeq、事件前缀和 LINK.epoch，禁止按墙钟猜测 |
| M12 导入 → 失败恢复 | 语法错误、异常、超时、取消、断开后重连，最后重新运行正常组 | 失败有定位或明确终态，工作进程回收，旧结果不冒充新结果。重连不自动重发 | 编辑器定位、进程、连接和本轮信任状态 |
| M13 源码 → 压缩包 | 从同组提交打包，解压后复跑每份工程，另用新库复跑 M03、M04 | 工程相同，除外层 runId 外完整 payload 一致。旧标准组首尾一致 | 版本、遗漏的配置或资源、首处事件差异 |
| M14 满配 → 排队 → 断线 | 8 个局域网共 32 台设备、48 条线、60 个 1500 B 原报，依次试高速、断线、降速加断线 | 各轮 48 条线均有实际发送，依次交付 60、59、56 报。最后一轮区分 3 个排队丢包与 1 个在途丢包 | 端口、链路代际、排队起点、序列化与传播时间 |
| M15 资源限制 → 重跑 | 分别超出节点、链路、原报、末次发包时间、回放大小和虚拟时长限制，每次只触发一种限制 | 6 组均返回 LIMIT，不能生成成功结果。最后重跑 M14 高速组，完整回放与首轮相同 | 错误字段、结果文件、下一轮是否遗留状态 |
| M16 工程 → 对照入口 | 从空白依次切换校园网、三主机、双网段、全协议、两主机。再导入自建工程 | 菜单随实际条件更新。两主机直连无分片时不能丢第二片。切换到示例回放另有明确入口 | 预设、实际有效角色、分片事件和草稿是否匹配 |
| M17 对照 → 草稿 → 撤销 | 五类基线与十份变体配对。移动一个节点后应用每种对照，另改流 ID、链路延迟和坐标后试 TTL | 逐包结果对应正确的两轮，整个工程只有目标字段改变，基线保留，一步撤销恢复。禁止自动执行 | 对照目标、有效绑定、输入差异、事件来源、撤销栈 |

## 3. 跨分支回归和定位

- `python -m netsim.integration --prepare` 导出本地提交。对照 manifest 的完整 SHA，审阅代码后用 `--core`、`--protocols` 固定版本，执行 [A+C 验证与打包](ac.md)。`--verify` 自动跑 11 组标准与变体、6 组全协议实验、8 组跨拓扑与物理参数对照。`--package` 另在解压后重跑这 25 组，分别核对输入工程和完整回放 payload。
- B 到位后加 `--with-studio --studio <已审阅的提交号>`。构建后必须在实际网页复跑 M01、M03–M06、M11、M12。空画布、改线、保存重开、端口方向和离线启动按 [P0-00、09、11、12](acceptance.md) 补齐。
- 来源不同的结果先核对输入及程序版本。对齐同一包用 flowId 和 ordinal，对齐同一帧用 frameId。一次运行内部按 seq 和 parentSeq 追溯。对比数据要取同一事件前缀，不能用终值给过去的仪表补数。
- 反馈只需一条记录，含用例号、提交号、唯一改动、输入文件、首个错误事件或字段、期望、实测、重跑命令及证据位置。失败修复后保留最小回归用例。

### 场景对照，M16、M17

在 A 工作区对已审阅的组合运行[场景检查](../../tests/core/recheck_scenarios.mjs)。需要 B 随锁文件安装的 Playwright 和系统 Edge。先导入真实的十组单变量回放，检查两轮标识、变化字段和指定原报。整套检查还会实际切换场景并验证对照按钮、应用后的文件及撤销。离线检查不启动 Python 服务。实际运行、信任和异常恢复另测。

```powershell
$run = Read-Host "输入含 manifest.json 和 src 的三方联调目录"
node tests/core/recheck_scenarios.mjs "$run" --pairs-only
node tests/core/recheck_scenarios.mjs "$run"
```

打包后可追加 `--page "$run/unpacked/NetworkLab-Integration/可直接运行程序/_internal/studio/dist/index.html"`。仅通过 `--pairs-only` 不能证明用户能在当前工程内应用对照。[对照目标与交互约定](studio.md)供 B 同步。

B `3672aa5` 包含以下补充脚本。在 A 工作目录设好上文的 `$py` 绝对路径和 `$run` 后运行。前两项检查离线页面，后两项会启动本机服务并执行已审阅的协议程序。端口冲突时另选空闲端口。

```powershell
$env:STUDIO_PYTHON = $py
$env:STUDIO_TEST_PORT = "59326"
Push-Location (Join-Path $run "src")
try {
    node tests/studio/contrast-browser.mjs
    if ($LASTEXITCODE -ne 0) { throw "离线对照失败" }
    node tests/studio/guard-browser.mjs
    if ($LASTEXITCODE -ne 0) { throw "离线导入与撤销失败" }
    node tests/studio/live.mjs --guards
    if ($LASTEXITCODE -ne 0) { throw "实连对象引用与回放检查失败" }
    node tests/studio/live.mjs --contrasts
    if ($LASTEXITCODE -ne 0) { throw "实连场景对照失败" }
} finally {
    Pop-Location
}
```

检查 10 组标准对照和 2 组自建工程。自建双向流只将 `reply` 的 TTL 从 48 改到 1，`request` 仍交付。扩展校园网从 H2 发送，按选中分片事件取得目标，核对只有对应原报重组超时。实连的截图与快照在 `src/studio/build/screenshots/`。

### 解压版服务与异常恢复，M12、M13

在 A 工作区运行。指定已经审阅、已完成源码和解压版回放核对的三方联调目录。脚本只启动并关闭本次解压的程序。选择一个空闲端口，例如 59351，保留已打开的工作台。省略 `--port` 将测试双击入口，要求 8792 空闲。可用 `--exe` 指定同一 ZIP 在其他路径中的可执行文件。

```powershell
$run = Read-Host "输入含 manifest.json 的联调目录"
& $py -m tests.core.recheck_service --trusted-local --run $run --port 59351
if ($LASTEXITCODE -ne 0) { throw "Windows 服务复查失败" }
```

先用标准库核对全部回调，再分别翻转以太网、PPP、UDP 输入中的一位。三次都应丢弃。通过 HTTP 读取四个实验模板，走 WebSocket 逐步对照模板、缺片、改长载荷和开启采集的混合整网结果。提取真实 ARP 调用，分别对照原输入和修改后的结果。等待一次实际超时，检查重叠请求、连续取消、同连接恢复和断线后的服务释放。重连后用原工程逐一请求整网计算，检查完整回放与源码结果是否相同。

另加 `--browser` 可先用无头 Edge 操作同一份解压版的工作台。此时需要 Node、集成目录里的前端测试依赖，以及 49152 至 65535 之间的空闲端口。测试分别运行流量配置与双向分片、真实调用复测、零设备组合实验和[从空白建网](../../tests/core/recheck_build.mjs)。每组从新页面开始。建网测试只载入标准库，通过页面控件创建两套拓扑，核对路由、丢包、分片、排队和单变量差异，四份工程回放和逐包 CSV 保存在联调目录的 `blank-*` 子目录。

离线验收在构建后的 `src` 目录运行 `node tests/studio/evidence.mjs ../source-layers --browser`，核对两种导入入口和原回放保留。

### 满配和资源限制，M14、M15

在已审核的组合目录 `src` 内执行。以下命令适用于带工作台的打包结果。纯源码复查可省略 `--exe`。每次使用新输出目录，其中 `summary.json` 给出 10 组结果，工程、回放及错误响应可逐个检查。

```powershell
$exe = "../unpacked/NetworkLab-Integration/可直接运行程序/NetworkLab.exe"
$out = "../limits-" + (Get-Date -Format yyyyMMdd-HHmmss-fff)
& $py -m tests.core.recheck_limits --trusted-local --out $out --exe $exe
if ($LASTEXITCODE -ne 0) { throw "满配或异常恢复复查失败" }
```

每个局域网含 2 台 PC、1 台交换机、1 台路由器。8 台路由器之间保留 24 条 PPP 线。业务双方位于没有直连 PPP 的两个局域网，正常路径经过 3 台路由器。工程只使用协议库的全局角色，无设备绑定。100 kbit/s 的 L2 接入线上，1518 B 帧占用 122 ms，传播再用 3 ms。126 ms 开始发送后，225 ms 断开，226 ms 接通。旧队列在原定的 248、370、492 ms 丢弃，首帧在 251 ms 按在途丢弃。新一代队列独立运行。

第 8、9 组单独验证两个上限。28 台交换机串联、打开输入记录，检查超过 16 MiB 时是否明确返回回放大小错误。另用两台主机和一台交换机，把首条链路降至 1 kbit/s，检查到 120000 ms 仍有帧等待时的虚拟时间错误。两项均须命中指定的 `LIMIT`，最后重跑满配组并逐事件比对。

加 `--mixed` 可保留这 10 组并追加两组高负载检查。满配网络以 1000 ms 周期发布 RIP 再拉开发送间隔，或在满配网络里使用 1 kbit/s 接入线。慢速机器上可能先触发 15 秒墙钟时限。脚本将 `TIMEOUT` 判为失败，保留 `.error.json` 和原始输入，以便定位先触发的限制。

## 4. 用一个工程覆盖标准库的 17 个回调

在 A+C 组合目录打开 `scenarios/programmable.project.json`。它只引用独立协议库，不含旧设备绑定。B 用同源 HTTP 打开 `/api/v1/scenarios/programmable.project.json`，导入后核对角色，明确同意后才运行。按 flowId 查看以下五个原报，时间为本工程虚拟毫秒。

| 流 | 输入 | 实测 |
| --- | --- | --- |
| normal | 250 发出，冷 ARP | 921 交付，主路经过 R1、R4 |
| ttl | 2500 发出，TTL 为 1 | R1 丢弃原报，PC-A 收到 ICMP 11/0 |
| split | 7000 发出，1500 B | 7224 在 R2 生成三片，经 R3、R4，7500 重组并交付一次 |
| df | 8500 发出，禁止分片 | PC-A 收到 ICMP 3/4，携带出口 MTU 620 B |
| restored | 12000 发出，主路已恢复 | 12263 经 R1、R4 交付 |

整网的 15 个新式入口读 PROTOCOL，交换读 SWITCH，RIP 收表读 RIP_RX.entries。只改成内置实现，完整物理帧与发送时刻必须一致。丢 split 第二片时只交付 2 报。关闭 ARP 应答时 5 报均超时，禁止 RIP 通告时收不到任何 RIP_RX。把同一库装到原校园网，仍交付 28/30，生成 30 片。

## 5. 当前验证范围

**2026-12-29 · A `8914c81`、B `335328c`、C `2435814`**　Windows x64。Python 543 项及 66 个子测试、前端 51 项通过。源码与解压版的 25 组工程及结果一致，共 280 个原报、14,942 条事件。逐包 CSV 25/25，协议与信任 4/4。两套页面各通过 M16、M17 的五类场景、十组对照和自建工程撤销。[X-07 复验已关闭](x-feedback.md)。下列浏览器步骤在联调清单之外独立执行。另一台电脑的断网启动和默认浏览器自动唤起尚未实测。

### 分层与整网复核

用工作台公开控件从零设备起步，只载入标准协议库。程序版本、输入及输出字节一起比。逐个回调复测时，测试脚本传递上一步结果和收片快照。新版页面也可将步骤和字段引用保存为[组合实验](../../contracts/v1/experiments/README.md)，按依赖顺序执行。整网由协议栈传递实际报文。以下数值用于复核本次输入。

1. **独立回调。** 用 UDP 40000 → 9000、1472 B 载荷构造 1500 B IPv4 报文。源和目的分别为 172.20.11.10、172.20.22.10。标识为 13，TTL 从 64 经首跳变为 63。用 `std-ipv4-v2` 转发，指定出口 700 B，应得到总长 700、700、140 B，偏移 0、85、170，TTL 均为 62。只改出口到 1500 B 时一报转发。另构造 DF 为真的输入，700 B 出口返回 `need_fragment`。
2. **相邻层。** 依次取第 3、1、2 片，通过 `std-ppp` 编码与解码，核对字节，向 IPv4 接收回调提供当前片和此前各片。期望 `wait → wait → deliver`。重组后的 1480 B 交回 `std-udp`，还原全部 1472 B。含上一步共 17 次独立试运行，覆盖正常、变参及乱序，部分回调重复调用。
3. **从空白复现课题二。** 两侧各一台主机经交换机到 R1、R4。两端网段为 172.20.11.0/24、172.20.22.0/24，主机 .10，网关 .1。PPP 依次接 R1–R2、R2–R3、R3–R4、R1–R4，用 10.70.12.0、10.70.23.0、10.70.34.0、10.70.14.0 四个 /30，每对设备按上述顺序分别用 .1 和 .2。以太网 1000、PPP 256 kbit/s，传播均为 50 ms。RIP 周期 2000 ms，预热 5200 ms，关闭冷启动 ARP。直达链路初始断开，−2700 ms 接通，5000 ms 断开，11000 ms 恢复。左端从 250 ms 开始每 500 ms 发一报，共 30 报，IP 总长 1500 B。只改 R2 发往 R3 的出口 MTU，700 → 1500 B。两轮均交付 28 报，第 11、12 报无路由，分片 30 → 0。R1 在 6053 ms 换路，11053 ms 回切。
4. **把同一原报带回独立试验。** 取上述工程实际绕行的原报，本轮为 F1 第 13 报。使用该报 UDP 解码后的载荷作为第 1 步输入，或按 `protocols/wire.py` 的 `application(13, 1472)` 重建。700 B 组的 #840 决策、#841 分片、#845 至 #847 线上帧、#918 重组、#919 UDP 解码、#920 交付可相互印证。两组共核对 13 次调用的输出字节、另核对三帧 TX，全部一致。PPP 有 5、6、0 个需转义的字节，三帧实际占 713、714、148 B。独立乱序试验只比较对应片和最终载荷。
5. **独立设计第二个问题。** A、B、C 分别接一台交换机的 p1、p2、p3，使用 172.31.9.10、.20、.30 和 /24。初始均为 1000 kbit/s、10 ms。先在 100、1200 ms 由 A、B 分别向 C 发一份 80 B 原报预热，再在 3000 ms 同时各发 1500 B。只把 p3 到 C 的链路降至 100 kbit/s。两帧在 3023 ms 同到，1518 B 帧发送耗时向上取整为 13 → 122 ms。第二帧的 `queuedMs` 同为 13 → 122，最终交付时刻 3059 → 3277 ms，两轮均交付 4/4。

另测两组单变量。全协议校园网保留两版 ARP 应答程序，只切换角色，使目的主机按本地 IP 静默，交付从 3/5 变为 0/5。首个不同事件 #110 是程序版本变化，到 #152 才出现不同动作。两机直连用 128 kbit/s、2 ms，发 8 份 1500 B 原报。间隔 150 → 30 ms 时末帧排队 0 → 467 ms，两轮均交付 8/8。四组共八份回放经两套页面导入并核对 CSV，解压版命令行重算的完整结果一致。

### 从版本和空白建网记录重建教学样例

在 A 根目录执行，`$run` 为已验证的 Windows 联调目录。先按本节上方的解压版服务命令加 `--browser`，记录它实际输出的 `blank-*` 路径。该目录必须来自同一版本。审阅程序后，用新目录保存结果。

```powershell
$blank = Read-Host "输入该轮 blank-* 的完整路径"
$out = Join-Path $run ("lessons-" + (Get-Date -Format yyyyMMdd-HHmmss-fff))
& $py -m tests.core.recheck_teaching --trusted-local --run $run --blank $blank --out $out
if ($LASTEXITCODE -ne 0) { throw "教学样例复查失败" }
```

生成器对照 16 份工程和 8 份组合实验的源码、解压版完整结果。05 至 08 另外与浏览器导出的事件和 CSV 逐项比较。11 引用经过 17 个回调独立复测的混合业务。组合 07 和 08 分别从 11 的 ARP 请求、16 的 RIP 安装决策重新提取。组合 05 预期末步阻塞，06 预期只出现 `payload` 差异。输出目录内的 `分层与整网实验` 可交给使用者，`source`、`exe` 和 `summary.json` 留作开发复核。

### X-07 旧版复现与回归入口

**2026-12-29 · A `380e51c`、B `3672aa5`、C `2435814`**　前一版 A 已补上 [X-07 判失路径校验](x-feedback.md)。完整重跑 Python 543 项及 66 个子测试、前端 46 项通过。25 份源码和解压版结果与上版相同，逐包 CSV 25/25，协议与信任 4/4。解压版页面的五类场景、十组对照和自建工程撤销通过。Python 与 EXE 均拦截 X-07 的 4 份坏文件。该版页面可复现问题。

X-07 单独用 `node tests/core/recheck_loss_paths.mjs "$run"` 检查，详见[工作台复测](studio.md)。该命令脱机导入 TTL 耗尽与 DF 超 MTU 的回放，再分别截短路径，核对完整回放、原始事件、旧游标和 CSV。B `3672aa5` 会重现 8 次未拦截。自动联调清单的 `verified` 仅涵盖清单内的步骤。

### 场景对照与首轮问题复验

**2026-12-29 · A `552c2fb`、B `3672aa5`、C `2435814`**　Windows x64、CPython 3.12.16、Edge 150。A 在独立目录打包，完整复跑通过。B 的实现与自测见[工作台记录](https://github.com/seeleayaka/ComputerNetworkProject/blob/3672aa5/studio/verification.md)，X 的复现和结论见[整版检查](x-feedback.md)。

| 检查 | A 的实测 |
| --- | --- |
| 单元、模块和契约 | Python 538 项及 66 个子测试通过，前端 46 项通过 |
| 源码与 Windows 解压版 | 25 组输入和结果一致，合计 14,942 条事件。回放与逐包 CSV 25/25，协议与信任 4/4。解压版的 6 个前端文件与本次构建一致 |
| M16、M17 | 源码页、解压版页面分别通过空白与 5 种预设、10 组配对和应用、撤销、自定义工程检查。没有自动发起运行。直连工程不再误载入校园网 |
| 源码页实连 | 19 轮、12 组逐包比较，含自建双向流与扩展校园网。另跑 3 轮对象和地址检查。导入 25 份正常回放共 280 个原报，拒绝两种坏路径。实连参照取自 A `9f8a84a` 的已核对回放，已逐份确认与本次 25 份工程及结果相同 |

首次联调在 `test_preflight_without_session_trust_or_execution` 的跨站拒绝用例遇到 Windows 10053，未取得 HTTP 响应。原样重跑全套通过，另做 20 轮本机检查，跨站均返回 403、错误媒体类型均返回 415。原因尚未确认，保留原断言。打包提示缺少可选的 `tzdata`，本轮未用到真实时区。另一台电脑的断网启动和默认浏览器自动唤起仍待实测。

### 先前专项验证

Windows x64、CPython 3.12.16，运行时 A `118c961` 与 C `2435814`。530 项及 66 个子测试通过。源码与解压版各跑 25 组，各产生 14,942 条事件，全部对应一致。重跑旧版 A `9baed74` 与 C `ab9d25f` 的 25 份工程，所有回放 payload 保持不变。新版示例有 5 组仅改变 IPv4 程序 ID。M14、M15 的 10 组源码和解压版对照通过，满配正常组为 4092 条事件、536 帧发送、60 报交付。

解压到中文和空格路径，精简 PATH 后无参数启动。确认、拒绝、空输入及端口占用均按预期处理。标准库 17 个回调的动作与输出字节符合算例，3 种损坏输入均丢弃。PPP 发送程序返回单字节时，独立试运行可观察该字节，整网在发送前报 `BAD_DECISION` 并定位到第 2 行。约 15 秒触发超时，连续取消 3 次后同一连接重跑成功。断线重连后经 WebSocket 重跑 25 组，14,942 个事件与源码一致。构建时 PyInstaller 提示缺少可选的 tzdata，以上实验未使用真实时区。

B `9cb83a7` 搭配 A `04640be` 和 `9f8a84a` 时，均在 M16 将两主机直连误切到校园网，未执行到 M17 的应用步骤。两版的普通回放配对均能通过，故继续保留页面操作和工程快照检查。A `9f8a84a` 修正了 X-04 命令行路径核验，25 份正常回放保持一致。
