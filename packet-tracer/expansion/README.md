# 可选扩容实验 · 接入教学楼

直接打开 [Campus-RIP-Teaching.pkt](../Campus-RIP-Teaching.pkt) 可验收已接好的教学楼。若要亲手搭建，先将 `Campus-Free.pkt` 另存为 `My-Campus.pkt`。R5 通过一条链路接入 R2，原有 R1—R4 主链路和 R2→R3 的 620 字节 IP MTU 保持不变。

## 布线与导入

新增 2911、2960-24TT 和 PC-PT，在各设备的 **Config → Settings → Display Name** 分别命名为 R5、S3、PC-C。

| 左端 | 右端 | 线缆 |
|---|---|---|
| R2 G0/2 · 10.0.25.1/30 | R5 G0/1 · 10.0.25.2/30 | 铜质交叉线 |
| R5 G0/0 · 192.168.30.1/24 | S3 Fa0/2 | 铜质直通线 |
| S3 Fa0/1 | PC-C FastEthernet0 | 铜质直通线 |

1. 在 **Config → Settings → Running Config → Merge** 为 R2 合并 `R2-extend.txt`，为 R5 合并 `R5.txt`，为 S3 合并 `S3.txt`。R2 的文件只开启并配置空闲口，须保留其原配置。S3 沿用默认 VLAN 1。
2. 等端口变绿，在 PC-C 的 **Desktop → IP Configuration** 选择 **DHCP**。R5 保留 .1～.99，新地址池本次首次分配为 `192.168.30.100/24`，网关为 `192.168.30.1`。
3. R2 原有的 `network 10.0.0.0` 已覆盖新接口。R5 用 RIPv2 通告教学楼网段，关闭自动汇总，G0/0 设为被动接口，避免向 PC 发送路由通告。

## 验收

已在 Packet Tracer 实测 R1 学到 `192.168.30.0/24`，出接口 G0/2，下一跳 `10.0.12.2`，度量 `120/2`。在右下方选择 **Scenario 1**，分别双击两行的 Fire 图标，PC-C 到 PC-A、PC-B 均已实际收到 ICMP 回应。**Scenario 0** 保留原来的大包实验。

- 在 R2、R5 执行 `show ip interface brief`，确认新接口均为 `up/up`。在 R5 执行 `show ip dhcp binding`，与 PC-C 的 `ipconfig` 核对。
- 待 RIP 收敛后，在 R2、R1 执行 `show ip route`。目的网段 `192.168.30.0/24` 在 R2 应为 `R [120/1] via 10.0.25.2`，在 R1 应为 `R [120/2] via 10.0.12.2`。
- PC-C 先 `ping 192.168.30.1`，再依次 ping PC-A 和 PC-B 的实际地址。首次 ARP 解析可能造成超时，可再测一次。断开 R1—R4 后复测 PC-C 到 PC-A，路径仍应经 R5、R2、R1。最后恢复主链路，保存副本。
