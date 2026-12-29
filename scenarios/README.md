# C 组复测与答辩记录

## 自定义判据与单变量对照

选取下表中的工程，导入同一行的方案，检查工程中的程序后再主动运行。工程保存拓扑、协议和流量，方案只保存变量、取值和判据。修改取值顺序时，按组设置的期望数组也要同步调整。表中的数量仅适用于对应的原始工程。

| 工程 | 方案 | 如何核对 |
|---|---|---|
| [campus-mtu](campus-mtu.project.json) | [出口 MTU](studies/campus-mtu.study.json) | 比较 R2 转发第 13 报时的首包长度、第二片偏移和 H2 的重组。整轮丢失数单独统计。 |
| [roles-dns](roles-dns.project.json) | [DNS 回答](studies/roles-dns.study.json) | 两个查询都交付到 H2。H1 对 `lookup` 收到 192.0.2.7，对 `absent` 收到否定回答。客户端收到 2 次回答，取得 1 个地址。 |
| [roles-rip](roles-rip.project.json) | [RIP 周期](studies/roles-rip.study.json) | 2500 ms 内把周期设为 1000、2000 ms，两台路由器合计分别发出 8、6 次通告。R1 的 6、5 次 ROUTE 包含直连和刷新。两组均无业务流，交付率无样本。 |
| [direct](direct.project.json) | [TTL 下限](studies/direct.study.json) | TTL 为 1 时 R1 产生 ICMP 11/0，PC-A 收到 1 次，原报丢失。TTL 为 2 和 64 时 R1 分别以 1 和 63 转发，两组均交付。 |

### 第 13 报的 8 B 对齐边界

本工程沿用演示 l08 的 A-allow 拓扑、动作和流量，保留交换与 RIP 程序，其他协议使用内置实现。原有 [campus](campus.project.json) 的接口名不同。这里 H1 在 6250 ms 发出 F1 的第 13 报，主路已断开，原报经 R2.ppp2 绕行。IPv4 总长 1500 B，首部 20 B，载荷 1480 B。非末片最多携带 `8 × floor((MTU − 20) / 8)` 字节。偏移字段单位为 8 B。

| R2.ppp2 MTU（B） | 输出各包总长（B） | 第二片偏移 | 生成片数 | H2 重组次数 |
|---:|---|---:|---:|---:|
| 700 | 700、700、140 | 85 | 3 | 1 |
| 900 | 900、620 | 110 | 2 | 1 |
| 907 | 900、620 | 110 | 2 | 1 |
| 908 | 908、612 | 111 | 2 | 1 |
| 1500 | 1500 | 无第二片 | 0 | 0 |

900 到 907 之间增加的 7 B 还装不下一个新的 8 B 单位。到 908 时，第二片起点才从载荷的第 880 字节移到第 888 字节（从 0 计）。五组均应只交付第 13 报一次。整轮有 30 个原报，第 11、12 报在改道前因无路由丢失。

### 让 DNS 的判据失败

在原始 roles-dns 工程上，每次只改一处并重跑同一方案。

1. 把 `lookup` 的 `traffic.answerIp` 改为 `null`。H1 仍收到两个回答，但两个都不含地址。查看 H1 的 DNS `returned` 事件。
2. 重新载入原工程，在 `settings` 中添加 `"dropOnce":{"flowId":"lookup","ordinal":1,"nodeId":"R2","portId":"wan","fragmentIndex":2}`。第一个应答缺少第二片，H1 重组超时，只有 `absent` 收到否定回答。

两次实验的原报交付数都为 2，均未取得预期地址。可在合并了实验接口与协议的源码目录运行 `python -m pytest -q tests/protocols/test_studies.py`，从实际事件逐项核对四套方案和这两个反例。

## 三道单点故障挑战

先运行故障工程，选一条未通过的判据，沿事件找出原因。每次只改一处配置，保留预设变量和判据，再运行所有组。每道题的前两条提示帮助定位，第三条给出参考修复。

| 难度 | 任务 | 优先核对的证据 |
|---|---|---|
| 入门 | [查询都送到了，地址去哪了？](challenges/dns-reply.challenge.json) | 对比目的端 DELIVER 和发起端 DNS `returned` 的地址。 |
| 进阶 | [把 TTL 调到 64 还是不通](challenges/subnet-mask.challenge.json) | 核对 SUBNET 算出的下一跳、ARP 请求目标和 LOST 原因。 |
| 挑战 | [第 13 报为什么多出了分片？](challenges/second-mtu.challenge.json) | 对比 907、908、1500 B 三组的 SPLIT 发生在哪些设备上。 |

<details>
<summary>展开参考修复与复查要点</summary>

1. 把 `lookup` 流的回答地址恢复为 `192.0.2.7`。故障时 H1 已收到两个否定回答。修复后 `absent.test` 仍应返回否定回答。实验中的地址匹配以当前工程为准，挑战还核对原始配置，填写其他地址无法恢复原工程。
2. 将 `PC-A.eth0` 的前缀长度修回 24。原来的 /16 让两端看起来都在 192.168.0.0/16，PC-A 直接查询远端 192.168.20.10，最终 ARP 超时。修复后查询网关 192.168.10.1，TTL 为 1 的报文才会在 R1 触发 ICMP 11/0。
3. 恢复 `R3.ppp2` 的 MTU 为 1500 B。故障时 R2 输出的 908 B、612 B 两片中，首片又在 R3 被切成 900 B、28 B。两次操作累计生成 4 片，目的端收到 3 片。R2 的 MTU 为 1500 B 时仅 R3 分片，修复后沿途不再分片。

</details>

挑战文件只记录题面、三条提示、方案名和一个故障字段。服务读取配套方案及其原始工程，派生出故障副本。运行 `python -m pytest -q tests/protocols/test_challenges.py` 可独立复现故障和修复共 18 轮。另有 4 轮验证错误地址或 /23 前缀即使通过实验判据，仍不满足题目的配置要求。

## 逐设备选择与分层仪表

在审阅过的 A+C 组合源码目录中运行。设备开关和内置采集需要 A `ae27548`，整网 DNS 需要 A `8eb6183`，下列同层实验需要 A `9531649` 或更新版本。

先在无设备的应用层实验中运行 DNS。核对查询、回答与客户端解析三个回调，单独把第二步的 `answer_ip` 改为 `null` 可观察 `not_found` 和它与原预期的差异。

```powershell
python -m netsim experiment contracts/v1/experiments/dns-peer.experiment.json --trusted-local
```

再生成六份可编辑整网工程，使用新目录和新输出文件。下例先验证没有业务流的 RIP，把两条命令中的 `roles-rip` 换成下表的工程名可检查其他现象。

```powershell
python -m scenarios.device_roles ../role-inputs
python -m netsim run ../role-inputs/roles-rip.project.json --stack protocols --trusted-local --output ../roles-rip.json
python -m netsim report ../roles-rip.json --project ../role-inputs/roles-rip.project.json
python -m pytest -q tests/protocols/test_role_instruments.py tests/protocols/test_dns_network.py
```

| 工程 | 在回放中核对 |
|---|---|
| [roles-rip](roles-rip.project.json) 与生成的 `roles-rip-off` | 零业务流。R1 自选发送程序，R2 内置发送。双方在 52 ms 学到对端网段，2000 ms 再次通告，共 6 帧。只关 R2 的 RIP 接收后有 5 帧，R1 仍能学到 192.168.20.0/24，R2 只保留直连路由。 |
| [roles-builtin](roles-builtin.project.json) | 没有程序库，沿 ARP 请求、应答、UDP 交付核对实际输入、结果与 3 个以太网帧。 |
| [roles-lan](roles-lan.project.json) 与生成的 `roles-lan-off` | B 选择标准 UDP，C 选择计数版。只关闭 B 的接收后，18 次发帧不变，交付从 4 变为 2，C 的计数仍为 1、2。 |
| [roles-dns](roles-dns.project.json) | 两次 DNS A 查询经双路由器往返。首个回答为 192.0.2.7，R2 的 68 B 出口把 70 B 应答分成两片。第二个名称不存在，客户端仍收到有效响应。每个查询只交付一次。 |

## Echo 与可配置 UDP

[混合业务工程](traffic.project.json)需要支持 `Flow.traffic` 的内核。它与原 25 组对照分开运行。审阅工程源码后，在组合源码目录执行 `python -m netsim run scenarios/traffic.project.json --stack protocols --trusted-local --output traffic-result.json`，输出文件需尚不存在。

6 个原报依次为正常 Echo、指定二进制内容的 UDP、TTL 耗尽的 Echo、绕行分三片的 Echo、目的端静默的 Echo 和自动生成载荷的 UDP。预期去程交付 5 个，Echo 有 2 个有效应答。按同一 trace 查 `request → received → DELIVER → reply → returned`，静默时交付后只出现 `ignored`。识别号和序号均取 packetId，回程独立选路，初始 TTL 64，允许分片。两种 UDP 均从 12001 发到 5300，RIP 仍使用 520。

在独立源码副本用 A `bd581ed`、C `f2a4714` 实测。运行 `python -m pytest -q tests/protocols/test_traffic_codec.py tests/protocols/test_traffic_network.py` 可复测 27 项。执行 `python -m netsim report traffic-result.json --project scenarios/traffic.project.json` 可见两个有效 RTT 分别为 934 和 1046 ms。A 的 `contracts/v1/experiments/services.project.json` 去程 3/3 交付，正常应答 102 ms，静默组无 RTT。原 25 组工程、回放内容与逐包 CSV 和 C `2435814` 基线一致。

将混合工程的 R3.ppp23 出口 MTU 也设为 620 B，第 4 报去程由 R2 分片、回程由 R3 分片，实测 RTT 1000 ms。分别在两个出口丢第二片，前者没有交付，后者在 PC-B 交付一次、PC-A 重组超时且无 RTT。A `bd581ed` 的报告只识别去程分片，检查回程缺片需按方向核对实际 `RX`、`WIRE_DROP` 与 `REASSEMBLED` 事件。

## 早期完整协议库与 Windows 包复测

在 `lab/core` 工作区准备 Python 3.12 环境，获取并审阅 A、C 对应提交。下列命令把确认过的源码导出到独立目录，在 Windows x64 复测、打包、解压并比较全部回放。只运行已审阅的本机代码，程序拥有本机用户权限。

```powershell
git fetch origin lab/core lab/protocols
.\.venv\Scripts\python.exe -m netsim.integration --core 4ddfa82 --protocols b9ca881 --package --trusted-local
```

进入组合源码目录后，也可用同一解释器单独执行下列命令。输出文件名需未被使用。

```powershell
python -m netsim protocol --library scenarios/standard.library.json --test contracts/v1/protocols/request.case.json --trusted-local
python -m netsim run scenarios/programmable.project.json --stack protocols --trusted-local --output five.json
python -m netsim report five.json --project scenarios/programmable.project.json --csv five.csv
```

[独立库](standard.library.json)对应本机 `GET /api/v1/protocols/standard`，[完整示例](programmable.project.json)对应 `GET /api/v1/scenarios/programmable.project.json`。示例包含五个原报，预期正常交付、TTL 耗尽、绕行分三片后交付、DF 拒绝分片、恢复主路交付。PC-A 收到 ICMP 11/0 和 3/4，后者携带 MTU 620 B。

已复测 A `4ddfa82`、C `b9ca881`。源码和 Windows 解压版各 25 组、14,942 条事件。新增的 6 组由 [recheck.py](../tests/protocols/recheck.py) 生成。标准库与内置实现的发帧时间、端口、完整帧字节、逐包统计一致。丢第二片后交付数从 3 降到 2，关闭 ARP 应答后 5 报均超时，停止 RIP 通告后路由不可用。原 30 报校园网套用标准库仍交付 28 报。

下方与[双版本复测与答辩](DELIVERY.md)保留早期基线，丢包路径漏记 R1 已由 A 在 0e18c89 修复。

2026-12-29 · lab/protocols 9b6f1df + lab/core f68dd4b · v1 · CPython 3.12.16，Windows 源码联调。只合并这两份源码的相关目录做本地验证，没有发布合并版或复测正式可运行包。C 的单独分支仍基于 D1，运行命令需要 A 的 netsim、contracts 和锁定依赖。只在审核本地工程的 Python 源码后执行。

## 复测步骤

在同时含有 netsim、contracts、protocols、scenarios 的根目录，选择新的结果目录。下列命令按顺序执行。不要把结果日志加入源码仓库。

~~~powershell
$dir = "build/c-" + (Get-Date -Format yyyyMMdd-HHmmss)
New-Item -ItemType Directory -Path $dir
foreach ($name in "campus","campus-reject","campus-again") {
    $scene = $name.Replace("-again","")
    python -m netsim run "scenarios/$scene.project.json" --stack protocols --trusted-local --output "$dir/$name.json"
    if ($LASTEXITCODE -ne 0) { throw "仿真失败" }
    python -m netsim report "$dir/$name.json" --csv "$dir/$name.csv"
}
python -m netsim compare "$dir/campus.json" "$dir/campus-again.json"
~~~

| 输入 | 本次 runId | 发送 / 交付 / 丢失 / 生成片数 |
| --- | --- | --- |
| campus | cli-5432b7069967498c8fba21ceb7686a92 | 30 / 28 / 2 / 30 |
| campus-reject | cli-a58d39f765024d68b90a9332cd356524 | 30 / 18 / 12 / 0 |
| campus-again | cli-e055ed45d1ff4fb0bba78fdd3ee2e688 | 30 / 28 / 2 / 30 |

P0-10 的首尾比较返回 equal=true、firstSeq=null、changedPackets=[]。每次重跑的 runId 不同。正式包交付后还需 E 在干净环境核对 P0-12。

## 改一个变量的对照

- P0-07 用 lan3 与 lan3-flood。仅切换 S1 的 bridge 绑定。过滤以太网类型 0800 后看第二份原报的 p2、p3 出口。
- P0-05、06 用 direct。PC-A 的 192.168.10.10 与 PC-B 的 192.168.20.10 分别和 255.255.255.0 按位与得到不同网络号，改源端 /16 则两者同为 192.168.0.0。另开原工程将 ttl 改为 1，核对 ICMP 11/0。
- P0-01、08 用 campus 与 campus-reject。两份工程都含标准和拒收模板，只改 R1 的 rip 绑定。R4 直连网段记 1，R3、R2 依次加 1，R1 接受 R2 的 3 后再加 1 得 4。主路 5000 ms 断开，6053 ms 安装备用路，耗时 1053 ms。11000 ms 恢复，11053 ms 回切，耗时 53 ms。业务交付时间另算。
- P0-02 缺片在 campus 的 settings 增加 dropOnce 值 {"flowId":"data","ordinal":13,"nodeId":"R2","portId":"ppp23","fragmentIndex":2}。先从本轮回放确认首个成功绕行序号。P0-03 仅改 R2 的 ppp23.mtu 为 1500。P0-04 从原工程仅改 flows[0].df 为 true。

## 第 13 报现场手算

标准组 seq 394 发出，402 经 R1，405 在 R2 分片，442 重组，443 交付。发送到交付耗时 6750 − 6250 = 500 ms。首部 20 B，1480 B 数据中每个非末片最多承载 8 × floor((620 − 20) / 8) = 600 B。

| 数据区间 | 总长 | 偏移 | MF | TTL | 首部校验和 |
| --- | ---: | ---: | ---: | ---: | --- |
| [0,600) | 620 | 0 | 1 | 62 | BB0F |
| [600,1200) | 620 | 75 | 1 | 62 | BAC4 |
| [1200,1480) | 300 | 150 | 0 | 62 | DBB9 |

首片按 16 位大端相加，校验字段先清零。4500 + 026C + 000D + 2000 + 3E11 + 0000 + C0A8 + 0A0A + C0A8 + 140A = 244EE（十六进制）。高位 2 回卷得 44F0，按位取反得 BB0F。接收方连同 BB0F 求和得到 FFFF。

## 给 A、B、D、E 的交接

- A 复核 register_devices、计时及事件归属。当前回放 packet-11、12 的 no_route 发生在 R1，CSV 路径止于 S1。runner/replay.py 只在部分事件更新路径，请 A 核对 DROP 时是否应包含最后收到报文的路由器。不得把 LOST 终态结算时刻当作实际丢弃时刻。
- B 载入五份 project.json，按事件序号选帧。v1 无独立单片入缓存事件，缺片请结合 RX、WIRE_DROP、超时记录分析。
- D、E 使用各自集成版的运行编号核对，以上手算仅对应本次 C 的源码联调。通过 python scenarios/build.py 可以从模板重新生成五个输入，手改实验请另存副本。
