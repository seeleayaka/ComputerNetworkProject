# 用 Packet Tracer 从零搭建校园网

在 Cisco Packet Tracer 9.0.1 中选择 **File → New**，切到 **Logical → Realtime**，用 **File → Save As** 保存为 `My-Campus.pkt`。也可将 [Campus-Free.pkt](Campus-Free.pkt) 另存为副本，直接从第 4 步开始扩展。

## 1. 放置设备并接线

从 **Network Devices → Routers** 拖入 4 台 2911，从 **Switches** 拖入 2 台 2960-24TT，从 **End Devices** 拖入 2 台 PC-PT。在每台设备的 **Config → Settings → Display Name** 设置下表中的名称。建议把 R2、R3 放在 R1、R4 下方，方便观察改道。

在 **Connections** 选线缆，依次点击两端设备并选端口。G 表示 GigabitEthernet，Fa 表示 FastEthernet。PC 与交换机、交换机与路由器用铜质直通线，路由器之间用铜质交叉线。

| 一端 | 另一端 | 用途 |
|---|---|---|
| PC-A Fa0 · 192.168.10.10/24 | S1 Fa0/1 | A 端接入 |
| S1 Fa0/2 | R1 G0/0 · 192.168.10.1/24 | A 端网关 |
| R1 G0/1 · 10.0.14.1/30 | R4 G0/1 · 10.0.14.2/30 | 主链路 |
| R1 G0/2 · 10.0.12.1/30 | R2 G0/0 · 10.0.12.2/30 | 备用第一段 |
| R2 G0/1 · 10.0.23.1/30 | R3 G0/1 · 10.0.23.2/30 | R2 出口分片 |
| R3 G0/0 · 10.0.34.1/30 | R4 G0/2 · 10.0.34.2/30 | 备用第三段 |
| R4 G0/0 · 192.168.20.1/24 | S2 Fa0/2 | B 端网关 |
| S2 Fa0/1 | PC-B Fa0 · 192.168.20.10/24 | B 端接入 |

## 2. 配置地址与 RIPv2

1. 在 R1～R4、S1、S2 分别打开 **Config → Settings → Running Config → Merge**，选择 [config](config/) 下对应的同名文件，如 R2 选 [R2.txt](config/R2.txt)。先跳过 `R1-down.txt` 和 `R1-up.txt`。
2. 想逐条练习，可在空白设备 **CLI** 中依次输入 `enable`、`configure terminal`，按同名文件手动输入命令。遇到 `!` 分隔符时，若位于接口、地址池或 RIP 子模式，先用 `exit` 返回全局配置模式。最后输入 `end`。
3. 四台路由器都启用 RIPv2，关闭自动汇总，通告 `10.0.0.0`。R1、R4 各自再通告本地 /24，并将 G0/0 设为被动接口。仅 R2 G0/1 配置 `ip mtu 620`，其他出口保持默认 1500。/30 掩码为 `255.255.255.252`。
4. 在两台 PC 的 **Desktop → IP Configuration → Static** 输入表中地址，掩码均为 `255.255.255.0`。PC-A 网关填 `192.168.10.1`，PC-B 填 `192.168.20.1`。R1、R4 的 DHCP 池保留 .1～.99，新增终端从 .100 开始分配。
5. 在路由器 CLI 的特权模式运行 `show ip interface brief`，确认已接线端口均为 `up/up`。等交换机端口变绿，在 PC-A 的 **Desktop → Command Prompt** 依次运行 `ping 192.168.10.1`、`ping 192.168.20.10`。成功后在各网络设备执行 `copy running-config startup-config`，按回车确认，再用 **File → Save** 保存工程。

## 3. 亲手切断主链路，检查三片

1. 在 R1 用 `show ip route` 查 `192.168.20.0/24`。正常应为 `[120/1] via 10.0.14.2`，从 G0/1 发出。切到 **Simulation**，选择 **Add Complex PDU**，点击 PC-A。选 **PING**，目标 `192.168.20.10`，源 `192.168.10.10`，Size 填 **1472**，TTL 填 **32**，Sequence Number 填 **1**，选 **One Shot**，时间 **0**。点击 **Create PDU**。
2. 用 **Capture / Forward** 逐步查看请求。1472 字节数据加 8 字节 ICMP 首部和 20 字节 IPv4 首部，IP 总长为 1500。确认请求经 R1→R4 到达 PC-B。
3. 回到 **Realtime**，在 R1 合并 [R1-down.txt](config/R1-down.txt)，等价于在 G0/1 上执行 `shutdown`。待路由变为 `[120/3] via 10.0.12.2` 后，切回 **Simulation**，在右下方 PDU 列表双击该行的 **Fire**，跟踪 R1→R2→R3→R4。
4. 点击 R2 入站事件查看 **Inbound PDU Details**，确认 `TL=1500`。再打开 R3 的三条入站记录，核对相同的 IPv4 ID、总长 **620、620、300** 和 MF **1、1、0**。本版本显示的偏移 `0x000、0x258、0x4B0` 是字节位置，换算为 8 字节单位得到 **0、75、150**。在 PC-B 的 **OSI Model** 第三层查看重组成功信息。可对照 [实测字段](evidence/pdu.md)。
5. 回到 **Realtime**，在 R1 合并 [R1-up.txt](config/R1-up.txt) 或对 G0/1 执行 `no shutdown`。核对恢复为 1 跳，再发同一个包，确认主链路恢复后不再分片。

## 4. 移动设备或增加教学楼

- **调整布局**时使用 **Select** 拖动 PC、交换机或路由器，原连线仍在。要换端口，先在副本里用 **Delete** 点选原线，按 Esc 返回选择工具，再接新线。跨网段移动 PC 后需重配地址和网关，或重新选择 DHCP。
- **新增 PC** 时拖入 PC-PT，用直通线连接其 Fa0 和 S1 或 S2 的空闲 Fa0/3。选 **DHCP**，用 `ipconfig` 检查网段与网关，再 ping PC-A 和 PC-B。
- **新增交换机**时拖入一台 2960-24TT，用交叉线将其 G0/1 接到 S1 空闲的 G0/1，仅保留一条上联。新 PC 用直通线接入新交换机的 Fa0/1，保留默认 VLAN 1，使用 R1 的 DHCP 池。用 `show mac address-table` 核对学习端口。
- **新增路由器和独立子网**时，按 [教学楼步骤](expansion/README.md) 在副本中添加 2911、2960-24TT 和 PC-PT。接 R2 G0/2 ↔ R5 G0/1、R5 G0/0 ↔ S3 Fa0/2、S3 Fa0/1 ↔ PC-C Fa0。依次合并 [R2 增量](expansion/R2-extend.txt)、[R5](expansion/R5.txt)、[S3](expansion/S3.txt)。PC-C 首次 DHCP 地址通常为 `192.168.30.100/24`。验证 R1 学到教学楼网段的 2 跳路由，并从 PC-C ping 两端主机。

## 常见问题

| 现象 | 检查方法 |
|---|---|
| 接口红灯或首次 ping 超时 | 对照端口表检查线缆和 `no shutdown`，等待交换机端口变绿及 ARP 完成后重试。 |
| 断链后找不到备用路由 | 在 Realtime 等待更新，逐台用 `show ip protocols` 检查 RIPv2 和通告网段，确认路由器互联口未设为被动。 |
| 未看到三片 | 先确认 R1 已选 3 跳，再查 R2 的 `show ip interface GigabitEthernet0/1` 和请求方向。检查入口总长、事件过滤器，并在 R3 查看请求的三条入站记录。 |
