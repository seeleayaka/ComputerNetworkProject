# 网络实验平台 D2 · Windows x64 联调版

将整个 ZIP 解压到一个新目录。在资源管理器中进入含 `NetworkLab-D2.exe` 的文件夹，在地址栏输入 `powershell` 并回车。请保留同级 `_internal` 目录。无需另装 Python。

本版用于验证单机同网段交换。页面与正式路由栈仍在开发。工作进程具有当前账户权限。先检查工程的 `programs[].source`，仅在确信程序可信时加 `--trusted-local`。不要运行陌生人提供的源码。

## 先看设备，再运行

```powershell
.\NetworkLab-D2.exe inspect switch
.\NetworkLab-D2.exe inspect S1 --project examples\learn.json
.\NetworkLab-D2.exe run examples\learn.json --trusted-local --output learn-result.json
.\NetworkLab-D2.exe inspect S1 --project examples\learn.json --replay learn-result.json --seq 6
```

第二条命令列出 S1 各口所连的设备和桥接程序版本。最后一条查看第 6 个事件处理完时的 MAC 表。虚拟时间为 261 ms，B 的 MAC 记录在 p2。把 6 换成 5，可检查刚收帧时尚为空的表。输出文件采用新建方式，重复实验请换用新文件名。

## 只换交换机程序

```powershell
.\NetworkLab-D2.exe run examples\flood.json --trusted-local --output flood-result.json
.\NetworkLab-D2.exe inspect C --project examples\learn.json --replay learn-result.json
.\NetworkLab-D2.exe inspect C --project examples\flood.json --replay flood-result.json
```

两份工程仅交换程序源码不同。学习组中 C 只收到 1 份 ARP 广播，泛洪组共收到 4 帧，其中额外的 1 份 ARP 应答和 2 份 IPv4 数据帧在 C 被 MAC 过滤。查看 `cursor.counts.RX` 和 `cursor.counts.DROP`。两轮目的主机均分别在 318、1274 ms 交付一次，C 没有交付。运行结果 JSON 的 `payload.events` 包含每条记录，`payload.metrics.packets` 包含逐包路径和时间。

`check` 仅核对 D1 样例。`serve` 默认仅回放固定样例。开发联调使用 `serve --trusted-local`，仅监听本机 `127.0.0.1:8792`，按 Ctrl+C 结束。本包不含新网页，打开根地址只会看到服务状态。
