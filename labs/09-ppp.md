# 实验 9　组合三层协议，改坏一帧再接回上游输出

[查看视频（02:53）](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/video/09-ppp.mp4)　·　[配套实验包](https://github.com/seeleayaka/ComputerNetworkProject/raw/refs/heads/lab/demo-videos/labs/09-ppp.zip)

00:00 连接三个协议　·　01:21 找到最早失败的一步　·　02:03 重新引用上游输出

这是一条只使用协议回调的六步实验。在不创建主机和链路的情况下，把 UDP、IPv4 和 PPP 串起来，再人为改变解码器读到的一位，观察后续程序还能不能运行。

## 先跑通六步

在「协议库 → 组合实验 → 选择模板」选「UDP 经 IPv4 和 PPP 往返编解码」。审阅并运行。也可以导入包中的 `A-normal.experiment.json`。

| 步骤 | 使用什么输入 | 预期输出 |
| --- | --- | --- |
| 1　sendUDP | 10 B 载荷，端口 12001 → 5300 | 18 B UDP 数据报 |
| 2　sendIP | 从第 1 步取 raw，由同一份内容算 IP 总长 | 38 B IPv4 数据报 |
| 3　frame1 | 取第 2 步 packets 的第 0 项 | 48 B PPP 帧 |
| 4　decode1 | 引用 frame1.raw | accept，解出 38 B |
| 5　receive1 | 拆出 IPv4 首部和载荷 | deliver，交回 18 B |
| 6　receiveUDP | 从 receive1 取 payload | accept，交回最初的 10 B |

展开第 3 步的「编码结果」。本例使用首尾的 `7e` 作为帧边界。原载荷中的 `7d 7e` 在这里变为 `7d 5d 7d 5e`。接收端解码后能还原原始字节。

## 在模拟输入上制造一次校验失败

点第 4 步，在带有 JSON 标记的 raw 输入中，用下面这一整行替换引用对象，保留两端英文双引号。这里使用录制时生成的模拟帧，原始载荷里的 `4e 65 74` 改为 `4f 65 74`，帧尾校验值维持原样。

```json
"7eff03002145000026000100004011f757c0a8010ac0a801142ee114b4001295354f65744c6162007d5d7d5effc6e57e"
```

运行 `B-error`。第 4 步返回 `drop`，原因为「PPP 首部或 FCS 错误」。由于没有修改帧首部，校验失败与刚才改动的载荷一致。第 5 步缺少 `decode1.payload`，第 6 步缺少 `receive1.payload`，这两步都显示受阻。它们没有各自执行一次丢弃。

## 把输入重新接回上游

1. 回到第 4 步，点击 raw 右侧的「引用」。上游步骤选第 3 步 `frame1`，输出字段选 `raw`，点「写入引用」。
2. 确认输入中出现 `{"$from":"frame1","field":"raw"}`。此时实验配置已恢复到 A 轮。
3. 在第 1 步将 `dst_port` 设为 8888，再运行 `C-port8888`。第 6 步应当实际收到端口 8888 和相同的 10 B 载荷。原来的预期端口仍是 5300，界面会列出这个字段差异。

## 继续试一轮

恢复第 1 步的端口，把原始载荷中靠近末尾的 `7d 7e` 换成两个普通字节。展开第 3 步完整输出，重新统计发生转义的位置。校验字段也可能变化，应以实际帧为准。

## 同层步骤实测

- `A-normal`　send → send → send → accept → deliver → accept
- `B-error`　send → send → send → drop → 受阻 → 受阻
- `C-port8888`　send → send → send → accept → deliver → accept

## 在自己的电脑上复测

在「协议库 → 组合实验 → 导入实验」选择 `.experiment.json`。配套的 `.steps.json` 是本次计算的原始步骤结果，供查阅。若保留原来的预期，改变条件后出现差异可用来定位行为变化。

Python 以本机账号的权限执行。重新计算前先阅读源码，确认可信后再运行。所有时间都是仿真时间，录制中放大了操作区域，省略了重复操作和部分等待。
