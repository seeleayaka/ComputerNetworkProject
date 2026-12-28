# 基于 RIP 的校园网链路故障恢复与 IPv4 分片可视化仿真系统

**在 Cisco Packet Tracer 中打开 [主工程](Campus-RIP.pkt)。要重新排布或增删设备，直接选 [自由布局版](Campus-Free.pkt)。** 从 GitHub 下载时，选择分支 `feature/packet-tracer-lab` 的 **Code → Download ZIP**，完整解压后进入 `packet-tracer` 目录。单个 .pkt 可独立打开。

![主链路、备用链路、出口 MTU 与三片的关系](atlas/topology.svg)

[六页实验手册](handbook.pdf) · [可编辑手册](handbook.html) · [从零接线](BUILD.md) · [环境配置](环境配置说明.txt) · [离线分析页](companion/index.html)

## 五份原生工程

| 工程 | 用途 | 验收动作 |
|---|---|---|
| [Campus-RIP.pkt](Campus-RIP.pkt) | 基础实验，四路由器、两交换机、两主机 | 关闭 R1 G0/1，验证下一跳改变、三片重组，再开启端口 |
| [Campus-Free.pkt](Campus-Free.pkt) | 无固定分区底图，适合重新布局 | 拖动设备、改接线或给 S1 增加 DHCP 终端 |
| [Campus-RIP-Teaching.pkt](Campus-RIP-Teaching.pkt) | 新增 R5、S3、PC-C 和教学楼子网 | 切到 Scenario 1，双击两行 Fire，PC-C 到宿舍和图书馆都应成功 |
| [Campus-Failover.pkt](Campus-Failover.pkt) | 预先关闭 R1 G0/1 | 等待备用路由生效后直接到 R3 查三片 |
| [Campus-Measure.pkt](Campus-Measure.pkt) | 每 5 个仿真秒发一次 ICMP | 记录正常、断链、恢复三段各 8 次探测 |

**更改设备数量和位置**　用 File → Save As 保留副本。Select 可直接拖动主机、交换机或路由器，连线跟随。底部 End Devices 里有 PC-PT，Network Devices 里有 2960-24TT 和 2911。用 Connections 选线缆和两个端口，Delete 可移除设备或线缆。主工程的分区和文字是静态标注，移动设备后可切到无底图的自由版重新规划。

**接入新设备**　新 PC 用直通线接 S1 的 Fa0/3，选 Desktop → IP Configuration → DHCP，在宿舍网段从 .100 开始取址。加交换机或跨网段扩容时，分别参考[接线第 4 步](BUILD.md)与[教学楼扩容配置](expansion/README.md)。跨网段移动 PC 需要重新获取地址或手动调整网关。

## 四分钟演示

1. **正常转发**　在 Realtime 等端口变绿，可用 Fast Forward Time 预热。按 Ctrl+U 逐级缩小。右下角 Scenario 0 双击 Fire 图标。首次可能等待 ARP，复测至 Successful。Inspect → R1 → Routing Table 或 `show ip route` 可见目的 192.168.20.0/24 经 10.0.14.2，度量 1。
2. **断链改道**　在 R1 → Config → GigabitEthernet0/1 取消 Port Status 的 On。等 R1 出现 `[120/3] via 10.0.12.2`，路径变为 R1 → R2 → R3 → R4。要记录撤销和更新，先进入 Simulation 再操作端口，按[双向路由步骤](evidence/gateways.md)逐条记录。
3. **分片和重组**　在 Simulation 用 Show All/None 清空可见协议，再到 Edit Filters → IPv4 选 ICMP 和 RIP。双击 Fire，按 Capture / Forward。打开 R2 的 Inbound PDU Details 查看总长 1500，再查看 R3 三次入站和 PC-B 最后一片的 OSI Model → In Layers → Layer 3。
4. **恢复主路**　重新勾选 R1 G0/1 的 On，确认下一跳回到 10.0.14.2、度量回到 1。待稳定后再发一包，主路 MTU 为 1500，无需分片。演示结束后恢复全部协议可见和 Realtime。

本实验 PING 的 Size 为 **1472 B**，加上 ICMP 首部 8 B 和 IPv4 首部 20 B，总长为 1500 B。仅 R2 的 G0/1 设 `ip mtu 620`。每个非末片最多装 `8 × floor((620 − 20) / 8) = 600 B`。RIP 选择路径，各路由器按选中出口的 IP MTU 决定是否分片。相同源、目的、协议和标识的分片在 PC-B 重组。

| R3 入站 | 总长 | 载荷 | 本版本界面所示字节位置 | 片偏移字段，单位 8 B | MF |
|---|---:|---:|---:|---:|---:|
| 第 1 片 | 620 B | 600 B | 0x000 = 0 | 0 | 1 |
| 第 2 片 | 620 B | 600 B | 0x258 = 600 | 75 | 1 |
| 第 3 片 | 300 B | 280 B | 0x4B0 = 1200 | 150 | 0 |

## 实验数据与边界

所有时间均为 Packet Tracer 9.0.1.0858 的仿真时间。切换时机、初始 ARP 状态和 RIP 更新相位会改变结果。以下三组独立计时。

| 观测 | 本轮结果 | 原始记录 |
|---|---|---|
| 单发，三阶段各一包 | 正常、稳定绕行、稳定回切的 RTT 分别为 10、16、10 ms | [49 条事件](evidence/events.csv)、[IP 首部与重组](evidence/pdu.md)、[路由表](evidence/routes.csv)、[稳态 RIPv2](evidence/rip.md) |
| 同时观察两端网关 | 断链后 R4 于 21.643 s 学到回程、R1 于 22.262 s 学到去程。回切时两端于 0.003 s 恢复 1 跳。后续更新复核不变 | [37 个时刻、74 条读数](evidence/gateways.csv)、[范围与判定](evidence/gateways.md) |
| 每 5 s 周期探测 | 三段依次成功 8/8、4/8、8/8。产生 0、12、3 片。恢复的首包去程绕行、回程直达 | [437 条事件](evidence/periodic-events.csv)、[24 次探测](evidence/probes.csv)、[过程与 RIP 字段](evidence/transitions.md) |

周期探测中，R1 于断链后 18.375 s 收到三跳通告，PC-A 于 20.016 s 收到首个有效应答。业务中断采样值从首次失败发送到首次有效应答，受 5 s 探测间隔影响。双向路由稳定时刻取另一轮两条目标路由都符合预期并经后续更新复核的时刻。两轮数据不能相减。

## 自编分析工具

完整解压后用 Edge 或 Chrome 打开 [companion/index.html](companion/index.html)。分析页展示随工程提供的实验记录，在浏览器本地计算。Packet Tracer 中的拓扑改动不会自动同步到网页。

- **故障时间线、路由变化、逐跳回放** 可选中原始样本、切换去回方向、检查 R1 与 R4 及逐毫秒事件。
- **子网与 RIP** 可比较 /24 和误配 /16 的按位与、ARP 查询对象，逐字段查看 4 条 RIPv2 报文。
- **分片实验** 可修改总长、出口 MTU、TTL、DF，模拟缺片和重组，复算 16 位反码校验和并导出合成 PCAP。合成载荷、校验和与时间戳不能作为 Packet Tracer 原生抓包引用。
- **我的记录** 可粘贴 R1 的路由表、填写自己的三阶段数据，导出 CSV。关闭或刷新前记得导出。路由文本只在本页解析。

## 开发和移交

硬件与软件环境见[配置说明](环境配置说明.txt)。手册第 6 页提供三天排期、五人分工表和四分钟演示顺序。将课设提交模板中的“学号+姓名”改为实际信息，另附个人签名分工表与课程报告。不要把含真实学号或签名的材料提交到公开仓库。

源码目录中可用 Node.js 22 或更高版本运行以下命令。工作目录为包含五份 .pkt 的文件夹。课程运行目录省略了开发工具和测试。

```shell
node tools/measure.cjs --check
node --test "tests/*.test.cjs"
python -B tests/test_submission.py
python -B tools/submission.py --out ../交付
```

在仓库根目录运行 `npm run test:pt` 也可检查测量数据并执行 Node 测试。使用 Playwright 和本机 Edge 时，`node tests/browser.cjs` 可验证六种视口及下载内容，`node tools/print.cjs` 可由 HTML 生成 PDF。重新生成标注底图需安装 sharp 后运行 `node atlas/board.cjs`，修改图片后需在 Packet Tracer 工程中手动更换底图。自编代码验证协议计算与记录一致性，原生设备的连通性须在 Packet Tracer 中复测。

协议依据为 [RFC 791](https://www.rfc-editor.org/rfc/rfc791) 的 IPv4 首部、分片与重组，[RFC 792](https://www.rfc-editor.org/rfc/rfc792) 的 ICMP，[RFC 1071](https://www.rfc-editor.org/rfc/rfc1071) 的首部反码校验和，以及 [RFC 2453](https://www.rfc-editor.org/rfc/rfc2453) 的 RIPv2 报文、度量和路由更新。

课程参考为《计算机网络课程设计课题六七八参考资料》阅读器页序第 2～3 页的校验算例，以及第 42～48 页的 IPv4 封装与解析。第 44 页所述“异或”与前文算例不符，本项目按 RFC 1071 使用 16 位反码加法、回卷进位与按位取反。
