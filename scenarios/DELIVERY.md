# C 组首次双版本交接 · 2026-12-29

以下为早期 11 组记录。当前的 25 组复测、标准库和自动打包命令见[场景入口](README.md)。

A lab/core 0e18c89，C lab/protocols f26c39c，v1。Windows 11、CPython 3.12.16、PyInstaller 6.22.3。以下数据由 C 联调取得，D 写报告时标注基线，E 仍需独立验收。C 的代码和测试均在协议分支，未合入集成分支。

## 1. 复测范围与复用方法

1. 组合源码包含 A 的 netsim、contracts、tests/core、docs/python-lab、requirements-dev.lock 及 C 的 protocols、scenarios、tests/protocols。安装 A 的锁定依赖。在组合根目录运行 python -m pytest -q tests/core tests/protocols，通过 325 项和 66 个子测试，其中 C 35 项。另有[两项独立复核](../protocols/REVIEW-A.md)在此版本仍可复现，不纳入通过数。
2. 用 A 的 python -m netsim.package 构建 Core 包，解压到含中文与空格的新目录。只在解压副本按 A 的集成目录规则放入 C 的 protocols/*.py 到可执行目录的 _internal/protocols、五份 JSON 到 scenarios。PyInstaller 提示未找到隐藏导入 tzdata，以下命令行实验未遇到相关错误。
3. 通过 --stack protocols 调用实际 Windows 程序，检查 build 为 protocols-v1。两版各 11 轮，每轮单独进程。每版首尾标准组 payload 相同，两版之间逐组工程及完整 payload 相同，排除信封 runId。当前无 B 的 studio/dist。此为命令行复算，未验证正式打包页面、物理断网或干净机器。
4. A 的本机 HTTP 场景列表可加载五份输入。通过回环 WebSocket 逐份发送，五份 run.completed 的 payload 均与对应源码命令行版本相同。B 可对照下表核实首尾事件数。未替代 B 的浏览器操作。

在组合源码根目录审阅五份工程程序，确认是团队本地代码后执行。输出路径应为不存在的新目录。交付版路径按实际位置提供，脚本将检查包内工程与源码输入一致。

~~~powershell
python tests/protocols/recheck.py --trusted-local --out build/check-source
python tests/protocols/recheck.py --trusted-local --exe "可直接运行程序/NetworkLab.exe" --out build/check-exe
python -m netsim compare build/check-source/campus.json build/check-exe/campus.json
python -m netsim report build/check-exe/campus.json --project build/check-exe/campus.project.json --link R1-R4 --route R1 192.168.20.0/24 --csv build/check-exe/campus-packets.csv
~~~

脚本逐组保存实际输入、完整回放、summary.csv。不得把临时测试环境、运行日志或个人路径提交进仓库。如 B 的画布需要显示断线在途状态，请先看复核记录。

## 2. B、D、E 复核表

本轮标准组源码运行号 cli-35773ea7b9ef4026b515b184ece955fb，Windows 运行号 cli-14795ce28e7842aa86ed2a46552fc5d7。原始输入和证据保存在本地 C复测 目录。事件序号仅对应此基线。

| 场景 | 发送 / 交付 / 丢失 / 生成片数 | 重点核对 |
| --- | --- | --- |
| lan3、lan3-flood | 各 2 / 2 / 0 / 0 | 34、43 个事件。第二份 IPv4 单播在 C 网卡出现 0、1 次 |
| direct | 1 / 1 / 0 / 0 | 44 个事件。网关 MAC、TTL、反码校验和 |
| campus、campus-repeat | 各 30 / 28 / 2 / 30 | 1264 个事件。10、12、8 份按发送时段分组 |
| campus-reject | 30 / 18 / 12 / 0 | 936 个事件。R1 拒收 R2 的目标前缀，无备用路 |
| mtu1500 | 30 / 28 / 2 / 0 | 仍经 R2，出口足够大 |
| df | 30 / 18 / 12 / 0 | R2 不能分片，源端收到 ICMP 3/4 |
| missing | 30 / 27 / 3 / 30 | 第 13 报第二片 seq 412 注入丢失，seq 528 重组超时 |
| mask16 | 1 / 0 / 1 / 0 | PC-A 直接查询异网 PC-B，等待 ARP 超时 |
| ttl1 | 1 / 0 / 1 / 0 | R1 生成 ICMP 11/0，源端收到差错 |

## 3. C 的现场演练

- 先运行 campus，选 R1 的 192.168.20.0/24。直连计 1，主路加一为 2，断线失效记 16。R2 通告 3，R1 加一为 4，经过三条路由器间链路。6053 − 5000 = 1053 ms 为改道耗时。首个成功绕行原报 6750 ms 交付，距故障 1750 ms，两者相差 697 ms。
- 切到第 13 报 seq 405，现场计算 (620 − 20) / 8 = 75，故三片起始字节为 0、600、1200，偏移为 0、75、150。三片总长之和为 1540 B，比原报多两个 20 B 首部。对照[逐字首部计算](README.md)。目的端 seq 442 收齐，443 仅交付一次。
- 改 R1 的 rip 绑定为 reject-v1。说明“拒收路由”和“允许路由但 DF 禁止分片”尽管同为 18 份交付，前者在 R1 无路，后者已到 R2、因 MTU 触发 3/4。查看事件判定原因。
- 展示本人缺陷修正 6a250d9。direct 只将 R1 出口 lan2 设为 620。首片等待 ARP 时，广播曾把后续分片归入控制事件，导致重组只关联一个先前 RX。改为限定广播的追踪作用域，三片均可由 relatedSeq 和 parentSeq 核对。现场用 python -m pytest -q tests/protocols/test_runner.py -k split_before_cold_arp 复算。
- 最后换回标准组，比较首尾回放。正式发布前由 A 复核 C 的提交，C 需用团队最终程序复跑，B 验证页面逐帧回放，E 在清洁环境验证 P0-12。
