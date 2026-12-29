# 第三轮 · 逐设备选协议与分层仪表

按用户追加的五层要求，本轮同时实现[五层独立实验与整网观察](five-layers.md)。下方角色矩阵增补三类设备的 line.send / receive、PC 的 dns.initiator / responder。先提供可独立运行的 DNS A 教学子集，通用注册机制仍为后续任务。

2026-12-29 · 开发依据 · A `0c8e7e0`、B `71481eb`、C `c379c3d` 起步 · [协议接口](protocols.md) · [多模块联调](module-tests.md)

本轮优先完成设备配置与分层观察。可注册应用层服务排在其后。学生在协议库写一次 Python，在每台设备选择该设备需要的角色和版本。用同一段程序分别做单测、组合、整网实验。测量依据是运行时实际输入、结果和链路事件。设备名、端口名和动画均不进入程序定义。

## 1. 工程与选择

v1 增加可选的 `nodes[i].protocolRoles`。结构为协议 → 角色 → 版本 ID 或 JSON null。可只给一个角色，协议整组开关等价于批量设置该设备支持的角色。版本指向同一工程 `protocols.programs`，不填源码、不引用旧槽 ID。选项写在工程里，独立导出的协议库不带设备。例子中的版本 ID 需在库内存在。

```json
{
  "id": "PC-B",
  "type": "host",
  "x": 400,
  "y": 120,
  "ports": [{"id":"eth0","medium":"ethernet","mtu":1500,"mac":null,"ip":null,"bits":null,"gateway":null}],
  "protocolRoles": {
    "arp": {"responder": "quiet-v1"},
    "udp": {"receive": null}
  }
}
```

| 本机选项 | 运行语义 |
| --- | --- |
| 继承 | 省略键。先查 `protocols.roles`，再沿用旧 `bindings` 的交换转发或 RIP 接收，其他走内置处理。原来的全局 ARP 应答 null 继续按旧版静默 |
| 指定版本 | 只覆盖本设备的这个角色。允许不同设备用同一程序或不同版本。相同源码在不同设备、角色和不同轮的状态互不共享 |
| 关闭 | 将该角色明确设为 null。阻止该步服务，禁止执行对应源码或自动回退。不影响别处的角色。恢复继承时删除该键，不改实验默认或其他设备 |

空映射没有选择，保存时建议去掉空组。字段本身和分组不能为 null。引用必须存在且协议一致，未知角色、设备不支持的协议和跨协议版本在导入、预检及运行前均拒绝。错误指向 `/nodes/i/protocolRoles/协议/角色`。旧槽和库的版本 ID 仍不能冲突。没有选择转发或接收程序的交换机和路由器沿用原有预检，明确关闭该角色可无槽启动。配置界面须保留继承的版本信息和覆盖来源。切换或删除库时不得把已有本机选择静默改为继承。允许 ARP 单独选择应答程序，独立提取时只需要实际版本，原先全局同时选双角色的工程仍可读取。全局 ARP 单独 null 不构成可执行程序。

| 设备 | 可选角色，点号后为键 |
| --- | --- |
| PC `host` | ethernet.send / receive、arp.initiator / responder、ipv4.send / receive、udp.send / receive、icmp.receive |
| 交换机 `switch` | ethernet.send / receive、bridge.forward |
| 路由器 `router` | ethernet.send / receive、ppp.send / receive、arp.initiator / responder、ipv4.send / forward / receive、icmp.send / receive、udp.send / receive、rip.send / receive |

可先配路由器角色再接线，只有具备对应介质、报文与上下层条件才会实际触发。ICMP 可编程接口当前负责差错，Echo 是单独的内置请求/应答业务，界面须注明覆盖范围。物理层观察实际帧、排队与传播，本轮不引入电压波形或逐比特调制。

## 2. 运行时约定

- A 提供 `registry.support_device_roles()`。C 在 `register_devices` 中探测存在后调用。含设备覆盖或开启内置采集的工程要求支持此特性的完整协议栈，老栈应明确拒绝。A 解析实际版本、隔离实例。明确关闭时 `bindings` 不包含对应 bridge / rip 键，C 用 `.get()`，调用前检查。
- C 在每次实际协议服务入口调用 `ctx.allow_protocol(protocol, role, *, port_id=None) -> bool`。传真实本机端口，无显式端口时沿用入口。允许时无新事件。若本机明确关闭，A 记录一条 `PROTOCOL_OFF` 并返回 False，C 停止该步骤，不调用程序、学习或转发。此方法有记录作用，不用于页面查询。只对本机 null 生效，原全局 ARP null 仍使用旧 `PROTOCOL` 事件。旧 A 无该方法时 C 保留原行为。
- 数据通路因关闭而丢弃时 C 沿用 `DROP`，原因 `disabled_<protocol>_<role>`，例如 `disabled_udp_receive`。ARP 关闭应答时不回包，原请求按时超时。关闭 RIP 发送不发通告，关闭 RIP 接收不学习，仍保留直连路由。控制流、旁听帧、返回流与业务交付分别计数，禁止把旁路丢弃直接计作整报丢失。
- 新的可选 `settings.captureBuiltins: true` 要求 `settings.captureInputs: true`。B 提供一键完整记录，显式打开两项。未开启内置采集时保持旧事件数和格式。C 通过 `getattr(ctx, "capture_builtins", False)` 判断，在真实内置服务完成后调用 `ctx.observe_builtin(protocol, role, callback, *, inputs, result, port_id=None)`。输入用 `decide` 同款 Python 值，不含 now_ms，A 添加时间并编码 bytes。结果含完整动作、原因和回调约定的所有输出键。只记录执行过的内置处理，不为学生程序重复上报。可选 `arp.initiator.on_reply` 未实现时可记录内置处理。旧槽的实际调用仍走 SWITCH、RIP_RX。
- B 负责展示采集开关和未采集提示。未记录输入的旧回放可以看已有结果，提示重跑。开启采集不授权或替换任何程序。执行前审阅全部实际引用的版本，包括仅由本机选择的代码。不自动运行导入内容。

## 3. 事件、回放和仪表

保留全局 `payload.protocolRoles`。新增可选 `payload.deviceRoles`，仅存本轮非空的稀疏本机配置，形如 `{"PC-B":{"udp":{"receive":null}}}`。空组和空设备省略，完全没有覆盖时不发该字段。内置采集启用时另有 `payload.captureBuiltins: true`。其余设置、全局版本、旧槽、源码摘要及选择均与工程逐项校对。设备改名、复制、删除、重开及旧回放导入须保持一致。

| 数据来源 | 视图和约束 |
| --- | --- |
| `PROTOCOL`、`SWITCH`、`RIP_RX` | 使用实际版本和该次输入输出。先查本机覆盖。RIP 接收每个条目独立展示，区分候选度量与最终决定。保留带入独立测试、提取为组合实验和恢复游标 |
| 内置 `PROTOCOL` | 在原 data 上增加 `builtin:true`，`programId:null`，有完整 inputs、action、reason、outputs。须与启用的采集标记和实际角色相符，明确显示“内置”。无程序源码，不能冒充可提取回调。旧全局 ARP 静默没有 builtin 和 inputs |
| `PROTOCOL_OFF` | 使用普通事件外壳，data 仅 `{"protocol":"udp","role":"receive"}`。本机覆盖必须明确为 null。标明设备、端口、时刻、角色及“已关闭，未执行”，无假造输入输出和提取按钮 |
| 物理层 | TX / RX / WIRE_DROP / LINK。按真实帧号配对，发送与接收端、方向、原始字节、帧长、排队、发送占用、传播、通断或丢弃。未来的接收或掉线不能提前显示 |
| 链路层 | Ethernet / PPP 原始帧与载荷、MAC 地址及类型、转发表学习和选定出口。ARP 列出查询、应答、等待与缓存 |
| 网络层 | IPv4 头部和载荷、TTL、MTU、分片区间、重组缓冲、交付与差错。ICMP 差错与 Echo 业务清晰区分 |
| 传输层和上层业务 | UDP 端口、载荷及编码结果。RIP 通告与逐条路由选择、Echo 请求与应答、逐流发送与交付独立呈现 |

B 从设备详情或回放打开“分层仪表”，可独立选设备、层和具体调用，查看同一时点的输入与输出，按需回到对应事件。至少有面向各层的可读字段或图表以及可展开原始数据，不能只显示 JSON。与既有独立测试、组合步骤共用字段解释。0、空串、null、未采集、未触发及关闭含义不同。现有 1 MiB 输入、16 MiB 结果、15 秒墙钟上限不变。

## 4. 分工与合并条件

| 编号 | 负责人 | 落地与证据 |
| --- | --- | --- |
| D3-01 | A · lab/core | 项目与回放 Schema、能力表、选择优先级、API、程序载入、快照和提取、预检及损坏记录检查。交付可重建的工程、固定三方提交和解压版 |
| D3-02 | C · lab/protocols | 覆盖全部适用服务入口及原生输入输出，含交换、ARP 等待、路由更新和重组。提供小型对照、真实字节断言、无覆盖回归。只改 protocols、scenarios、tests/protocols |
| D3-03 | B · lab/studio | 设备角色配置、版本选择、审批、工程及回放检查、对比与独立分层仪表。只改 studio、tests/studio。给出真实浏览器操作和导出证据 |
| D3-04 | A 集成、X 独立复验 | 先用新旧工程和实际源码验收，再从 Windows 解压包复算。验证通过前保留正在使用的旧版。对外交付仍只有一个产品包 |

1. 三台 PC 同一交换机，两条目的不同的业务。只对其中一台接收方关 UDP 或选静默 ARP，另一台交付不变。撤销后恢复，发送角色也能独立切换。
2. 同类设备用两个版本，同时看到不同的程序 ID 和状态。仅本机引用的版本可以提取、重跑。关闭的错误源码不执行，不可跨设备泄漏状态。
3. 轮流关交换、RIP、IPv4 转发和 PPP 等角色，核对真实停止位置、故障后的直连和其他业务。额外验证物理层的排队或在途断线。
4. 使用空白建网、保存重开、单步回退和对照。在无自编协议的工程开启完整记录，逐层核对真实帧、IPv4、UDP 的输入输出。校验独立测试和组合实验仍可无设备运行。
5. 反例包含不存在的版本、错误协议、非法设备角色、本机选择与回放错配、伪造内置或停用事件及未来输出泄露。导入失败保留原草稿和回放。旧版 25 组完整结果继续核对。
