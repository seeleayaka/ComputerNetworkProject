# NetLab · 计算机网络实验

[播放或下载功能总览（03:25）](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/video/00-overview.mp4)　·　[全部实验资料（约 1.1 MB）](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/labs/NetLab-all.zip)　·　[含视频的完整离线版（约 158 MB）](https://github.com/seeleayaka/ComputerNetworkProject/archive/refs/heads/lab/demo-videos.zip)

从空白画布搭校园网，给不同设备选协议版本，沿一份报文检查五层输入和输出。1 个总览，11 个跟做实验，共 48 章，约 44 分钟。全程普通话讲解，视频已嵌入中文字幕。

**新增第 11 课**　[自定义实验判据与 DNS 故障排查（04:04）](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/video/11-studies.mp4)　·　[跟做说明](./labs/11-studies.md)　·　[下载方案和实测报告](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/labs/11-studies.zip)

[![打开功能总览。校园网的主链路断了，数据还能送到吗？](./previews/00-overview.jpg)](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/video/00-overview.mp4)

- **手机看视频**　直接点总览或下表的时长。若 GitHub 没有预览播放器，下载 MP4 后横屏播放。
- **电脑离线观看**　完整解压离线版，打开 `index.html`，可选课、跳章、按字幕定位、调速或全屏播放。双击 `guide.html` 可单独看手册。
- **只做实验**　解压全部实验资料，打开 `实验手册.html`。文件夹编号与视频一致。数据文件在已启动的 Windows 版 NetLab 中使用。材料包不含平台运行程序。

## 选一条路线

| 想验证什么 | 建议顺序 |
| --- | --- |
| 怎样用平台复现课题二 | 01 搭校园网 → 08 在同一份工程里制造缺片和 DF 故障 |
| 协议能否独立运行 | 04 看物理层电平 → 05 只运行 IPv4 → 07 不添加业务流，观察 RIP |
| 协议之间怎样传数据 | 09 手动引用协议输出 → 06 在整网查一次 DNS 往返 |
| 如何写程序并复测 | 02 为 B 写接收版本 → 10 从指定事件提取四个边界用例 |
| 怎样给自己设计的实验打分 | 11 写下每组预期，再用事件判断修复是否有效 |
| 如何核对仪表数据 | 03 手算两帧争用同一出口的等待时间 |

## 视频、步骤与实验包

点实验名阅读操作卡和预期结果。每份 ZIP 可以单独使用。

| 实验与操作卡 | 视频 | 资料 | 核对重点 |
| --- | --- | --- | --- |
| [01　从空白搭建校园网](./labs/01-campus.md) | [06:07](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/video/01-campus.mp4) | [ZIP](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/labs/01-campus.zip) | 断线后第 13 报改走哪条路，出口 MTU 改变后分几片 |
| [02　断线与 UDP 拒收](./labs/02-diagnosis.md) | [03:47](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/video/02-diagnosis.mp4) | [ZIP](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/labs/02-diagnosis.zip) | 两轮都丢第 3、4 报，B 是否收到帧 |
| [03　交换机出口排队](./labs/03-queue.md) | [03:15](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/video/03-queue.mp4) | [ZIP](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/labs/03-queue.zip) | 出口降速后，第二帧排队从 13 ms 变为 122 ms |
| [04　曼彻斯特编解码](./labs/04-line.md) | [03:30](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/video/04-line.mp4) | [ZIP](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/labs/04-line.zip) | 发端和收端的电平约定如何配对 |
| [05　TTL 与乱序重组](./labs/05-ipv4.md) | [03:20](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/video/05-ipv4.mp4) | [ZIP](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/labs/05-ipv4.zip) | TTL 为 1 时，转发和本地接收的区别 |
| [06　追踪 DNS 的五层往返](./labs/06-dns.md) | [04:09](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/video/06-dns.mp4) | [ZIP](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/labs/06-dns.zip) | 已交付、名称不存在、未收到应答的区别 |
| [07　零业务下的 RIP](./labs/07-rip.md) | [03:18](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/video/07-rip.mp4) | [ZIP](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/labs/07-rip.zip) | 缩短周期增加通告数，本次接通后仍用 13 ms 恢复 |
| [08　缺片与禁止分片](./labs/08-loss.md) | [03:18](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/video/08-loss.mp4) | [ZIP](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/labs/08-loss.zip) | 同一份原报在 H2 等到超时，或被 R2 直接丢弃 |
| [09　连接 UDP、IPv4 和 PPP](./labs/09-ppp.md) | [02:53](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/video/09-ppp.mp4) | [ZIP](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/labs/09-ppp.zip) | 改动一位后发生校验失败，找出后续受阻的步骤 |
| [10　从回放提取边界测试](./labs/10-boundary.md) | [03:00](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/video/10-boundary.mp4) | [ZIP](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/labs/10-boundary.zip) | 1999、2000、3999、4000 ms 四个边界点 |
| [11　自定义实验判据与故障排查](./labs/11-studies.md) | [04:04](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/video/11-studies.mp4) | [ZIP](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/labs/11-studies.zip) | 为什么没有交付的时延不能填零，两次查询都交付为什么仍没查到地址 |

## 功能总览的配套材料

[四套入门示例](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/labs/00-starter.zip)　·　[全部字幕](./subtitles)　·　[工作台操作指南](https://github.com/seeleayaka/ComputerNetworkProject/blob/c797684224f748fa8faa43d1c44783f89b2ccba4/docs/python-lab/web-guide.md)

| 从这里看 | 在工作台做什么 | 可以核对的结果 |
| --- | --- | --- |
| 00:00　校园网 | 看直达链路断开、RIP 改道和出口分片 | 原报 13 在 R2 拆为 620、620、300 字节，开启 DF 后同一位置丢弃 |
| 01:16　自己搭网 | 添加设备、接线、设置两条流和通断时间 | 只断开 B 的网线。A 发往 B 的第 3、4 报丢失，C 的 6 报全部收到 |
| 02:02　协议编程 | 单独更换 B 的 UDP 接收程序 | 仍丢两包，帧已经到达 B。到传输层看程序给出的原因 |
| 02:30　五层仪表 | 独立修改 TTL，再沿着一次 DNS 查询看五层 | TTL 为 1 时转发停止。域名查询回到客户端，往返 514 毫秒 |

总览使用 620 B 出口的入门工程。实验 01 从头另搭了 700 B 出口的校园网，实验 08 复用这份工程。核对事件编号时请打开对应的回放。

## 在 NetLab 中复测

- 用「导入工程或回放」打开 `.replay.json`，选「仅导入草稿」即可查看保存的结果。
- 用同一入口打开 `.project.json` 修改、另存并运行工程。程序以本机用户权限执行，先阅读 Python 源码，确认可信后再授权。
- 在「协议库 → 组合实验 → 导入实验」打开 `.experiment.json`。对应的 `.steps.json` 和逐包 CSV 供核对结果。
- 第 11 课需要带「实验方案」的版本。先打开工程，再在「实验方案」导入 `.study.json`。从「全部场景」进入 DNS 故障题。

## 录制与核验

视频来自 Windows 本机工作台的实际操作，使用浏览器自动化控制点击、输入和拖动，剪辑时放大关键区域并缩短等待。普通话旁白由 Windows 自带慧慧女声合成。图表来自仿真事件，回放时间与真实网络时延分别计量。

第 01 至 10 课里的 17 份整网工程和 14 份独立实验均已用集成版重新计算，并与录制结果核对。含总览与前十课复用的文件，25 份工程、26 份回放、16 份独立实验逐份通过网页导入检查。离线目录已在桌面与模拟手机尺寸的 Edge 中试播。

本分支独立保存演示资料。总览与第 01 至 10 课使用 [仿真核心](https://github.com/seeleayaka/ComputerNetworkProject/tree/ecdc7e7fead755591a74116f94dcd68af29906de)、[工作台](https://github.com/seeleayaka/ComputerNetworkProject/tree/ea24058b4bb71053e3f747c617e9b1af33908966) 和 [协议库](https://github.com/seeleayaka/ComputerNetworkProject/tree/8b4d95d4694d788ef6adb81eb378e66849fdd531) 的集成版本。

第 11 课在新版[仿真核心](https://github.com/seeleayaka/ComputerNetworkProject/tree/57e359e7c4aec6bd1cb3db504090c71281bff81b)、[工作台](https://github.com/seeleayaka/ComputerNetworkProject/tree/f5a2907349171a45a282ac37595525697ee3fa46) 和 [协议库](https://github.com/seeleayaka/ComputerNetworkProject/tree/62cd6ac621eaf9d80a2c0bc8ecd4e0fc9d952f13) 的源码集成环境录制。三组 TTL 和 DNS 修复前后共五次运行，可在实验包中用运行编号对照导出报告。另见[实验方案说明](https://github.com/seeleayaka/ComputerNetworkProject/blob/57e359e7c4aec6bd1cb3db504090c71281bff81b/docs/python-lab/studies.md)。
