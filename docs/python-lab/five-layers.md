# 五层独立实验与整网观察

2026-12-29 · [设备角色](device-roles.md)的增量约定 · 适用于 408 五层教学。每层都能直接给本层输入、在对端看到输出。隐藏某层只改观察范围，关闭某个角色才会中断服务。独立实验用 `protocol.chain` 在同一层交接真实输出，无设备、业务流、计时网络或外部网络依赖。整网仍用同一批 Python 接口和同一条虚拟时间轴。

| 所选层 | 组合模板 ID | 本层输入、交接和可独立检查的结果 | 整网观察 |
| --- | --- | --- | --- |
| 物理层 | `line-peer` | 输入一串按字节表示的比特，编码为高低电平样值，经理想信道原样交给解码端。查看码型、比特序列、收发一致性 | 物理口码型、速率、排队、传输与传播时延、断线和在途帧 |
| 数据链路层 | `ethernet-peer`、`ppp-peer` | 输入任意载荷，查看编码帧和对端还原的字节。另可独立给交换机帧头和 MAC 表 | MAC 表、出口、封装与校验 |
| 网络层 | `ipv4-peer`、`ipv4-pieces` | 不透明载荷 → 源端 IP 封装 → 给定路由的中间 IP 转发 → 目的端接收。另测乱序重组。TTL 改为 1 观察后继阻塞 | IPv4、ARP、ICMP、选路、TTL 和分片。RIP 作为路由控制辅助观察，也标明其使用 UDP |
| 传输层 | `udp-peer` | 直接给地址、端口和载荷，编码结果原样传给接收端，查看端口与校验。无需调用 IP | UDP 端口、报文、载荷 |
| 应用层 | `dns-peer` | 输入域名和应答记录。客户端查询 → 服务端响应 → 客户端核对名称与事务 ID，直接交接 DNS 消息，不调用 UDP | 单次 DNS A 查询、回答或名称不存在、查询去程与返回。只在本机仿真，不访问外部解析器 |

独立实验中的路由、地址、收帧或前置状态是学生可改的输入。传递使用 `$from` 引用前一步实际输出，无输出时后继阻塞。不会把理想通道说成真实链路，也不从整体交付数推断某层一定正确。B 在零设备下提供按五层进入上述模板的明显入口。显示双方角色和每步输入输出。整网分层仪表支持聚焦一层并追踪同一业务在不同设备的事件；原有组合与多层联调保留。

## 新增的四个独立角色

扩展 v1 协议目录、独立单测与设备覆盖。所有回调最后一个参数为 `now_ms`。每个结果含 `action`、`reason` 和表中全部输出字段，非成功时字节或地址字段为 None。原 `standard.library.json` 保持 16 角色、17 回调不变，另外的 line、dns 模板由 A 在 `contracts/v1/experiments/{line-peer,dns-peer}.experiment.json` 自带程序。其余新增模板空库沿用标准库。B 允许从模板选择新角色并复制到本机或全局，保留其他选择。所有版本可替换。

| 协议和角色 | 签名 | 动作及附加字段 |
| --- | --- | --- |
| line.send | `on_encode(payload, now_ms)` | send / drop，raw |
| line.receive | `on_decode(raw, now_ms)` | accept / drop，payload |
| dns.initiator | `on_query(name, txid, now_ms)` | send / drop，raw |
| dns.responder | `on_request(raw, answer_ip, now_ms)` | send / ignore，raw |
| dns.initiator | `on_response(raw, name, txid, now_ms)` | accept / not_found / ignore，address |

- A 在内核接入 line，三类设备均可选，C 不注册 line。比特按字节从高位到低位排列。内置直通，模板包含曼彻斯特编码，0 对应 01，1 对应 10，两采样值表示一个信息位。输出电平样值按位打包，转为十六进制供前端绘图。传输速率仍指信息比特率。TX.frameHex 保留原链路帧，编码样值在 line 事件中，接收解码必须还原实际帧，否则丢弃。此处模拟数字编码与传播，不模拟模拟电路。
- DNS 仅 PC 可选。C 注册 `support_traffic("dns")` 及 `support("dns", "initiator")`、`support("dns", "responder")`，与旧 A 兼容。C 实现本机协议栈内置 DNS 和调用，上报真实输入输出。A 提供可编辑的等价 DNS 教学模板。name 是 1 到 63 字符的小写 ASCII 域名，含点分隔，标签非空，只用 a-z、数字和连字符，标签首尾不能为连字符。不带末尾点。txid 为 0 到 65535。answer_ip 为 IPv4 字符串或 null，null 表示名称不存在。address 仅 accept 时为 IPv4 字符串。
- 教学子集仅处理一问一答的 IN A。事务 ID 取原报 packetId。查询 flags 0x0100，响应成功 0x8180，名称不存在 0x8183。问题区按标签长度编码。成功响应一条 A 记录，名称压缩指针 c00c，TTL 60 秒，4 字节 IPv4。不存在时保留问题、无答案。不做递归、缓存和外部查询。
- 业务 `flow.traffic` 支持 `{"kind":"dns","name":"lab.test","answerIp":"192.0.2.7"}`，answerIp 必填可为 null。查询 IP 总长由名称确定为 `46 + len(name)` B。UDP 源端口 49152 + packetId，目的端口 53；应答反向，TTL 64、DF false，响应成功增加 16 B。两向沿同一 traceId，不新建业务原报。查询到达服务端后记一次 DELIVER，应答不重复计数。C 检查 wire 消息与调用一致并限制回复到匹配的请求。接收关闭不交付，服务程序主动忽略已收到的请求允许记交付并记录 ignored。
- C 用 `ctx.emit("DNS", dict(phase=..., name=..., txid=..., address=..., raw=...))`。raw 为十六进制 DNS 消息（不含 UDP 头），address 为解析出的地址或 null。去程 query → received → DELIVER，随后 reply → returned 或 ignored。ignored 时 raw 为原请求。响应失败可止于 reply。A 识别 reply 为返回控制流，校验阶段、请求和响应与真实网络记录；B 分别呈现查询、交付、响应及往返结果。名称不存在也可成功收到应答。关闭角色、语法和异常保护沿用设备约定。

## 验收

每层至少一组同层传递，改变一个条件再复跑，确认没有无关协议回调。DNS 查询须覆盖正常、名称不存在、关闭接收及返回失败。line 须覆盖编码、解码、两端不匹配及单端关闭。另跑零业务流的 RIP 和链路状态变化。使用旧工程与上轮 25 组结果逐项核对。
