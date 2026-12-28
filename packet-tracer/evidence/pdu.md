# Packet Tracer 9.0.1.0858 · PDU 信息摘录

标准主链路的 PC-A 出站与断链后备用路径来自两次独立发送。备用路径中的 R2 入站和 R3 的三条入站属于同一次发送。仅摘录界面给出的文本，未把 CHKSUM 占位符当作实测校验和。

## 主路径 · PC-A 出站

```text
PREAMBLE: 101010..10
SFD
DEST ADDR:0090.21B0.0B01
SRC ADDR:00E0.A39D.E621
TYPE:0x0800
DATA (VARIABLE LENGTH)
FCS:0x00000000
VER:4
IHL:5
DSCP:0x00
TL:1500
ID:0x0004
FLAGS:0x0
FRAG OFFSET:0x000
TTL:32
PRO:0x01
CHKSUM
SRC IP:192.168.10.10
DST IP:192.168.20.10
TYPE:0x08
CODE:0x00
CHECKSUM
ID:0x0005
SEQ NUMBER:4
```

## 备用路径 · R2 入站 0.003 s

```text
PREAMBLE: 101010..10
SFD
DEST ADDR:0007.EC95.C701
SRC ADDR:0090.21B0.0B03
TYPE:0x0800
DATA (VARIABLE LENGTH)
FCS:0x00000000
VER:4
IHL:5
DSCP:0x00
TL:1500
ID:0x0008
FLAGS:0x0
FRAG OFFSET:0x000
TTL:31
PRO:0x01
CHKSUM
SRC IP:192.168.10.10
DST IP:192.168.20.10
TYPE:0x08
CODE:0x00
CHECKSUM
ID:0x0009
SEQ NUMBER:8
```

## 备用路径 · R3 入站 0.004 s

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
ID:0x0008
FLAGS:0x1
FRAG OFFSET:0x000
TTL:30
PRO:0x01
CHKSUM
SRC IP:192.168.10.10
DST IP:192.168.20.10
```

## 备用路径 · R3 入站 0.005 s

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
ID:0x0008
FLAGS:0x1
FRAG OFFSET:0x258
TTL:30
PRO:0x01
CHKSUM
SRC IP:192.168.10.10
DST IP:192.168.20.10
```

## 备用路径 · R3 入站 0.006 s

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
ID:0x0008
FLAGS:0x0
FRAG OFFSET:0x4b0
TTL:30
PRO:0x01
CHKSUM
SRC IP:192.168.10.10
DST IP:192.168.20.10
TYPE:0x08
CODE:0x00
CHECKSUM
ID:0x0009
SEQ NUMBER:8
```

## OSI Model · 网络层处理摘录

- R2 出站　1. The CEF table has an entry for the destination IP address. 2. The device decrements the TTL on the packet. 3. Total length of the packet (1500 bytes) is greater than the IP MTU (620 bytes). This datagram is fragmented. 4. The device sends an IP fragment with the FO 0, a payload length 600 bytes, and a total length 620 bytes.
- PC-B 入站　1. Reassembling fragments are successful. IP passes the datagram to the upper process. 2. The packet's destination IP address matches the device's IP address or the broadcast address. The device de-encapsulates the packet. 3. The packet is an ICMP packet. The ICMP process processes it. 4. The ICMP process received an Echo Request message.

本轮 FRAG OFFSET 显示十六进制字节位置 0x000、0x258、0x4b0。转十进制再除以 8，得到按 RFC 791 编码的 0、75、150。
