# v1 教学样例

本目录提供 D1 手工编排的模拟数据，供 B 做回放、C 核对回调、E 独立复算。未运行协议栈，不能用作验收成绩或实验实测。输入依据 [wire.md 的 lan3](../../../docs/python-lab/wire.md) 和 [运行时约定](../../../docs/python-lab/runtime.md)。回放的 `build` 为 `d1-synthetic`，`warnings` 保留来源提示。

[D2 对照实验](../../../docs/python-lab/d2.md)另提供 [bridge-flood.py](bridge-flood.py)。检查源码后，可将它放入三主机工程副本的 bridge 槽，观察 C 的 IPv4 收帧数变化。该文件是程序输入，D1 的静态回放仍原样保留。

**D3 和 D4 装配输入**。用 [direct.project.json](direct.project.json) 检查双网段与一台路由器，用 [campus.project.json](campus.project.json) 检查四台路由器、PPP 双向 MTU、预热和故障时序。两份工程包含可编辑的 bridge 和 rip 接口示例。内核可直接检查地址与排程，运行需要 C 注册的完整设备栈。未附预编的路由结果。

| 用途 | 读取顺序 | 期望 |
| --- | --- | --- |
| 新建 | [blank.project.json](blank.project.json) | 可以保存，运行时提示先添加设备 |
| 成功回放 | [lan3.project.json](lan3.project.json) → [run.start.json](run.start.json) → [run.accepted.json](run.accepted.json) → [run.completed.json](run.completed.json) | 以同一 `runId` 关联三条消息，初始停在第 1 条事件之前 |
| 不存在的端口 | [invalid-port.project.json](invalid-port.project.json) → [invalid-port.error.json](invalid-port.error.json) | B 的 `eth9` 不存在，错误指向 `/links/1/a/portId`，跳过接受消息 |
| 语法错误 | [script.project.json](script.project.json) → [script.error.json](script.error.json) | S1 绑定第 2 版程序。第 4 行第 29 列缺少冒号，保留上轮回放 |
| 本地回调 | [policy-cases.json](policy-cases.json) | `bridge` 取每次决策前的 MAC 表，`rip` 给出四项独立决策。各组 `inputs` 用 Python 参数名，`expected` 为示例返回值。这份文件仅供本地测试 |

导入时只读取数据。`run.start` 的 `trusted` 表示示例中的提交动作，不能沿用于新工程或作为自动执行许可。

## 单步核对

| seq | 时间 / ms | 游标处应显示的内容 |
| --- | --- | --- |
| 1–4 | 250 | B 向 A 发送首份原报。ARP 缓存为空，先发广播 |
| 5–8 | 261 | S1 收帧。第 6 条才学到 B 在 p2，第 7、8 条分别从 p1、p3 发出同一广播的两份副本 |
| 9–14 | 272 | A 缓存 B，C 忽略请求。A 的应答帧追溯到第 11 条，不能把第 13 条当作它的直接原因 |
| 15–19 | 283–294 | S1 学到 A 在 p1，单播应答送至 B。B 缓存 A |
| 20–25 | 294–318 | B 的业务帧经 S1 到达 A，只交付一次 |
| 26–34 | 1250–1274 | A 命中缓存，第 31 条显示 S1 仅选 p2，B 收到并交付。C 只看到了首轮 ARP 广播 |

单步按 `seq`，拖动到某毫秒时应用该毫秒的全部记录。后退时从 `initial` 的副本重新应用表格替换。最后发包为 1250 ms，追加 2500 ms 观察时间，故 `endMs` 为 3750。

## 字节和复核

每条 TX 的 `frameHex` 是完整以太网帧，含填充和低字节在前的 FCS。ARP 为 64 B，UDP 业务帧为 146 B。1000 kbit/s 下串行化分别占 1、2 ms，另加单跳传播 10 ms。帧格式和 UDP 载荷沿用基线 `db0efed` 的 [wire.js](../../../src/wire.js) 和 [lan.js](../../../src/lan.js) 中的 `appBytes`。载荷首 4 B 是大端业务编号，此后第 `i` 个字节为 `(packetId * 37 + i * 13) % 256`，下标从 0 起。

在已安装开发依赖的仓库根目录运行 `python -m pytest tests/core/test_examples.py`。检查包括工程与消息、错误定位、帧长与校验和、同刻事件、分叉与状态表，以及用测试替身校验两类回调的输入输出。
