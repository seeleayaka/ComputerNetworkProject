# 可直接运行程序 · Windows x64

解压整个 ZIP，进入“可直接运行程序”目录。在资源管理器地址栏输入 `powershell` 并回车。保留 `NetworkLab.exe`、`_internal` 和 `examples` 的相对位置。无需另装 Python。要写结果，请使用自己有写权限的目录。

**当前范围**。NetworkLab-Core 提供同网段实验、跨网段装配预检、回放和统计工具。NetworkLab-Integration 仅在集成了前端、协议包和场景后生成。不能把核心联调包当成课程最终交付包。

## 第一次运行

下面两条命令只读取数据。第二条展示双网段的实际端口、掩码和默认网关。把 direct 换成 campus 可检查四台路由器、故障时间和预排的 30 个原报。

```powershell
.\NetworkLab.exe inspect S1 --project examples\learn.json
.\NetworkLab.exe check examples\direct.json
```

工作进程具有本机用户权限。先审核 `programs[].source`，仅对可信程序显式使用 `--trusted-local`。不要执行陌生工程。以下命令都使用新建文件名，重复运行时换个名字。

```powershell
.\NetworkLab.exe run examples\learn.json --trusted-local --output learn-result.json
.\NetworkLab.exe inspect S1 --project examples\learn.json --replay learn-result.json --seq 6
.\NetworkLab.exe report learn-result.json --project examples\learn.json --csv packets.csv
```

第 6 条事件发生在 261 ms，S1 从 p2 学到 B 的 MAC。将序号改为 5 就能查看学习之前的空表。逐包 CSV 共两行数据，A、B 在 318 ms 和 1274 ms 各交付一次。

## 只改交换决策

```powershell
.\NetworkLab.exe run examples\flood.json --trusted-local --output flood-result.json
.\NetworkLab.exe compare learn-result.json flood-result.json
.\NetworkLab.exe inspect C --project examples\learn.json --replay learn-result.json
.\NetworkLab.exe inspect C --project examples\flood.json --replay flood-result.json
```

对照输入只改了交换程序源码。比较命令报告第 6 个事件的 learn 字段出现差异，此处预期退出码为 1。结果相同返回 0，输入错误返回 2。查看 C 的 `cursor.counts`，学习组共收到 1 帧，泛洪组收到 4 帧。多出的 1 帧 ARP 应答和 2 帧 IPv4 数据被目的 MAC 过滤。两组的上层交付相同。

## 本机服务

- `.\NetworkLab.exe serve` 只提供 D1 固定样例。`.\NetworkLab.exe serve --trusted-local` 启用同网段工作进程。仅监听 `http://127.0.0.1:8792/`，按 Ctrl+C 结束。核心联调包根地址只显示健康状态。
- 仅在集成联调包中，审核协议包后可运行 `.\NetworkLab.exe serve --trusted-local --stack protocols`。同一标志也可用于 `run examples\direct.json`。缺包会明确报错，不能以同网段测试代替跨网段验收。
- 服务从 `NetworkLab.exe` 旁的 `scenarios` 目录读取供工作台选择的场景。用浏览器打开 `http://127.0.0.1:8792/api/v1/scenarios` 可查看列表。未安装时列表为空。只将供页面读取的工程放入该目录，个人草稿和结果另存。
- 如果端口已被占用，请先核对已有服务。任何模式下都不要把执行服务转发到校园网或公网。
