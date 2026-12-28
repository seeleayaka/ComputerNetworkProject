# 主链路切换实验记录

使用 [Campus-Measure.pkt](../Campus-Measure.pkt) 在 Cisco Packet Tracer 9.0.1.0858 完成。PC-A 每 5 个仿真秒发送一次 PING，目标 192.168.20.10。Size 为 1472，TTL 为 32。仿真面板勾选 Constant Delay，显示 ICMP 和 RIP。下列数字来自这一次实验，不代表硬件实测性能或每次重跑的固定值。

## 复测步骤

1. 在 Realtime 打开文件，等所有端口正常，PDU 列表连续出现 Successful。可先用 Fast Forward Time 加速。不要把启动时的 STP、ARP 或 RIP 学习期计入正常组。
2. 切到 Simulation。点 Show All/None 清空筛选，再用 Edit Filters → IPv4 选择 ICMP 和 RIP。确认 Constant Delay 已勾选。用 Auto Capture / Play 运行，或用 Capture / Forward 逐步走。记录正常阶段，先保存事件再操作端口。
3. 在 Simulation 暂停时打开 R1 → Config → GigabitEthernet0/1，去掉 Port Status 的 On。回到事件列表，确认时钟已归零，记录断链阶段。不要再点 Reset Simulation，以免清掉刚产生的路由更新。到达第 35 秒最后一个探测的应答后即可结束采样，切换前让在途报文走完。
4. 重新勾选同一端口的 On，按新的时钟记录恢复阶段。若你的版本不重置时间，用本次操作时刻作为本阶段零点，并单列首个探测与操作的时间差。若仿真自动重启，请保存上一段的记录再继续。结束后恢复全部协议筛选和 Realtime。
5. 每阶段仅统计起点在 `[0, 40)` 秒内的 8 个请求。第 40 秒的第 9 个请求不计。逐行摘录 [437 条可见事件](periodic-events.csv)，[24 次探测汇总](probes.csv) 按阶段独立计时。时间列和两端设备来自事件列表，保留同毫秒事件和本机生成事件符号 `--`，没有把每行当成一个独立数据报。单发实验的 [49 条事件](events.csv) 另算。

## 三组结果

| 阶段 | 请求 | 有效应答 | 失败 | 丢失率 | 去程生成的分片数 | 成功请求 RTT |
|---|---:|---:|---:|---:|---:|---|
| 正常 normal | 8 | 8 | 0 | 0% | 0 | 8 次均为 10 ms |
| 断链 down | 8 | 4 | 4 | 50% | 12 | 4 次均为 16 ms |
| 恢复 up | 8 | 8 | 0 | 0% | 3 | 首次 14 ms，之后 7 次均为 10 ms |

使用 PC-B 确实收到请求、发出 Echo Reply 且最终抵达 PC-A 的记录判定成功。一次未分片请求贡献 0 片，分片请求只记 R2 发出的一组三片。根据 S2→PC-B 的到达逐跳逆查，排除同刻的 RIP 更新。R3、R4、S2 等多次转发同一片均不重复计数。

另一次实验直接跟踪了[两端网关的路由表变化](gateways.md)，与本轮分开计时。

## 断链窗口

| 时刻 / 秒 | 取证位置 | 观察 |
|---:|---|---|
| 0.000 | PC-A | 发出首个失败的请求。5、10、15 秒发出的请求也未到达 PC-B。 |
| 0.001 | R1 → R2 | RIPv2 Response 向 R2 通告图书馆网段不可达，度量 16。 |
| 0.002 | S1 → R1 | R1 找不到路由，丢弃原报并返回 ICMP 主机不可达。 |
| 18.375 | R2 → R1 | 收到图书馆网段的三跳通告，下一跳 10.0.12.2。 |
| 20.003 | R1 → R2 | 首个成功请求已沿备用线路转发。 |
| 20.009 | S2 → PC-B | 收齐第 3 个分片。 |
| 20.016 | S1 → PC-A | 首个有效 Echo Reply 返回。 |

业务中断的**采样值**为首个失败请求到首个有效应答的时间差，即 20.016 − 0 = 20.016 秒。最后一个失败请求发于第 15 秒，下一次探测已是第 20 秒。5 秒粒度的探测无法定位更精确的恢复瞬间。

18.375 秒是 **R1 收到可用通告** 的时间，20.003 秒有实际绕行证据。两者均不等于全网路由表稳定耗时。需要另外记录时，在各路由器的 Inspect → Routing Table 或 `show ip route` 中跟踪各目标前缀，按预先约定的采样周期和观察窗口核对。可定义为自操作起到最后一台相关路由器首次达到预期下一跳与度量且在下一轮通告后不变的耗时。注明观察间隔，验证前保留空值。

### R1 处理首个失败请求时的 OSI Model 摘录

> 1. The routing table does not have a route to the destination IP address. The device drops the packet. 2. The device sends back an ICMP Host Unreachable message.

即使 PC-A 随后出现入站事件，也不等于收到 Echo Reply。对照 PC-B 是否实际收到请求和回包。

### 0.001 s · R1 → R2 · Response

```text
PREAMBLE: 101010..10
SFD
DEST ADDR:0100.5E00.0009
SRC ADDR:0090.21B0.0B03
TYPE:0x0800
DATA (VARIABLE LENGTH)
FCS:0x00000000
VER:4
IHL:5
DSCP:0x00
TL:92
ID:0x0017
FLAGS:0x0
FRAG OFFSET:0x000
TTL:255
PRO:0x11
CHKSUM
SRC IP:10.0.12.1
DST IP:224.0.0.9
DATA (VARIABLE LENGTH)
SOURCE PORT:520
DESTINATION PORT:520
LENGTH:0x0048
CHECKSUM:0
DATA (VARIABLE LENGTH)
CMD:0x02
VER:0x02
0b0000000000000000
ADDRESS FAMILY:2
ROUTE TAG:0
NETWORK ADDRESS:10.0.14.0
SUBNET MASK :255.255.255.252
NEXT HOP:0.0.0.0
METRIC:16
ADDRESS FAMILY:2
ROUTE TAG:0
NETWORK ADDRESS:10.0.34.0
SUBNET MASK :255.255.255.252
NEXT HOP:0.0.0.0
METRIC:16
ADDRESS FAMILY:2
ROUTE TAG:0
NETWORK ADDRESS:192.168.20.0
SUBNET MASK :255.255.255.0
NEXT HOP:0.0.0.0
METRIC:16
```

### 18.375 s · R2 → R1 · Response

```text
PREAMBLE: 101010..10
SFD
DEST ADDR:0100.5E00.0009
SRC ADDR:0007.EC95.C701
TYPE:0x0800
DATA (VARIABLE LENGTH)
FCS:0x00000000
VER:4
IHL:5
DSCP:0x00
TL:92
ID:0x0018
FLAGS:0x0
FRAG OFFSET:0x000
TTL:255
PRO:0x11
CHKSUM
SRC IP:10.0.12.2
DST IP:224.0.0.9
DATA (VARIABLE LENGTH)
SOURCE PORT:520
DESTINATION PORT:520
LENGTH:0x0048
CHECKSUM:0
DATA (VARIABLE LENGTH)
CMD:0x02
VER:0x02
0b0000000000000000
ADDRESS FAMILY:2
ROUTE TAG:0
NETWORK ADDRESS:10.0.23.0
SUBNET MASK :255.255.255.252
NEXT HOP:10.0.12.2
METRIC:1
ADDRESS FAMILY:2
ROUTE TAG:0
NETWORK ADDRESS:10.0.34.0
SUBNET MASK :255.255.255.252
NEXT HOP:10.0.12.2
METRIC:2
ADDRESS FAMILY:2
ROUTE TAG:0
NETWORK ADDRESS:192.168.20.0
SUBNET MASK :255.255.255.0
NEXT HOP:10.0.12.2
METRIC:3
```

## 恢复窗口

R4 在 0.002 秒发到 R1 的 Request 带有地址族 0、地址 0.0.0.0 和度量 16，含义是请求整个路由表。它与断链时的 Response 使用不同命令，不能把这条 Request 解释成图书馆网段不可达。

在 0.003 秒，R4→R1 的 Response 已携带度量 1。与此同时，PC-A 的首个请求此前已在 0.002 秒到达 R1，并在 0.003 秒到了 R2。其去程绕行，回程已切回 R4→R1。R3 在 0.004、0.005、0.006 秒收到三片，PC-B 在 0.009 秒收齐，PC-A 在 0.014 秒收到回复。第 5 秒起的后续 7 次请求均直接经过 R1→R4，往返 10 ms。

### 0.002 s · R4 → R1 · Request

```text
PREAMBLE: 101010..10
SFD
DEST ADDR:0100.5E00.0009
SRC ADDR:00D0.BA82.3902
TYPE:0x0800
DATA (VARIABLE LENGTH)
FCS:0x00000000
VER:4
IHL:5
DSCP:0x00
TL:52
ID:0x001a
FLAGS:0x0
FRAG OFFSET:0x000
TTL:255
PRO:0x11
CHKSUM
SRC IP:10.0.14.2
DST IP:224.0.0.9
DATA (VARIABLE LENGTH)
SOURCE PORT:520
DESTINATION PORT:520
LENGTH:0x0020
CHECKSUM:0
DATA (VARIABLE LENGTH)
CMD:0x01
VER:0x02
0b0000000000000000
ADDRESS FAMILY:0
ROUTE TAG:0
NETWORK ADDRESS:0.0.0.0
SUBNET MASK :0.0.0.0
NEXT HOP:0.0.0.0
METRIC:16
```

### 0.003 s · R4 → R1 · Response

```text
PREAMBLE: 101010..10
SFD
DEST ADDR:0100.5E00.0009
SRC ADDR:00D0.BA82.3902
TYPE:0x0800
DATA (VARIABLE LENGTH)
FCS:0x00000000
VER:4
IHL:5
DSCP:0x00
TL:132
ID:0x001c
FLAGS:0x0
FRAG OFFSET:0x000
TTL:255
PRO:0x11
CHKSUM
SRC IP:10.0.14.2
DST IP:224.0.0.9
DATA (VARIABLE LENGTH)
SOURCE PORT:520
DESTINATION PORT:520
LENGTH:0x0070
CHECKSUM:0
DATA (VARIABLE LENGTH)
CMD:0x02
VER:0x02
0b0000000000000000
ADDRESS FAMILY:2
ROUTE TAG:0
NETWORK ADDRESS:10.0.12.0
SUBNET MASK :255.255.255.252
NEXT HOP:10.0.14.2
METRIC:3
ADDRESS FAMILY:2
ROUTE TAG:0
NETWORK ADDRESS:10.0.23.0
SUBNET MASK :255.255.255.252
NEXT HOP:10.0.14.2
METRIC:2
ADDRESS FAMILY:2
ROUTE TAG:0
NETWORK ADDRESS:10.0.34.0
SUBNET MASK :255.255.255.252
NEXT HOP:10.0.14.2
METRIC:1
ADDRESS FAMILY:2
ROUTE TAG:0
NETWORK ADDRESS:192.168.10.0
SUBNET MASK :255.255.255.0
NEXT HOP:10.0.14.2
METRIC:4
ADDRESS FAMILY:2
ROUTE TAG:0
NETWORK ADDRESS:192.168.20.0
SUBNET MASK :255.255.255.0
NEXT HOP:10.0.14.2
METRIC:1
```

### 0.004 / 0.006 s · R3 · 过渡请求的首片与末片

```text
PREAMBLE: 101010..10
SFD
DEST ADDR:00E0.A35D.D802
SRC ADDR:0007.EC95.C702
TYPE:0x0800
DATA (VARIABLE LENGTH)
FCS:0x00000000
VER:4
IHL:5
DSCP:0x00
TL:620
ID:0x0022
FLAGS:0x1
FRAG OFFSET:0x000
TTL:30
PRO:0x01
CHKSUM
SRC IP:192.168.10.10
DST IP:192.168.20.10
DATA (VARIABLE LENGTH)
```

```text
PREAMBLE: 101010..10
SFD
DEST ADDR:00E0.A35D.D802
SRC ADDR:0007.EC95.C702
TYPE:0x0800
DATA (VARIABLE LENGTH)
FCS:0x00000000
VER:4
IHL:5
DSCP:0x00
TL:300
ID:0x0022
FLAGS:0x0
FRAG OFFSET:0x4b0
TTL:30
PRO:0x01
CHKSUM
SRC IP:192.168.10.10
DST IP:192.168.20.10
DATA (VARIABLE LENGTH)
TYPE:0x08
CODE:0x00
CHECKSUM
ID:0x0023
SEQ NUMBER:34
DATA (VARIABLE LENGTH)
```

两片的 IPv4 ID 同为 0x0022。0x4b0 是 1200 字节位置，IPv4 首部中按 8 字节计的字段值为 150。PDU 详情保留 Packet Tracer 的显示顺序，去掉空白模板，校验和占位不能当作实测数值。完整三片可另见[独立单发实验](pdu.md)。
