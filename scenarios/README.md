# C 组复测与答辩记录

最新结果见 [双版本复测与答辩](DELIVERY.md)。下方为首次源码联调记录，丢包路径漏记 R1 已由 A 在 0e18c89 修复。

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
