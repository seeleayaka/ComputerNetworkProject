# 开发组多模块联调手册

[设计](README.md) · [协议接口与仪表](protocols.md) · [已有 A+C 对照及手算](ac.md) · [完整产品验收](acceptance.md)

目的在于找出一个输入经过哪道接口后偏离预期。开发组自行跑完测试再交完整初版。每次保留固定提交、输入副本、完整回放、逐包 CSV 和失败断言。目录存在、构建成功或动画播放完毕均不足以证明交付。

## 1. 复现环境和执行顺序

从 A 组 Git 工作区使用 [Python 3.12 环境](source.md)。以下命令适用于 PowerShell。先核对版本，不自动拉取或合并分支。源文件可信后才运行测试和程序。所有输出使用新目录。

```powershell
$py = ".\.venv\Scripts\python.exe"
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

## 3. 跨分支回归和定位

- `python -m netsim.integration --prepare` 导出本地提交。对照 manifest 的完整 SHA，审阅代码后用 `--core`、`--protocols` 固定版本，执行 [A+C 验证与打包](ac.md)。`--verify` 自动跑 11 组标准与变体、6 组全协议实验、8 组跨拓扑与物理参数对照。`--package` 另在解压后重跑这 25 组，分别核对输入工程和完整回放 payload。
- B 到位后加 `--with-studio --studio <已审阅的提交号>`。构建后必须在实际网页复跑 M01、M03–M06、M11、M12。空画布、改线、保存重开、端口方向和离线启动按 [P0-00、09、11、12](acceptance.md) 补齐。
- 来源不同的结果先核对输入及程序版本。对齐同一包用 flowId 和 ordinal，对齐同一帧用 frameId。一次运行内部按 seq 和 parentSeq 追溯。对比数据要取同一事件前缀，不能用终值给过去的仪表补数。
- 反馈只需一条记录，含用例号、提交号、唯一改动、输入文件、首个错误事件或字段、期望、实测、重跑命令及证据位置。失败修复后保留最小回归用例。

## 4. 用一个工程覆盖全部 17 个回调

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

A `4ddfa82` 加 C `b9ca881`，Windows x64、CPython 3.12.16。470 项及 66 个子测试通过。源码与 Windows 解压版各跑 25 组，各产生 14,942 条事件，全部对应一致。旧基线 A `b34665f` 与 C `549d12b` 的 19 组回放 payload 逐组保持不变。

解压版以精简 PATH 启动本机服务。标准库的 17 个回调通过 WebSocket 逐一对照，动作与输出字节均符合算例。PPP 编码故意返回非法帧时，服务报 `BAD_DECISION` 并定位到程序第 2 行。随后在同一连接复跑 6 个场景，回放均与命令行相同。构建时 PyInstaller 提示缺少可选的 tzdata，以上实验未使用真实时区。

B `aa99946` 的 20 项测试与旧 11 组回放复核通过。无头 Edge 150 接本机服务，实测空白搭网、改线、保存重开、三主机双向发包、泛洪、跨网段 TTL、改道、MTU、DF、缺片和 RIP 拒收与恢复，均通过。新增协议库工程在草稿校验阶段受阻，见[页面复现步骤](studio.md)。仍需在新版页面复核协议编辑、仪表回退和失败恢复，并在独立电脑断网启动整版。
