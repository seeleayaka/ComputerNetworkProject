# C · 设备协议与实验交接

2026-12-29，lab/protocols，基线 a7b5027，接口 v1，Python 3.12。提交号见 git log --oneline -- protocols scenarios tests/protocols。集成前请 A 复核。

## D1 · P0-07、01、08

设备入口见 netsim/api/README.md。on_start 初始化直连和计时，on_link 撤销断口表项，on_frame 验帧再决策，on_timer 处理到期，on_send 接收业务编号并封装。通过 ctx.send 提交线上字节，after/cancel 调度，emit 记录本机事件，capture/resume 保留待发归属。

- bridge.py 沿用 contracts/v1/examples/lan3.project.json 的 on_frame，返回 learn、outputs、reason。第二份 IPv4 单播从 p1 入，标准出 p2，换 flood.py 后出 p2 和 p3，禁止回送 p1。排除 ARP 广播。
- rip.py 的 on_entry 返回 action、metric、reason。通告 3 加一为 4，同邻居同度量 refresh，毒化 invalidate，安装 install，保留原路 ignore。
- 用 a7b5027 的 src/wire.js 和 src/ipv4.js 的 Campus.pack 复算。192.168.10.10 到 192.168.20.10，标识 9，TTL 63，UDP，1480 B 载荷，首部为 45 00 05 DC 00 09 00 00 3F 11 D6 A3 C0 A8 0A 0A C0 A8 14 0A。校验字段置零后反码和为 295C，取反 D6A3。出口 MTU 620，偏移 0、75、150，片长 620、620、300。

根目录执行 python -m pytest -q tests/protocols/test_policy.py。使用 v1 的八组快照和一组泛洪对照，仅验证策略，不能当作完整交付记录。
