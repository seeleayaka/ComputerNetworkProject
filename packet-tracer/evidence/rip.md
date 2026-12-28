# R2 通告图书馆网段，R1 检查路由

在 Cisco Packet Tracer 9.0.1.0858 中重新打开 [Campus-Failover.pkt](../Campus-Failover.pkt)。R1 G0/1 已关闭，待备用路由稳定，PC-A 探测成功后切到 **Simulation**。用 **Show All/None** 清空可见协议，打开 **Edit Filters → IPv4**，只选 **RIP**。窗口较窄时向右拖底部横向滚动条。

运行 **Auto Capture / Play** 或 **Capture / Forward**，点事件列表里上一个设备 R2、当前设备 R1 的一行。看完后用 **Show All/None** 恢复所有协议可见，以便继续看 ICMP。

## 本次实测

| 仿真时间 / s | 上一个设备 | 当前设备 | 协议 |
|---:|---|---|---|
| 12.871 | — | R2 | RIPv2 |
| 12.871 | — | R2 | RIPv2 |
| 12.872 | R2 | R1 | RIPv2 |
| 12.872 | R2 | R3 | RIPv2 |

时间从本次进入仿真场景算起。这时 R1 已经有备用路由，**12.872 秒只表明这次通告的到达时刻**。这份记录不能用于估计故障后的收敛耗时。

### OSI Model → In Layers → Layer 7

> At Device: R1 Source: R2 Destination: 224.0.0.9
>
> Layer 3: IP Header Src. IP: 10.0.12.2, Dest. IP: 224.0.0.9
>
> Layer 1: Port GigabitEthernet0/2
>
> Layer 2: Ethernet II Header 0007.EC95.C701 >> 0100.5E00.0009
>
> Layer 7: RIP Version: 2, Command: 2
>
> Layer 4: UDP Src Port: 520, Dst Port: 520

> 1. The device receives a RIP RESPONSE.
>
> 2. The device examines all of the routes in the received RIP RESPONSE.
>
> 3. The device examines the route 10.0.23.0/30.
>
> 4. This route already exists in the RIP database. The device examines it to check if it needs to be updated.
>
> 5. The device examines the route 10.0.34.0/30.
>
> 6. This route already exists in the RIP database. The device examines it to check if it needs to be updated.
>
> 7. The device examines the route 192.168.20.0/24.
>
> 8. This route already exists in the RIP database. The device examines it to check if it needs to be updated.

### Inbound PDU Details

下列字段按界面顺序摘录，省略空模板。Packet Tracer 中该区域的标题可能写作 `Rip v.1`，实际版本字段为 `VER:0x02`，与 OSI Model 和下方带子网掩码的三个路由项一致。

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
ID:0x0010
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

### 核对方法

- 报文使用 UDP 520 → 520，目的 IP 为 RIPv2 组播地址 `224.0.0.9`。命令 2 表示 Response。
- RIP 首部 4 B，三条路由项各 20 B，加上 UDP 首部 8 B，长度共 72 B，即 `0x0048`。再加 IPv4 首部 20 B 得到 `TL=92`。
- R2 经 R3、R4 到图书馆。按本次 Cisco 仿真显示，发给 R1 的三个网段度量依次为 1、2、3。R1 安装图书馆路由后显示 `[120/3]`，120 是管理距离，3 是跳数。对照 [路由表](routes.csv)，不要对显示出的 3 再加一次。
- 本轮的第三条路由项是图书馆网段。收到通告并不意味着必然更换下一跳，OSI Model 明确指出已有相同前缀，设备会检查是否需要更新。
