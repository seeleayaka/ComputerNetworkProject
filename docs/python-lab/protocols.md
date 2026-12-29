# 协议编程接口 v1

[第三轮设备覆盖与内置采集](device-roles.md)扩展了工程选择、事件和提取规则。[五层约定](five-layers.md)增加 line 和 dns 的五个方法。原有程序的方法签名不变。旧工程无覆盖时继续按本页原有优先级运行。

[设计入口](README.md) · [联调步骤](module-tests.md) · [机器可读目录](../../contracts/v1/protocol-catalog.json) · [协议库 Schema](../../contracts/v1/protocols.schema.json) · [示例](../../contracts/v1/protocols/)

**协议可以在零设备时编辑和测试。** `protocol` 标明协议，`role` 标明一次交互里承担的职责，`callback` 标明当前要执行的步骤。每个程序只接收本次协议输入。不要向程序传递设备对象、全网拓扑、未来故障或动画对象。

## 从回放复测

提取后可将多个回调组合成一份独立文件，或用 `--part experiment` 带走原结果作为对照，详见[组合实验规范与四种样例](../../contracts/v1/experiments/README.md)。

在 [双主机工程](../../contracts/v1/experiments/capture.project.json) 中启用 `settings.captureInputs: true`。添加独立 ARP 库后，下面的命令能将整网的一次真实调用变成无设备、可编辑的测试。先审阅可信本地源码。所有输出写入新文件。

```powershell
$p = "contracts/v1/experiments/capture.project.json"
$lib = "contracts/v1/protocols/arp.library.json"
python -m netsim run $p --library $lib --trusted-local --output captured.json
python -m netsim extract captured.json --project $p --library $lib
python -m netsim extract captured.json --project $p --library $lib --seq 3 --output resolve.json
python -m netsim protocol --library $lib --test resolve.json --trusted-local
```

先从列表找 `on_resolve`。该示例用 A 的同网段栈，首次调用为第 3 个事件。把导出 case 中的 `inputs.target_ip` 改为 `inputs.local_ip` 的值，再执行最后一行，动作从 request 变为 skip。原回放保持不变。复测使用全新的程序实例，未保存实例内部的历史状态，带状态的自编程序可能产生不同结果。

工作台导出的 `python-lab-replay` 包已有 project 和 message，使用 `python -m netsim extract replay.json`。指定 `--seq` 取出调用，RIP_RX 还需 `--entry 0` 等从零开始的条目索引。`--part result` 给出原返回值，`--part library` 给出所需程序和角色，包括旧交换和路由程序转换后的独立版本。提取、查看、导入均不执行项目源码，旧回放没有真实输入时需重新采集。

| 事件中的取值 | 对应测试 |
| --- | --- |
| PROTOCOL.data | 直接复制 protocol、role、callback、inputs。原返回为 action、reason 和展开的 outputs。内置处理可看输入输出。仅有可追溯 Python 版本的调用能提取复测。PROTOCOL_OFF 不调用程序 |
| SWITCH.data | `bridge.forward.on_frame`，取 inputs 中学习前的 fdb 和有序 ports，原返回为 learn、outputs、reason |
| RIP_RX.data.entries[i] | `rip.receive.on_entry`，取该项 inputs 中应用前的 current。原返回为 action、metric 取 decisionMetric、reason。ignore 和 refresh 允许 metric 为空，candidate 是另一项数值 |

输入采用 `protocol.test` 的 JSON 表达，字节串为无空格十六进制，时间为该事件的 now_ms。开启时 `run.completed.payload.sourceDigests` 将程序 ID 映射到该次工程每份 source 原字符串按 UTF-8 编码的 SHA-256 小写十六进制。核对它能发现同一 ID 下源码被改动，不能证明文件可信。未开启时省略所有新增字段。

## B、C 同步所需的最小输入

- B 先读 `protocol-catalog.json`，遍历 `protocols[协议][角色][]`，按 `inputs` 顺序生成方法签名，显示 `outputs`、`actions` 和可选方法标记 `optional`。同样的数据由本机 `GET /api/v1/protocols` 提供。离线样例不依赖服务器。
- C 在 Python 中用 `netsim.api.check_protocol(实例, 协议, 角色, 回调名, **输入快照)` 做单测。参数名和返回字段与目录完全一致。内置实现与改写程序应使用同一组测试输入。
- `coreRoles` 列出内核适配的 ARP 两端、交换转发、RIP 接收和 line 两端。完整的 `protocols-v1` 栈接入 20 个角色和 22 个回调。DNS 由 C 的注册函数调用 `Registry.support_dns()` 声明。标准库保留原有 16 个角色。`line-peer` 和 `dns-peer` 自带其余 4 个角色所用的源码。
- 空画布通过 `GET /api/v1/protocols/standard` 读取[标准库](https://github.com/seeleayaka/ComputerNetworkProject/blob/b9ca8812ddbb0150c1f141d10cb2f14d2bdf26cc/scenarios/standard.library.json)，本地也可直接打开 `scenarios/standard.library.json`。缺少有效库时接口返回 404。完整示例在 `scenarios/programmable.project.json`。两份文件由 C 的 `scenarios/build.py` 从相同模板生成。

### 可以直接拿来联调的数据

- [22 个回调的输入与返回](../../contracts/v1/protocols/callback-cases.json)中，每项 `case` 可放入 `protocol.test` 的同名字段，同时提供选中相应角色的协议库。配对的 `result` 是这个算例的一种合法输出。自编程序可有不同决策，接入整网仍需验证协议之间的实际调用。
- [仪表字段表](../../contracts/v1/protocols/instruments.json)用 `callbackFields` 描述程序返回字段，用 `events` 描述每类事件的 data 字段和建议视图。状态补丁 patch 单独回放。按 `units` 标注单位，十六进制串每两个字符为 1 B，片偏移乘 8 得到字节位置。保留 0，缺值显示为未提供。
- [正常应答](../../contracts/v1/protocols/arp.replay.json)和[静默应答](../../contracts/v1/protocols/quiet.replay.json)来自 A `cfec282` 与 C `549d12b` 的两主机实跑，只替换了外层 runId。回到 seq 6，原报仍在等待。前进到 seq 7，分别显示 reply 和 ignore。继续播放才会看到交付或超时。

## 保存和选择

独立文件 `*.library.json` 与工程中的 `project.protocols` 是同一对象。参考[完整样例](../../contracts/v1/protocols/arp.library.json)。下面是一份可直接保存的最小库。

```json
{
  "format": "python-lab-protocols",
  "version": 1,
  "programs": [{
    "id": "ask-v1", "protocol": "arp", "name": "查询", "revision": 1,
    "source": "class Program:\n    def on_resolve(self, local_ip, target_ip, now_ms):\n        return dict(action='request', reason='解析下一跳')\n"
  }],
  "roles": {"arp": {"initiator": "ask-v1"}}
}
```

每条源码记录是不可变版本，复制编辑分配新 ID 并递增 revision。同一版本可用于同一协议的多个角色。允许保存未启用的程序。只在明确启动可信实验时执行选中的代码。程序 ID 在新库和旧工程版本中不重复。源码采用 LF 和 UTF-8，单版本至多 64 KiB，整份运行请求至多 1 MiB。

- 选用自定义 ARP 时 `initiator` 为必填程序 ID。`responder` 省略时沿用标准实现，填版本 ID 时执行其 `on_request`，明确填 `null` 时关闭应答。不得把这三种状态合并。`on_reply` 省略时由标准发起方接收应答。
- 其他未选角色使用原实现。新 `bridge.forward` 和 `rip.receive` 的选择对本实验生效，优先于旧工程中的对应 `nodes[].bindings`。旧工程的独立版本保留，撤去全局选择后恢复。仅为旧协议栈适配时才需要内部映射。新库中没有实体引用。
- 一台设备先接收、再发起，按两次实际交互调用不同角色。同一源码分配独立的本地运行状态。重跑、切换实验和重新导入不得继承上轮缓存、类变量或计时器。

## 固定的 Python 接口

每份源码定义无参 `class Program`，同步回调按下表参数顺序接收位置参数。**表中每个入口最后都另有一个 `now_ms`**，单位为虚拟毫秒。输入字典和序列只读，字节串使用 `bytes`。内部函数名和数据结构自由。以下输出均为普通 `dict`，必须带非空 `reason`。除 bridge 外还须带表中的 `action`。完整字段以机器目录为准。

| 协议角色 | 回调及其余输入 | 动作和附加输出 |
| --- | --- | --- |
| arp.initiator | `on_resolve(local_ip, target_ip)` | request 或 skip |
| arp.initiator | `on_reply(local_ip, sender_ip, sender_mac)`，可选 | accept 或 ignore |
| arp.responder | `on_request(local_ip, sender_ip, sender_mac)` | reply 或 ignore |
| bridge.forward | `on_frame(ingress, frame, ports, fdb)` | `learn: bool`、`outputs: list[str]`，空列表为过滤 |
| rip.send | `on_advertise(egress, neighbor_ip, routes)` | advertise 或 skip，另给 `entries` |
| rip.receive | `on_entry(ingress, neighbor_ip, entry, current)` | install、refresh、invalidate 或 ignore，另给 `metric` |
| ethernet.send | `on_encode(src, dst, ether_type, payload)` | send 或 drop，另给 `raw` |
| ethernet.receive | `on_decode(raw)` | accept 或 drop，另给 `src, dst, ether_type, payload` |
| ppp.send | `on_encode(payload)` | send 或 drop，另给 `raw` |
| ppp.receive | `on_decode(raw)` | accept 或 drop，另给 `payload` |
| ipv4.send | `on_send(header, payload, mtu)` | send、need_fragment 或 drop，另给 `packets` |
| ipv4.forward | `on_forward(ingress, header, payload, route, mtu)` | send、ttl_exceeded、need_fragment 或 drop，另给 `packets` |
| ipv4.receive | `on_receive(header, payload, pieces)` | deliver、wait 或 drop，另给 `payload` |
| icmp.send | `on_error(type, code, mtu, original)` | send 或 drop，另给 `raw` |
| icmp.receive | `on_receive(type, code, mtu, original)` | accept 或 ignore |
| udp.send | `on_encode(src_ip, dst_ip, src_port, dst_port, payload)` | send 或 drop，另给 `raw` |
| udp.receive | `on_decode(src_ip, dst_ip, raw)` | accept 或 drop，另给 `src_port, dst_port, payload` |

**字段解释**

- `raw` 是当前协议完整的编码结果，`payload` 是该层载荷。二者均为 bytes。无有效输出的 drop、wait、ignore 等动作仍返回约定字段，标量或字节字段用 None，列表用空列表。禁止额外键。以太网地址用冒号分隔的六字节 MAC，IP 用点分十进制。端口号和以太类型用整数。MTU 单位 B，ICMP 未涉及 MTU 时填 None。`original` 是 ICMP 差错引用的原报字节。
- `frame` 含 src、dst、ether_type。ports 为在线端口序列，fdb 为 MAC 到端口的映射。出口在线、去重且不可回送入口。`entry` 和 `entries[]` 含 prefix、metric。route、routes 中的各项和 current 含 prefix、metric、via、port、direct。current 可以为 None。RIP 安装度量为 1–15，失效为 16，刷新和忽略用 None。见[原有严格校验](../../netsim/api/README.md)。
- IPv4 `header` 含 src、dst、ttl、protocol、ident、len、df、mf、offset、checksum，构造前 checksum 可为 0。offset 以 8 B 为单位，len 含首部。`packets` 是完整 IP 数据报或各片的 bytes 列表，send 时非空。`pieces` 为先前收到的同组分片序列，每项含 offset、mf、payload。C 在采取动作前检查头部、MTU、分片覆盖和交付条件。

## 零设备试运行

单独试运行检查回调签名、输入类型、动作和返回字段，便于直接观察程序生成的字节。线上帧能否被协议栈接受，还需跑整网。例如 PPP 的 `on_encode` 返回 `action="send"` 时，`raw=b""` 会在单测中报 `BAD_DECISION`。若返回 `raw=b"x"`，单测会显示十六进制 `78`，整网会在发送前拒绝该帧并定位到程序。工作台应区分“已得到回调输出”和“帧已发送”。

下面第一条命令只读取 Python 文本并创建独立协议库，不导入程序。第二条在独立工作进程里测试一次收包决策，第三条复用同一份库跑完整拓扑。请先审阅程序。文件已存在时换新路径。

```powershell
$py = ".\.venv\Scripts\python.exe"
$lab = "contracts/v1/protocols"
& $py -m netsim protocol --source arp.initiator my-v1 "$lab/arp.py" --source arp.responder my-v1 "$lab/arp.py" --output my.library.json
& $py -m netsim protocol --library my.library.json --test "$lab/request.case.json" --trusted-local
& $py -m netsim run "$lab/two-host.project.json" --library my.library.json --trusted-local --output my.run.json
```

使用 `--library` 临时选择一份外部库，优先于文件中的内嵌库，原文件不变。`check`、`inspect` 和 `report` 均可使用同一个选项。用 `protocol --library my.library.json --no-arp-reply --output off.library.json` 另存关闭应答的版本。

B 沿用已握手的同源 WebSocket。发送 `type=protocol.test`，payload 包含 `protocols`（完整独立库对象）、`case`（[请求用例](../../contracts/v1/protocols/request.case.json)）和 `trusted=true`。输入的 raw、payload、original 字节用不带空格的十六进制字符串。后端只在可信模式下执行。一次调用走 run.accepted → protocol.completed，复用 run.error、run.cancel、run.cancelled 和忙碌限制。返回的 payload 包含 protocol、role、callback、programId 和 result。result 是本次回调返回字典，未实现的可选回调为 null。此操作没有虚拟硬件、链路或整网交付统计，不要覆盖上次整网回放。

## 服务调用和仪表

所有服务都在同一虚拟时钟运行。C 负责调用下一层、封装与接收分派，A 负责定时、端口和观测。B 按实际事件及游标绘图，禁止用预设包序号推算成功或失败。

| 模块 | 消费什么，向谁提供什么 | 实际证据 → 工作台仪表 |
| --- | --- | --- |
| UDP | 应用数据或 RIP 通告交 IPv4，接收按端口交应用或 RIP | SEND 的流量和尺寸、DELIVER、LOST → 逐包交付与时延曲线。控制报文独立计数 |
| IPv4 | 查子网与路由表，按出口 MTU 转发或分片。LAN 请求 ARP，PPP 直接封装。目的端重组后交上层 | SUBNET、FORWARD、SPLIT、REASSEMBLED → 网络号、TTL、MTU 标尺、按字节着色的重组条 |
| ARP | 消费下一跳 IP，通过 Ethernet 广播并学习映射，唤醒待发队列 | ARP 的 targetIp、op、outcome 和 arp 补丁 → 请求与回复时间线、缓存表、等待时长 |
| Ethernet | 承载 ARP 或 IPv4，提交含 FCS 的帧，接收后按类型分派 | TX.frameHex 与对应 RX、DROP → 帧字段、长度、校验结果。无校验结论时显示未知 |
| 交换转发 | 消费帧头和本地 MAC 表，决定学习和复制到哪些出口 | SWITCH 的 ingress、outputs、learn 和 fdb 补丁 → 端口亮灯、MAC 表前后差异 |
| PPP | 承载 IP，转义与 FCS 后交链路，还原验帧后交 IP | TX 的 frameHex、frameBytes 和 medium → 线上字节、转义位置与开销 |
| RIP | 通过 UDP/IP 在 PPP 邻居间交换通告。更新路由表供后续 IP 转发使用 | RIP_TX、RIP_RX、ROUTE → 通告与候选度量、路由阶梯图、故障至恢复的耗时 |
| ICMP | 接收 IPv4 差错条件，生成的差错重新经 IP 路由返回 | ICMP 的 type、code、phase、mtu → 差错表和实际返回路径。生成不等于收到 |
| 链路 | 消费完整帧，按发送方向排队，传播后向对端提供字节或记录丢失 | LINK、TX、RX、WIRE_DROP → 端口状态灯、排队/发送/传播分段条。速率 kbit/s，时间 ms |

### C 接入与 B 回放

C 在 `register_devices(registry, settings)` 里用 `registry.support` 声明已接通的角色。程序入口通过 `ctx.decide` 调用。时间由上下文提供。返回 None 才走默认程序。程序主动返回 skip 或 drop 时执行对应动作。异常直接终止本轮。PC 和路由器用 `ctx.use_explicit_arp()` 接管 ARP 分派，先验以太网帧，再调用目标端 ARP，避免重复决策。

整网运行还检查以下约束。以太网解码的 payload 包含线上填充。PPP、以太网和 UDP 不得伪造上层提交的载荷或地址，UDP 同时承载业务与 RIP。RIP 发送侧取得本机可通告的网段，不能重复或虚构前缀。IPv4 可以改变合法的片长和发送顺序，转发 TTL 须减一，分片必须连续覆盖原输入，不能提前交付。ICMP 的 original 为触发差错的 IP 首部和开头至多 8 B 载荷。违反约束报告 `BAD_DECISION` 并定位程序版本。

新决策事件 `PROTOCOL.data` 含 protocol、role、callback、programId、action、reason、outputs。outputs 仅含附加输出，字节为小写十六进制字符串，packets 为字符串列表。关闭应答的 programId 为 null。原有 bridge.forward 与 rip.receive 从 SWITCH、RIP_RX.entries 读取版本和动作，不重复计数。决策说明“程序选择什么”，实际发送、到达和交付分别以 TX、RX、DELIVER 为准。用户文字按纯文本显示。记录用 runId 和 seq 定位，按 traceId 和 parentSeq 追溯。

选用了协议库角色的整网回放另有 `payload.protocolRoles`，与本次运行的 `project.protocols.roles` 相同，不含源码。预热阶段的动作可以只留下初始状态，没有可见的决策事件。用版本快照核对该轮选项，勿从事件缺席推断未启用协议。

示例中选择静默版本时，B 应看到 `protocol=arp, role=responder, callback=on_request, programId=quiet-v1, action=ignore`，随后没有应答帧，原发送方在等待超时后丢弃原报。点回决策之前，仪表不显示这项选择。

## 兼容和错误

不携带新库的 D1、D2 和 C 工程使用旧协议栈和事件。新文件需搭配本版 Schema 和后端。角色引用不兼容、程序版本重复、未声明支持的服务在运行前或装配时拒绝。程序源码错误定位 `/protocols/programs/i/source`，角色错误定位 `/protocols/roles/协议/角色`。用户代码在本机独立进程运行，拥有当前用户权限。导入、预览、重播均不得执行代码。
