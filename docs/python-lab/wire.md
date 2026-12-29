# 工程、消息与回放接口 v1

[方案入口](README.md) · [Python 接口](runtime.md) · [工作台交互](studio.md)

A 维护本契约和后续 `contracts/v1/` 样例，开发组共同验证。首期采用 UTF-8 JSON，字段名为小驼峰，毫秒和字节为整数，布尔值不用字符串。缺失、空列表、空值和数值零要分开处理。对输入拒绝未知执行字段和重复键，旧版工程导入提示版本不兼容。不得隐式加载校园网顶替用户输入。

## 1. 工程文件 project

工程是可保存的实验输入。**首次打开是零设备、零连线、零流量的空白画布**。最小文件如下，仅示出数据格式。

```json
{
  "format": "python-lab",
  "version": 1,
  "nodes": [],
  "links": [],
  "programs": [],
  "flows": [],
  "actions": [],
  "settings": {"periodMs": 2000, "coldArp": true, "warmupMs": 0}
}
```

| 字段 | v1 结构与语义 |
| --- | --- |
| protocols | 可选，保存完整的[独立协议库](protocols.md)，与单独导出的库结构一致。优先按协议和角色选择版本 |
| nodes[] | `id, type, x, y, ports, bindings`。type 为 host、switch 或 router。x、y 为有限画布坐标。bindings 是旧版可选适配字段，新实验可由协议库提供相应版本 |
| ports[] | `id, medium, mtu, mac, ip, bits, gateway`。medium 为 ethernet 或 ppp，mtu 是这个出口的 IPv4 上限 68–1500 B。MAC 用六组冒号分隔的十六进制，IP 为点分十进制，bits 为前缀长度。无关字段填 null。仅主机有默认网关 |
| links[] | `id, a, b, rateKbps, delayMs, up`。两端均为 `{nodeId, portId}`，方向取发送端。速率 1–100000 kbit/s，传播时延 0–1000 ms。up 为初始通断。设备数量、连接和端口配置完全由使用者选择 |
| programs[]（兼容旧工程，可省略） | `id, slot, name, revision, source`。每个 id 标识一个不可变版本，revision 从 1 递增。source 是保存的 Python 文本，统一 LF。slot 为 bridge 或 rip。复制或修改时分配新 id，旧版仍可引用。不能用本地文件路径替代源码 |
| flows[] | `id, source, target, startMs, intervalMs, count, ipBytes, ttl, df` 和可选 `traffic`。两端是不同主机 ID。起点非负，间隔至少 1 ms，count 至少 1，IP 总长 32–1500 B，TTL 1–255。可定义多条流 |
| actions[] | `tMs, linkId, up`。同一毫秒按数组顺序生效。非负为正式实验，负时间只用于预热窗内接通链路。重复相同通断状态不刷新链路代际 |
| settings | `periodMs` 为 1000–4000，`coldArp` 为布尔值，`warmupMs` 为 0–10000。需要预热 ARP 时预热窗至少 1650 ms。无预热时采用冷 ARP |
| settings.dropOnce | 可选，缺省不丢片。指定 `{flowId, ordinal, nodeId, portId, fragmentIndex}`，流内原报序号和出口片序均从 1 开始。只影响指定出口的一次真实分片，例见 P0-02 |
| settings.captureInputs | 可选布尔值，缺省关闭。仅在本轮真实调用时保留独立测试的输入，详见[从回放复测](protocols.md#从回放复测)。完整回放仍限 16 MiB，过大时减少流量或关闭采集 |

**每条流独立选择业务。** 旧工程省略 `traffic`，沿用原 UDP。新版 [混合业务工程](../../contracts/v1/experiments/services.project.json) 在同一条链路上交替运行下列业务。显式选择要求协议栈用 `registry.support_traffic(kind)` 声明支持，否则返回 `/flows/i/traffic` 错误。设备继续使用原有 `on_send`，在当前报文的回调中用只读 `ctx.traffic` 取参数，控制任务或缺省业务得到 `None`。计划 `packets[]` 和回放 `SEND.data` 在指定业务时带相同的 `traffic`。

| traffic 对象 | 含义 |
| --- | --- |
| `{"kind":"udp","srcPort":12001,"dstPort":5300,"payload":"4c616221"}` | 两个端口均为 1–65535 的整数。可省去 payload 使用原数据生成器。显式载荷每字节两位十六进制，无分隔符，长度恰为 ipBytes − 28 字节 |
| `{"kind":"echo","reply":true}` | ICMPv4 Echo。reply 必填，false 时接收方记录收到请求并保持静默。请求和应答的 IP 总长相同 |

标识符以英文字母开头，其余限字母、数字、下划线和连字符，总长 1–32。设备、链路、程序和流分别唯一，端口在其设备内唯一。不使用对象原型保留名。源码每版本上限 64 KiB，工程提交消息上限 1 MiB。

**保存与运行分两步。** 可保存孤立设备、未绑定的程序槽和未配置的端口。运行时 A 校验全部引用、兼容性与地址，服务返回首个错误的路径，不修改用户草稿。空画布可保存，运行提示先添加设备。允许只看控制面且无业务流的实验。上限 32 台设备、48 条线、全流合计 60 个业务原报，属于首周单机预算，三类设备均无固定配比。

- 每个端口最多一条线，禁止自环和同一对设备的并行线。PPP 只接路由器，其他连接为 Ethernet。不接收二层环路，允许路由环形拓扑。每个广播域最多一个网关。无网关的同网段实验有效。
- A 按稳定 ID 分配缺省地址，LAN 以 /24 为默认，PPP 以 /30 顺序分配。自动地址避开显式地址、网络号和广播地址。以太网单播 MAC 唯一。错误掩码、离网网关等可解释的实验输入仅警告，重复地址和缺失引用阻止运行。恢复工程时使用已保存的 ID 和显式地址，不按画布位置重新编号。
- 最后业务或正式链路动作不晚于 90000 ms。工作进程最多调度 100000 个任务、记录 50000 条事件，返回至多 16 MiB。整轮计算墙钟限 15 s。超出任何上限均失败并定位，禁止截掉事件后声称成功。额度作为 D1 基准，D5 前可按真实测量统一调整。

### 三个可编辑预设

| 名称 | 场景定义 |
| --- | --- |
| lan3 | A、B、C 分别以 192.168.1.10、.20、.30 加 /24 接 S1 的 p1、p2、p3，无网关。链路 1000 kbit/s、传播 10 ms。冷 ARP，B 在 250 ms 向 A 发一个 128 B 原报，A 在 1250 ms 向 B 发一个。比较第二份业务帧 |
| direct | PC-A、PC-B 分属 192.168.10.0/24 和 192.168.20.0/24，主机尾号 10，网关尾号 1。各经一台交换机连到同一路由器的两个口。冷 ARP，250 ms 发送一个 1500 B 原报，TTL 64，另测 TTL 1 |
| campus | 两侧 LAN 沿用 direct 的主机地址，左接 R1，右接 R4。PPP 的 R1–R2、R2–R3、R3–R4、R1–R4 依次位于 10.0.12.0、10.0.23.0、10.0.34.0、10.0.14.0 的 /30，前者地址尾号 1、后者 2。仅 R2 向 R3 的出口 MTU 为 620，其余为 1500。R1–R4 初始关闭，−2700 ms 接通，5000 ms 断开，11000 ms 恢复。预热 5200 ms，开启 ARP 预热，流量及速率见[标准输入](acceptance.md) |

## 2. 本机服务与消息

D1 的[联调服务](../../contracts/v1/README.md)使用相同的报文结构，默认只回放合成样例。`GET /api/v1/catalog` 返回三种设备及独立链路的描述。`GET /api/v1/protocols` 返回独立协议目录。runId 长度为 1–128 个字符。错误及取消消息的使用方式见联调入口。受信任的本机模式在每轮新建的子进程中运行设备程序。

单台电脑默认打开 `http://127.0.0.1:8792/`。`serve --port N` 可指定 1024 至 65535 之间的端口。监听地址始终是 `127.0.0.1`，每个进程独立校验启动时指定的 Host 和网页来源，跨端口请求不能复用会话。页面的 HTTP 和 WebSocket 均使用当前服务的端口。`GET /api/v1/health` 返回 `v, status, build`，status 为 ready 或 busy。`GET /api/v1/session` 只向本机同源页面发放一次性会话标识，有效 60 秒，响应禁止缓存。预设与程序模板只供同源读取。服务不提供远程文件执行地址。

**标准库**通过 `GET /api/v1/protocols/standard` 返回已校验的 `scenarios/standard.library.json`，缺失或无效返回 404。只读操作不执行程序。无拓扑的 `protocol.test` 和 `protocol.completed` 见[独立试运行](protocols.md)。

**C 的可选场景**由 `GET /api/v1/scenarios` 列出。例如，安装了 `scenarios/direct.project.json` 时会返回以下内容。

```json
{"v":1,"scenarios":[{"file":"direct.project.json","url":"/api/v1/scenarios/direct.project.json"}]}
```

B 用纯文本显示 file。用户选择后直接 GET 返回的 url，得到完整的 v1 工程。url 已编码，允许中文和子目录。只列出能通过装配预检的 JSON 输入，忽略点号开头的文件及目录、链接、草稿和回放。文件移走或不再有效时返回 404，保留原草稿。未安装场景时列表为空，仍可明确选择 `/contracts/v1/examples/` 下的联调样例。列表和读取均不执行源码。用户仍须审阅并确认信任后主动运行。

**D3 可选预检**。B 可在用户点击检查时向同源 `POST /api/v1/plan` 提交完整的 v1 工程本身，使用 `application/json` 和 UTF-8。上限 1 MiB。无需信任标记，不执行代码，不占用计算名额。命令行 `python -m netsim check PROJECT` 返回相同的成功对象。旧版客户端继续直接使用 WebSocket 即可。

- 成功 HTTP 200。返回 `nodes`、`links`、`networks`、`packets`、`startMs`、`minEndMs`、`changes` 和 `warnings`。不返回源码、协议表、预测路由或交付结果。语法和运行错误仍在受信任运行时定位。
- `nodes[id]` 含 type、bindings 和按端口 ID 索引的 ports，记录解析后的地址、MTU、介质、linkId 与零点前的 up。未接线时 linkId 为空。`links[id]` 含 a、b、rateKbps、delayMs、configuredUp 和零点前的 initial（up、epoch）。`networks[]` 只列三层端口所属的地址域及前缀，接口用 nodeId、portId 定位。链路当前断开时仍参与地址规划。
- `packets[]` 按预定注入顺序给出 packetId、tMs、flowId、ordinal、source、target、ipBytes、ttl、df。`changes[]` 按生效次序给出 tMs、linkId、up、epoch，含负时间，跳过重复状态。minEndMs 是最短观察截止时刻。更长的排队会延长运行。
- 不支持的媒体类型为 HTTP 415。工程错误为 422，超限为 413，后两者的 `detail` 含 code、message、nodeId、path。草稿尚未连好或绑好程序时可保存，预检仍按运行要求检查。

`/api/v1/ws` 使用文本 WebSocket。消息统一为 `{v, type, runId, payload}`，v 固定 1；会话消息的 runId 为空，运行消息使用前端为每轮生成的唯一字符串。握手检查 Host、Origin 和路径，连接后 5 秒内校验首条消息。首周服务同时只接收一轮计算。

| 方向与类型 | payload 与处理 |
| --- | --- |
| B → A · session.open | `token`。仅首条消息可用，会话标识不进入工程与日志。失败关闭连接 |
| A → B · session.ready | `build, limits`。limits 包含上述输入、运行及结果上限。浏览器据此显示预算 |
| B → A · run.start | `project, trusted`。用户审核后主动运行，trusted 必须为 true，页面每次更改源码撤销旧确认。该字段只表达操作意图，不能隔离恶意代码 |
| A → B · run.accepted | `warnings` 为字符串列表。工程已校验、名额已占用。校验失败直接 run.error，不占用名额 |
| B → A · run.cancel | 空对象。仅当前连接可以取消自己的活跃轮次 |
| A → B · run.completed | `initial, events, metrics, endMs, build, warnings`，一次性返回本轮完整结果，消息不再重复源码。warnings 包含未命中的故障条件 |
| A → B · run.cancelled | `reason`，完成子进程回收。终态后迟到的取消请求忽略 |
| A → B · run.error | `code, message, path, nodeId, programId, line, column`。无法定位的字段填 null。path 指向工程字段，行列从 1 开始。不得返回本机完整路径或堆栈 |

同一 runId 最多一个终态。服务端按处理顺序裁决取消与完成，已接受取消则丢弃随后结果。等待时禁止复用同一编号。断开即停止本连接的计算并清理资源；前端保留上次成功轮次，重新连接需重新获取标识，用户主动重跑。错误帧、超限帧和认证失败关闭连接，未完成轮次按断线处理。

| 错误码 | 触发情形与恢复建议 |
| --- | --- |
| VERSION / INVALID_PROJECT / UNTRUSTED | 版本、拓扑、绑定、参数或信任确认错误。定位字段并改正 |
| BUSY / RUN_ID_REUSED | 已有活跃轮次或重复标识。等待原轮终态或使用新编号 |
| PROGRAM_SYNTAX / PROGRAM_RUNTIME / BAD_DECISION | 编译失败、回调异常、返回值非法。提示设备、版本、行号与入参摘要 |
| LIMIT / TIMEOUT / INTERNAL | 资源超限、墙钟超时或未分类故障。回收工作进程后允许重跑。异常轮不出成功指标 |

## 3. 事件流和状态表

新增 `PROTOCOL`，用 `protocol, role, callback, programId, action, reason, outputs` 记录决策，字段和仪表映射见[协议接口](protocols.md)。该事件不改表、不等于实际传输。旧版 SWITCH 和 RIP_RX 的版本字段不变。

`initial` 是零时刻前、装配及预热后的展示快照。`nodes` 按设备 ID 索引，每台包含 `ports, fdb, arp, routes, reassembly`。ports 按端口 ID 索引，包含已解析的地址、MTU、介质和 up。其余四项均为有序行数组。`links` 按链路 ID 索引，含 up 和 epoch。无条目的表保留空数组。

| 表名 | 每行字段 |
| --- | --- |
| fdb | mac、portId、learnedMs |
| arp | ip、mac、portId、expiresMs |
| routes | prefix、metric、via、portId、direct、updatedMs，直连 via 为空 |
| reassembly | src、dst、protocol、ident、ranges、expiresMs。ranges 为去掉 IP 头的字节半开区间 |

每条事件都包含 `seq, tMs, kind, nodeId, portId, traceId, parentSeq, data`。seq 从 1 连续递增，tMs 非递减。非设备或端口事件对应 ID 为空。traceId 为一个原报及其所有分片、泛洪副本和差错的关联标识，无关业务的控制事件用独立标识。parentSeq 指向本轮更早的直接原因，根事件为空。调用者不得依据追踪信息改变协议决策。

状态改变时 data.patch 附加按序替换列表，每项为 `{path,value}`。遵守 [JSON Pointer](https://www.rfc-editor.org/rfc/rfc6901.html) 定位，限现有白名单字段，如 `/nodes/R1/routes`。整表替换，不新增任意属性。每条事件及其补丁原子应用。显示补丁之外的计数和在途帧由已消费事件推算。

| kind | data 的最低字段与含义 |
| --- | --- |
| LINK | linkId、up、epoch。已有旧代帧立即从可视在途列表移除 |
| SEND / SUBNET | SEND 记录 flowId、ordinal、packetId、src、dst、ipBytes、ttl、df。SUBNET 记录 ip、mask、localNet、targetNet、nextHop |
| TX / RX / WIRE_DROP | frameId、linkId、epoch、from、to、medium、frameBytes。from、to 是端点对象。TX 另带 queuedMs、txMs、delayMs、arrivalMs 和 frameHex，RX 引用同一 frameId，丢弃附 reason |
| ARP / SWITCH | ARP 记录 op、targetIp、portId、outcome。SWITCH 记录 srcMac、dstMac、ingress、outputs、learn、programId、reason |
| RIP_TX / RIP_RX | neighborIp、payloadHex、entries。RX 每项另含 prefix、advertised、candidate、action、reason、programId。报文和决策可互查 |
| ROUTE | prefix、before、after、reason、causeSeq。失效、刷新和回收都能还原，空路由用 null。按设备和前缀核对 before 与上一步的表项。一条变更只更新这个前缀，附一次本机 routes 整表替换，其他表项必须保留。允许行次序变化，禁止重复前缀 |
| FORWARD / SPLIT | ingress、egress、mtu、route、headerIn、headersOut。每个首部给出 hex、src、dst、ttl、protocol、ident、len、df、mf、offset、checksum。offset 单位 8 B |
| REASSEMBLED / ICMP | 重组给出 ident、ranges、payloadBytes。差错给出 type、code、phase、mtu，phase 区分生成、接收、无法回送 |
| DROP / DELIVER / LOST | DROP 说明局部丢弃 reason。DELIVER 记录目标与已验证长度。LOST 记录整份原报的最终 reason。局部丢弃不直接增加原报丢失数 |
| ECHO | `phase, identifier, sequence, payloadBytes`。identifier 和 sequence 均为 SEND.packetId，payloadBytes 为 ipBytes − 28。保留原 traceId。按顺序记录源端 request、目标 received、去程 DELIVER、目标 reply 或 ignored。有效回复到达源端时记录 returned |

**往返统计独立于去程。** 回应沿同一 traceId 返回，不增加 SEND 或 DELIVER。去程丢包以 LOST 结束，回程失败仍可有一次 DELIVER。`report --seq` 从已出现的 SEND 生成可选 `echoes[]`，包含 traceId、flowId、ordinal、sentMs、phase、events（可见 ECHO 的 seq 列表）和 rttMs。首次状态为 pending，去程失败为 lost，否则取当前可见阶段。只有 returned 后才有 `rttMs = returned.tMs − SEND.tMs`。只见 reply 意味着尚无回执，不能计作 0 ms，也不能在时间轴中途判失。

时间轴示例为一份报文从 SEND、SUBNET 到多对 TX/RX，再到 SPLIT、REASSEMBLED、DELIVER。同一 traceId 可以分叉。重组时 parentSeq 指向最后补齐的分片，data 可附 `relatedSeq` 列出其他输入。每条线上副本单独分配 frameId，不能把整份数据报误画成多个原报。

## 4. 结果、复测与版本演进

- metrics 含 `sent, delivered, lost, pending, fragments, packets`。packets 按发包顺序列出 `traceId, flowId, ordinal, sentMs, doneMs, status, reason, fragments, path`。status 为 pending、delivered 或 lost。path 表示首片实际经过的设备序列，其他分支查事件，不用拓扑猜测。
- 逐包路径的每一跳都要有同一 `traceId` 下按序出现的定向 TX、RX。发送须晚于上一跳接收的事件序号，接收须在本报终态之前。排除可识别的 ARP、ICMP 和 RIP 控制分支。不要把泛洪副本、其他片的重复到达或未接收的丢帧依次拼成路径。缺少证据时拒绝导入或导出为有效结果，定位到 `/payload/metrics/packets/{i}/path/{j}`。此检查验证可观察到的收发顺序，不能证明导入的源码确实生成了回放。
- 未分片报文若在同一台设备上从数据 RX 经本机处理到 DROP，再由该 DROP 引出同一原因的 LOST，逐包路径应以该设备结束。沿相同 `traceId`、`nodeId` 的 `parentSeq` 回查，允许中间的协议决策。截短时定位到 `/payload/metrics/packets/{i}/path`。缺少因果记录时不猜测终点。此规则不用于 WIRE_DROP、控制帧、`mac_filter`、`duplicate` 或已分片的原报。
- 一个 SEND 只有一个最终交付或判失事件。全部合法副本均无后续任务、无待决 ARP 和重组项且未交付，才发 LOST。缺片必须等重组超时。每次 SPLIT 计入全部新片。完整轮次满足 `sent = delivered + lost`，任意游标再加 pending。
- 工程保存输入。复测另存输入、build、runId、完整结果、逐包 CSV；CSV 使用 UTF-8，时间为 ms，未观察到的值留空。跨轮按 flowId、ordinal 匹配。确定性检查排除会话标识、墙钟时间和画布位置，优先报告首个不一致的 seq。
- D1 交付 lan3 输入、成功回放、非法端口、脚本报错四份标注为示例的契约数据。A 验证序列化与上限，B 还原界面，C 验证两类回调。新可选结果字段允许旧客户端忽略。重命名、改单位、改语义必须升级版本并给出迁移方式。
