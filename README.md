# NetLab 计算机网络实验

[播放或下载功能总览（普通话，3 分 25 秒）](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/video/00-overview.mp4)　·　[四套入门实验](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/labs/00-starter.zip)　·　[中文字幕](./subtitles/00-overview.srt)

手机上可横屏观看。若预览页没有播放器，点文件页的下载按钮，用本机播放器打开。视频已嵌入中文字幕，MP4 内也写入了章节。

## 跟做实验

点击实验名称可直接阅读步骤和预期结果。每个压缩包都可以单独用。

| 实验与操作卡 | 普通话视频 | 配套资料 | 观察重点 |
| --- | --- | --- | --- |
| [01　从空白搭建校园网](./labs/01-campus.md) | [06:07](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/video/01-campus.mp4) | [下载 ZIP](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/labs/01-campus.zip) | 给 8 台设备接线。比较两种 MTU 下的改道、分片与重组。 |
| [02　丢了同样的两包，怎样找出故障位置](./labs/02-diagnosis.md) | [03:47](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/video/02-diagnosis.mp4) | [下载 ZIP](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/labs/02-diagnosis.zip) | 断开网线或改写 B 的 UDP 接收程序。逐包查出故障位置。 |
| [03　两台主机争用同一出口，第二帧要等多久](./labs/03-queue.md) | [03:15](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/video/03-queue.mp4) | [下载 ZIP](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/labs/03-queue.zip) | 两帧同时到达。手算并核对排队、发送和传播各占多久。 |
| [04　从一个字节的波形查到两台主机的编码不匹配](./labs/04-line.md) | [03:30](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/video/04-line.mp4) | [下载 ZIP](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/labs/04-line.zip) | 看一个字节如何变成电平，再给接收端配上匹配的解码器。 |
| [05　只运行 IPv4，找出转发边界与重组条件](./labs/05-ipv4.md) | [03:20](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/video/05-ipv4.mp4) | [下载 ZIP](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/labs/05-ipv4.zip) | 不接设备，单独验证一次路由转发和乱序分片的重组。 |
| [06　请求已经交付，为什么客户端还没拿到地址](./labs/06-dns.md) | [04:09](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/video/06-dns.mp4) | [下载 ZIP](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/labs/06-dns.zip) | 追踪同一份 DNS 应答。区分查到地址、名称不存在与回程中断。 |
| [07　没有业务包时，路由器怎样学习和恢复路由](./labs/07-rip.md) | [03:18](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/video/07-rip.mp4) | [下载 ZIP](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/labs/07-rip.zip) | 业务流为零。核对两种周期下的通告、断线和恢复时刻。 |
| [08　从同一份校园网工程区分缺片超时与禁止分片](./labs/08-loss.md) | [03:18](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/video/08-loss.mp4) | [下载 ZIP](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/labs/08-loss.zip) | 复用第一课的校园网，比较单次丢片、重组超时和 ICMP 差错通知。 |
| [09　组合三层协议，改坏一帧再接回上游输出](./labs/09-ppp.md) | [02:53](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/video/09-ppp.mp4) | [下载 ZIP](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/labs/09-ppp.zip) | 手动连接上游输出，观察 PPP 帧转义和校验失败后受阻的步骤。 |
| [10　把一次 UDP 拒收提取成可复用的边界测试](./labs/10-boundary.md) | [03:00](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/video/10-boundary.mp4) | [下载 ZIP](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/labs/10-boundary.zip) | 从第 2 课的回放提取一次调用，独立测试四个时间边界。 |

## 功能总览的章节

| 从这里看 | 在工作台做什么 | 可以核对的结果 |
| --- | --- | --- |
| 00:00　校园网 | 看直达链路断开、RIP 改道和出口分片 | 原报 13 在 R2 拆为 620、620、300 字节，开启 DF 后同一位置丢弃 |
| 01:16　自己搭网 | 添加设备、接线、设置两条流和通断时间 | 只断开 B 的网线。A 发往 B 的第 3、4 报丢失，C 的 6 报全部收到 |
| 02:02　协议编程 | 单独更换 B 的 UDP 接收程序 | 仍丢两包，帧已经到达 B。到传输层看程序给出的原因 |
| 02:30　五层仪表 | 独立修改 TTL，再沿着一次 DNS 查询看五层 | TTL 为 1 时转发停止。域名查询回到客户端，往返 514 毫秒 |

## 跟着视频做

先完整解压实验包，阅读里面的「从这里开始」。配套数据需要使用 Windows 版 NetLab 实验平台。手册可在[开发仓库](https://github.com/seeleayaka/ComputerNetworkProject/blob/c797684224f748fa8faa43d1c44783f89b2ccba4/docs/python-lab/web-guide.md)查看。

- **只看已有结果**　打开「导入工程或回放」，选择 `.replay.json`，点「仅导入草稿」，再播放或跳到终点。
- **自己改一项再算**　打开 `.project.json`，另存工程。读过并信任其中的 Python 程序后，确认运行。代码在本机以当前用户权限执行。
- **只研究一层**　在「协议库 → 组合实验」里导入 `.experiment.json`。查看每一步的输入、输出及预期差异。

本分支保存演示材料。画面来自本机 Windows 集成版的实际网页操作，剪辑时放大了关键区域并压缩了等待时间。仪表使用已算出的仿真事件，视频时长、仿真时间与真实网络时延分别计量。普通话讲解由 Windows 自带语音合成。
