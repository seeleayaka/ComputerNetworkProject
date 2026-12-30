# C · 设备协议与实验交接

当前版本接续 `549d12b`，在原有 `protocols/`、`scenarios/` 和 `tests/protocols/` 开发。C `b9ca881` 配 A `4ddfa82` 可运行全部 8 种协议的 16 个角色、17 个回调。分支保留独立历史。单独检出本分支仍是早期内核，先用 A 的集成工具按提交组装。

## 从一个程序看整网

1. 阅读[独立协议库](../scenarios/standard.library.json)或 [Python 模板](templates/)。交换和 RIP 接收复用 [bridge.py](bridge.py) 和 [rip.py](rip.py)。同一源码可选给不同角色，各参与者的实例独立。修改模板后在组合目录运行 `python scenarios/build.py` 重建工程和库。
2. [五报工程](../scenarios/programmable.project.json)没有设备程序绑定。服务由 [services.py](services.py) 和 [internet.py](internet.py) 接入。ARP 先走 Ethernet 解码，RIP 与业务共用 UDP、IPv4，PPP 用实际转义帧和校验码。分片接收方只看到当前报文和先前已收的分片。
3. 改一个角色，先独立测试，再把同一库装入直连、交换或跨网段工程。看 PROTOCOL、SWITCH、RIP_RX 的程序版本和动作，再查 TX、RX 和 DELIVER。只有服务返回 None 时走默认实现，非法返回终止本次运行。

见[复现命令和实测结果](../scenarios/README.md)与[角色对照测试](../tests/protocols/test_roles.py)。下文保留首次开发的历史记录。

2026-12-29，lab/protocols，基线 a7b5027，接口 v1，Python 3.12。提交号见 git log --oneline -- protocols scenarios tests/protocols。集成前请 A 复核。

## D1 · P0-07、01、08

设备入口见 netsim/api/README.md。on_start 初始化直连和计时，on_link 撤销断口表项，on_frame 验帧再决策，on_timer 处理到期，on_send 接收业务编号并封装。通过 ctx.send 提交线上字节，after/cancel 调度，emit 记录本机事件，capture/resume 保留待发归属。

- bridge.py 沿用 contracts/v1/examples/lan3.project.json 的 on_frame，返回 learn、outputs、reason。第二份 IPv4 单播从 p1 入，标准出 p2，换 flood.py 后出 p2 和 p3，禁止回送 p1。排除 ARP 广播。
- rip.py 的 on_entry 返回 action、metric、reason。通告 3 加一为 4，同邻居同度量 refresh，毒化 invalidate，安装 install，保留原路 ignore。
- 用 a7b5027 的 src/wire.js 和 src/ipv4.js 的 Campus.pack 复算。192.168.10.10 到 192.168.20.10，标识 9，TTL 63，UDP，1480 B 载荷，首部为 45 00 05 DC 00 09 00 00 3F 11 D6 A3 C0 A8 0A 0A C0 A8 14 0A。校验字段置零后反码和为 295C，取反 D6A3。出口 MTU 620，偏移 0、75、150，片长 620、620、300。

根目录执行 python -m pytest -q tests/protocols/test_policy.py。使用 v1 的八组快照和一组泛洪对照，仅验证策略，不能当作完整交付记录。

## D2 · P0-07

2026-12-29，前序 8f700ca。C 提供 register_devices 和 scenarios/lan3{,-flood}.project.json。由 A 的 f68dd4b 中 probe_frames.py、probe.py 提取基础编码及交换机逻辑，新增按出口隔离的 ARP 队列、合并请求、断口清理与归属恢复。保留旧演示。

根目录用 python scenarios/build.py 重建，python -m pytest -q tests/protocols 复测。在仅有 D1 的分支，test_runner 模块因缺少 A 的 runner 跳过。联调时把 lab/core f68dd4b 的独立工作目录和 C 根目录依次放入 PYTHONPATH，用 python -P -m pytest -q tests/protocols。CPython 3.12.16 联调 15 项通过。第二份单播出 p2 或 p2+p3，C 收到 0 或 1 份 IPv4，后者由 MAC 过滤，均只交付给 B 一次。见 test_runner.py，B 可直接载入工程。独立打包待 A、E 复测。

## D3 · P0-05、06

2026-12-29，前序 013987e。新增 direct.project.json、PPP 编解码、直连路由、ICMP 和首部复算。按 D2 命令联调累计 20 项通过。双网段 1500 B 正常交付，TTL 从 64 到 63。只改 TTL 为 1 生成并收到 11/0。只改 PC-A 为 /16 后直接查询 PC-B，等待 1500 ms 超时。见 test_ip.py 和 test_runner.py。PPP 校验向量 123456789 线上低字节在前为 6E 90。

## D4 · P0-01、08

2026-12-29，前序 b1b6eaf。campus 与 campus-reject 仅 R1 的绑定不同。RIP_TX 的 neighborIp 为线上组播目的 224.0.0.9，RIP_RX 为实际源地址，payloadHex 从 Response 字段起。周期与触发更新、毒性逆转、12 s 失效、8 s 回收由各自设备执行。按 D2 命令 22 项通过。test_route_and_reject 将两组都调为 128 B 隔离分片因素，实测 R1 目的度量 2、16、4、2，拒收组未经过 R2，主路恢复后末包交付。1500 B 完整场景在 D5 验证。

## D5 · P0-02、03、04

2026-12-29，前序 f423934。按 D2 联调 26 项通过。下表是 C 的联调结果，供 E 另行复算。字段顺序为发送、交付、丢失、生成片数。

| 输入 | 实测 |
| --- | --- |
| campus | 30 / 28 / 2 / 30 |
| 仅 R2 的 ppp23 出口改为 1500 | 30 / 28 / 2 / 0 |
| 仅置 DF | 30 / 18 / 12 / 0 |
| campus-reject | 30 / 18 / 12 / 0 |

标准组 R1 在 5000 ms 失效，6053 ms 改道，11053 ms 回切。第 13 报 6250 ms 发送，6750 ms 经备用路交付。test_campus_and_missing_piece 动态选取首个成功绕行原报，再丢第 2 片，1000 ms 从目的端第一片到达起算。test_reassembly.py 覆盖乱序、重复、重叠和再分片。v1 未提供缓存单片事件，收齐时 REASSEMBLED 给出全部区间，缺片用 RX 与 DROP 核实。若 B 需逐片缓冲表，请 A 增加接收片事件，勿用虚假 DROP 代替。

## D6、D7 准备 · P0-10 与复测边界

2026-12-29，前序 9b6f1df。见 scenarios/README.md 的三轮独立工作进程、逐包导出、手算与协作事项。新增 test_devices.py。初次尝试把 RecordingContext 推进到 300000 ms，超过接口上限 120000 ms。现分别验证默认 300000 ms 注册值和仅测试时缩至 1000 ms 的老化行为。补测还包括 ARP 合并、RIP 超时和回收、毒性逆转与按 MTU 拆报。C 单分支 22 项通过，A 的 runner 模块未集成故跳过一组；按 D2 命令联调 30 项通过。

## 2026-12-29 · P0-02 补查

基线 cd24114 与 A 0e18c89。direct 只改 R1 的 lan2.mtu 为 620，冷 ARP 原先会令后两片继承 ARP 控制归属，收齐三片后 relatedSeq 只列出一个先前 RX。把 ARP 广播限定在独立的 resume 作用域，保留各分片原有 SPLIT 归属。另测 PC-A 的 eth0.mtu 为 620，修复原先无条件 source_mtu 丢弃。主机以 on_send 注入的网卡作为 SPLIT 入口和出口，源分片不减 TTL，DF 置位时本地拒发。

组合源码运行 python -m pytest -q tests/protocols，共 33 项通过。test_split_before_cold_arp 分别验证主机与路由器分片、3 个接收事件、单次交付和注入第 2 片超时。

## 2026-12-29 · P0-00、01、09 补测

前序 6a250d9。联调基线更新为 A 0e18c89，运行 test_runner.py 的报告断言需该版本。组合源码 35 项协议测试通过。test_two_switches_rewire_and_isolate 完成四主机两交换机的 JSON 改线保存重开，S1 单改泛洪后 S2 保留学习策略，两轮仅交付一次。仅覆盖数据和协议，B 的实际画布操作另验。test_rapid_flap_and_csv_loss_cause 验证 1 ms 内断开重连、再次断开与恢复，以及标准组 10/12/8 分段、第 11 和 12 报在 R1 实际丢弃于 5376、5876 ms。旧交接所列路径遗漏问题已由 A 修复。
