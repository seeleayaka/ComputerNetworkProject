# Python 设备与策略接口 v1

适用 CPython 3.12。C 的协议代码只依赖标准库和 `netsim.api`。D1 提供设备工厂、回调与策略校验、手动测试环境。D2 由 A 的 [runner](../../docs/python-lab/d2.md) 接通排队、程序加载和事件记录。仅导入 `netsim.api` 不会读取或执行工程源码。

**C 接入命令行**。在 C 的 `protocols/__init__.py` 中提供顶层函数 `register_devices(registry, settings)`，按[注册示例](../../docs/python-lab/d2.md#4-c-注册自有设备)逐种注册，返回 None。使用 `python -m netsim run contracts/v1/examples/direct.project.json --trusted-local --stack protocols` 或 `python -m netsim serve --trusted-local --stack protocols`。该入口只加载同一工作目录中与 netsim 并列的本机协议包，且只在每轮新进程中导入。项目 JSON 不能传模块名。缺包、导入或注册失败会报错，不切换到联调栈。省略 `--stack` 时沿用原来的样例或同网段联调模式。

## 新实验从协议和角色开始

使用 `protocol_catalog()` 读取同一份回调元数据，通过 `check_protocol(program, protocol, role, callback, **inputs)` 单测。见[角色、服务和数据契约](../../docs/python-lab/protocols.md)及[无设备测试](../../tests/core/test_protocol_contracts.py)。下面的 bridge 和 rip 是兼容旧版的两个专用适配器。

## 先跑一个离线用例

在仓库根目录运行。第一个命令只用标准库，第二个命令还核对共享样例及回放。

```powershell
python -m unittest discover -s tests/core -p "test_api*.py"
python -m pytest -q tests/core/test_api_decisions.py tests/core/test_api_devices.py tests/core/test_examples.py
```

下面读取 [八组策略输入与预期](../../contracts/v1/examples/policy-cases.json) 中的最后一组交换机快照，用固定返回值核对接口。示例字节仅用于观察发送请求，不能作为 Ethernet 编码或真实交付的证据。

```python
import json
from pathlib import Path
from unittest.mock import Mock

from netsim.api import Port, check_bridge
from netsim.api.testing import RecordingContext

cases = json.loads(Path("contracts/v1/examples/policy-cases.json").read_text("utf-8"))
case = cases["bridge"][-1]
args = case["inputs"]
ctx = RecordingContext("S1", [Port(p, "ethernet", True) for p in args["ports"]], args["now_ms"])
program = Mock()
program.on_frame.return_value = case["expected"]
result = check_bridge(program, **args)
ctx.emit("SWITCH", {
    "srcMac": args["frame"]["src"], "dstMac": args["frame"]["dst"],
    "ingress": args["ingress"], **result,
})
for output in result["outputs"]:
    ctx.send(output, b"probe")
assert ctx.sent == [("p2", b"probe")]
assert ctx.events[0][0] == "SWITCH"
```

## 设备装配与调用

1. A 的 runner 每轮创建独立的 `Registry()`，对每种设备调用一次 `register(type, factory)`，再按设备调用 `build(type, ctx, bindings)`。单轮独立进程也可直接导入模块级 `register`、`build`。同一注册表拒绝覆盖。测试用新注册表替换工厂。
2. 传入的 `bindings` 将本机槽名映射到无参 `Program` 类的实例。主机传 `{}`，交换机传 `{"bridge": 实例}`，路由器传 `{"rip": 实例}`。同一版本在不同设备上各建一个实例。D1 测试直接传本地测试对象。工程中的版本 ID 由 A 保管。
3. C 提供 `DeviceFactory(ctx, bindings) -> DeviceStack`。工厂取得的 `bindings` 是只读映射，槽已包好校验。直接调用 `bindings["bridge"].on_frame(...)` 或 `bindings["rip"].on_entry(...)` 即可。只测程序时可直接用 `check_bridge(program, **inputs)` 或 `check_rip(program, **inputs)`。

设备栈需实现以下五个同步方法，均返回 `None`，未用到的入口也保留方法。可参考 [ProbeStack](../../tests/core/test_api_devices.py)。调用时序按[运行时约定](../../docs/python-lab/runtime.md)。

| A 调用 C | C 获得的本机输入 |
| --- | --- |
| `on_start()` | 每轮一次，初始化本机状态及定时器 |
| `on_link(port_id, up)` | 已更新的真实通断变化 |
| `on_frame(port_id, raw)` | 入端口及不可变线上 `bytes` |
| `on_timer(key)` | 本设备已到期且仍有效的命名定时器 |
| `on_send(flow_id, ordinal, packet_id, dst_ip, ip_bytes, ttl, df)` | 仅源主机。流内序号与全轮原报号均从 1 起，`ip_bytes` 包含 IPv4 头 |

`DeviceContext` 暴露 `node_id`、`now_ms` 和按 ID 排序的只读 `ports`。每个 `Port(id, medium, up, mac, ip, bits, gateway, mtu)` 为冻结值，不适用的地址字段填 `None`。通断改变后从 `ctx.ports` 重新读取。MTU 属于本机出口，范围 68–1500 B。

| C 请求 | `RecordingContext` 的观察方法 |
| --- | --- |
| `ctx.send(port_id, raw)` | 在线请求进 `sent`，断口请求进 `wire_drops`，未知口报错。只接收 `bytes` |
| `ctx.after(key, delay_ms)`、`ctx.cancel(key)` | 正整数延时，同名覆盖。查 `timers[key]` 的绝对毫秒值 |
| `ctx.emit(kind, data)` | `events` 记录本机请求的 JSON 副本，尚未分配回放序号 |
| `ctx.decide(protocol, role, callback, port_id=..., validate=..., **inputs)` | 用构造时 `policies={(协议, 角色): 实例}` 选择回调。未选返回 None。选中时先校验返回类型，再调用可选的本机 `validate(result)`。不符合 MTU、校验和、分片覆盖等条件时抛 `BadDecision` |
| `ctx.use_explicit_arp()` | 正式端点在构造时声明自己在 Ethernet 解码成功后分派 ARP。手动环境不截获帧。兼容模式下原有栈仍由内核适配 |
| `handle = ctx.capture()`、`with ctx.resume(handle): ...` | 暂存及恢复异步等待的因果归属。离开作用域自动复原，跨设备句柄报错 |

`port_id` 和 `validate` 仅供本机栈标记观测端口、核对待提交的结果。两者均可省略，均不会传给学生程序。零设备试运行校验固定输入输出，运行到真实设备时另验现场约束。

测试驱动可以用 `ctx.advance_to(ms)` 推进时间，`ctx.start_trace()` 切换因果归属，`ctx.set_link(port_id, up)` 更新端口并返回状态是否改变。测试显式调用栈方法喂帧、通知通断或触发定时器。替身不自动调度，也不计算路径或指标。

## 两个程序槽

- `BridgeProgram.on_frame(ingress, frame, ports, fdb, now_ms)` 接收帧头、ASCII 排序的在线口元组、MAC 到端口的只读表。帧头含 `src`、`dst`、`ether_type`。返回 `BridgeDecision` 字典，恰含布尔 `learn`、列表 `outputs`、非空文字 `reason`。出口不得离线、越界、重复或回送入口。空列表表示过滤。
- `RipProgram.on_entry(ingress, neighbor_ip, entry, current, now_ms)` 每次接收一条 `{prefix, metric}` 与同前缀的 `{prefix, metric, via, port, direct}` 或 `None`。返回 `RipDecision` 字典，恰含 `action, metric, reason`。直连只允许 `ignore`。安装用 `install` 和 1–15，撤销用 `invalidate` 和 16，`ignore`、`refresh` 的度量填 `None`。刷新和撤销都要求当前有效项来自本入口、本邻居。刷新还要求通告度量加一等于当前度量。
- 所有结构化输入均为只读快照。校验通过后由 C 应用动作。非法返回抛 `BadDecision`，回调自身异常直接向上交给 runner，没有默认策略兜底。

## C 的协议边界与事件

C 经 `ctx.emit(kind, data)` 传普通 JSON 数据，字段用小驼峰。表内列的是提交给 A 的字段。完整回放结构、首部和表行见 [wire.md](../../docs/python-lab/wire.md) 与 [v1 消息规范](../../contracts/v1/message.schema.json)。

| 模块 | C 处理与请求 | C 提交的 kind 及 data 字段 |
| --- | --- | --- |
| Ethernet II 与交换 | 收帧验 FCS，再调 bridge，按结果学表、提交出口，通断及定时器清表 | `SWITCH` 传 srcMac、dstMac、ingress、outputs、learn、reason |
| ARP | 解析直连目标或网关，合并待发请求，超时或应答时恢复归属 | `ARP` 传 op、targetIp、portId、outcome |
| PPP | 收帧还原转义并验 FCS，发送前完成编码，向 `send` 交整帧 | 坏帧用 `DROP` 传 reason，线上长度与收发事件由 A 记录 |
| IPv4 与转发 | 核对头部、子网、路由、TTL、MTU，处理分片与重组 | `SUBNET` 传 ip、mask、localNet、targetNet、nextHop。 `FORWARD`、`SPLIT` 传 ingress、egress、mtu、route、headerIn、headersOut。 `REASSEMBLED` 传 ident、ranges、payloadBytes |
| ICMP | 构造或接收差错，标明回送结果 | `ICMP` 传 type、code、phase、mtu。phase 取 generated、received 或 undeliverable |
| UDP | 按原报号生成载荷，接收端校验并去重 | `DELIVER` 传 dst、ipBytes。局部丢弃用 `DROP` 传 reason |
| 简化 RIPv2 | 只在 PPP 邻居间交换通告，逐条调 rip，按动作改表及安排定时器 | `RIP_TX`、`RIP_RX` 传 neighborIp、payloadHex、entries。TX 条目为 prefix、metric，RX 条目为 prefix、advertised、candidate、action、reason。 `ROUTE` 传 prefix、before、after、reason |

协议改表时可附 `patch` 列表，每项用 `{"path": "/nodes/S1/fdb", "value": []}` 的形式整表替换，仅限本机 fdb、arp、routes、reassembly。程序入参的路由字段为 `port`，事件中路由行用 `portId` 并含 `updatedMs`。

A 的 runner 负责补齐 seq、tMs、nodeId、portId、traceId、parentSeq 与事件因果字段（如 ROUTE.causeSeq）。按本轮工程中该节点的原始绑定，将 bridge 的版本 ID 写入 SWITCH.data.programId，将 rip 的版本 ID 写入 RIP_RX.data.entries 每一项的 programId。C 无需传版本号或读取内部记录器。LINK、SEND、TX、RX、WIRE_DROP、LOST 均由 A 产生。D1 替身检查本机边界并记录请求，完整事件及回放一致性由 A 的 wire 校验器负责。
