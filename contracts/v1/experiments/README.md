# 无设备组合实验与真实输入

[开发规划](../../../docs/python-lab/iteration-2.md) · [回调目录](../protocol-catalog.json) · [实验格式](../experiment.schema.json) · [引用格式](../reference.schema.json) · [消息格式](../message.schema.json)

文件名以 `.experiment.json` 结尾的样例可直接在“组合实验”中打开。`.project.json` 是整网工程，从“导入工程或回放”打开。两种文件都可以从同一个工作台导入。

**从三条路由回到一次调用。** [三前缀工程](three-prefix.project.json)带有一份可读的 RIP 接收程序。它按前缀选择度量，设备本身不绑定脚本。在集成版审阅并运行后，查看 West 从 East 收到的三条 `172.20.20.0/24`、`172.20.21.0/24`、`172.20.22.0/24`。度量应依次为 15、9、6。可任选一条带入独立测试，再提取为组合实验。只换回标准 RIP 接收程序时，三个度量都应是 2。选择事件时以实际前缀和端口定位，加载其他可编程角色后事件序号会变化。

## 按 408 五层做同层实验

在空画布上选择下列模板即可运行。每次只改一项，复跑时看后继输入与上一轮的差异。[五层说明](../../../docs/python-lab/five-layers.md)列出同层实验和整网仪表的边界。

| 层次 | 实验 | 可复查的变化 |
| --- | --- | --- |
| 物理层 | [曼彻斯特](line-peer.experiment.json) | 初值 a5 对应 9966。将接收端输入单独改为 0066，首位缺少跳变，解码失败 |
| 数据链路层 | [以太网](ethernet-peer.experiment.json)、[PPP](ppp-peer.experiment.json) | 以太网短载荷会补齐至 46 B。PPP 试 7e、7d 的转义和还原 |
| 网络层 | [转发](ipv4-peer.experiment.json)、[乱序分片](ipv4-pieces.experiment.json) | TTL 从 3 改到 1，中间节点停止转发。重组时移除一个已收分片，观察等待 |
| 传输层 | [UDP](udp-peer.experiment.json) | 只改接收端目的地址，伪首部校验失败 |
| 应用层 | [DNS](dns-peer.experiment.json) | 将应答地址设为 null，观察名称不存在。只改接收端事务号会忽略应答 |

物理层和应用层模板自带独立 Python 程序。在命令行运行这两个模板时不传 `--library`。其余五个新模板从集成版标准库取程序。引用 `$from` 会把实际输出传给下一步。若手工改为固定值，就可以单测损坏数据。

## 运行与保存

实验文件只含 `format: "python-lab-experiment"`、`version: 1`、独立协议库 `protocols` 和按执行顺序排列的 `steps`。协议库采用 [v1 的独立结构](../protocols.schema.json)。无需节点、端口接线和工程模板。文件不接受 trusted 字段。查看和检查都不执行 Python，只有明确审核过的库才适合用 `--trusted-local` 运行。

在集成副本根目录执行。第一个样例自带 ARP 源码，另三个模板的程序库为空，须选择当前协议库。命令中的 `--library` 仅覆盖本次运行。服务端的样例接口会在内存中注入已安装的标准库。这样改写同一库后可以在单测、分层组合和整网之间复用。

```powershell
$dir = "contracts/v1/experiments"
$lib = "scenarios/standard.library.json"
python -m netsim experiment "$dir/arp.experiment.json" --check
python -m netsim experiment "$dir/arp.experiment.json" --trusted-local
python -m netsim experiment "$dir/ppp.experiment.json" --library $lib --trusted-local
python -m netsim experiment "$dir/fragments.experiment.json" --library $lib --trusted-local --output fragments.result.json
```

| 输入 | 唯一关注点 | 标准库可观察结果 |
| --- | --- | --- |
| [ARP](arp.experiment.json) | 同一角色查询对端或本机 | request、skip |
| [以太网](ethernet.experiment.json) | UDP → IPv4 → 以太网 → IPv4 → UDP | 载荷含 00、7d、7e、ff，收发值一致。提取 IP 时去掉链路填充 |
| [PPP](ppp.experiment.json) | 只替换链路编解码 | 线上帧与以太网不同，UDP 两端仍一致 |
| [分片](fragments.experiment.json) | MTU 为 68 B，100 B 业务数据加 8 B UDP 首部，分片按 3、1、2 到达 | 片载荷 48、48、12 B，偏移 0、6、12。两次 wait，随后 deliver。删去第二片并将 UDP 的 raw 指向 receive1.payload，UDP 应显示 blocked |

## 编排规则

一个步骤含唯一的 `id`、`case` 和可选的 `instance`、`expect`。case 与已有 `protocol.test` 相同，四项为 protocol、role、callback、inputs。固定输入与引用可混用。now_ms 是学生指定的本次虚拟时刻，组合模式不产生链路传播与排队时延。相同 instance、协议和角色复用本轮对象，省略 instance 时使用共同的默认作用域，不同实验重新创建。expect 只写需要对照的返回字段，比较时区分布尔、整数、字节串和空值。

```json
{
  "id": "frame1",
  "case": {
    "protocol": "ppp", "role": "send", "callback": "on_encode",
    "inputs": {
      "payload": {"$from": "sendIP", "field": "packets", "index": 0},
      "now_ms": 100
    }
  },
  "expect": {"action": "send"}
}
```

`$from` 限已排在前面的步骤 ID，field 限该回调声明的直接输出名。index 仅适用于列表，从 0 开始。view 可省略。引用可以放在嵌套字段中，包括 header.len 和 pieces 数组中的一项。引用不解释代码、路径或对象方法。最多 32 步、256 处引用、16 层输入嵌套。每步展开后的输入仍限 1 MiB，整份输出限 16 MiB。

| view | 产生的输入 |
| --- | --- |
| value | 原输出，包含十六进制字节串、列表、数字等 |
| byteLength | 字节数，两个十六进制字符算一字节 |
| ipv4Length | 输入字节数加 20，用于设置新建 IPv4 首部的 len |
| ipv4Header | 从完整数据报读取固定 20 B 首部的各字段，检查长度与校验和 |
| ipv4Payload | 取 IPv4 总长内的有效载荷 |
| ipv4Piece | 取实际分片的 offset、mf 和 payload，适合填入另一次接收的 pieces |

## 本机接口

| 请求 | 返回与用途 |
| --- | --- |
| GET /api/v1/experiments | v 和 experiments 数组，每项含 id、name、url、steps 步数。缺少所需标准库时不列对应模板 |
| GET /api/v1/experiments/{id} | 已配齐程序库的实验，可直接复制到本地草稿 |
| POST /api/v1/extract | 传入 `{project, message}` 列出原回放中的可复测调用。增加 seq 选择事件，RIP_RX 另传从零开始的 entry。part 可为 case、library、result、experiment。最后一项导出带原始 expect 的单步实验。导入后仍需审核程序并显式运行 |
| WebSocket protocol.chain | 标准 v1 信封，payload 是 `{experiment, trusted: true}`。握手、忙碌状态、run.accepted、run.cancel、run.cancelled 和 run.error 沿用整网流程 |
| WebSocket protocol.chain.completed | payload.steps 按执行顺序返回 id、protocol、role、callback、programId、status、解析后的 inputs、result、differences、blockedBy、blockedField |

completed 表示程序已返回，返回动作本身可以是 drop 或 wait。skipped 表示可选回调未实现。blocked 表示上游没有可用字段或所选片不存在，blockedBy 和 blockedField 指出来源，本步的 inputs 与 result 均为空，其他独立步骤继续。differences 为 null 时没有可比输出，为空数组时所选字段全部相同，非空时给出不同字段名。输入错误路径以 `/steps/序号` 开头，序号从 0 开始。源码异常保留 programId、源文件行号和步骤名。

从工作台整轮导出提取可复现的单步实验时，先执行 `python -m netsim extract replay.json` 查看调用列表，选中实际序号后执行 `python -m netsim extract replay.json --seq 3 --part experiment --output call.experiment.json`。更换输入时保留原 expect。对于同一时刻的多个事件一定按 seq 定位，不按毫秒猜测。
