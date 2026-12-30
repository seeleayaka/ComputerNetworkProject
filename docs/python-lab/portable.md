# 可直接运行程序 · Windows x64

选择“全部场景”可打开故障排查练习。要自己设计判据，打开或搭建工程后选择顶部“实验 → 对比参数”。完整用法和示例见包内 `源程序/docs/python-lab/studies.md`。

**完整初版的使用者**请先看同一交付包中的 `源程序/docs/python-lab/handoff.md`，从一个工作台完成操作并反馈问题。以下分版本命令主要供开发复测。

解压整个 ZIP，进入“可直接运行程序”目录。保留 `NetworkLab.exe`、`_internal`、`examples` 和随包场景的相对位置。无需另装 Python。要写结果，请使用自己有写权限的目录。

## 五层实验怎么开始

1. 在顶栏选择“实验 → 测试单层协议”，再选一层和一个协议。审阅实验源码并确认信任，再点“运行测试”。查看本端输入、实际传递的报文和对端输出。需要检查中间调用时点“编辑步骤”。要自己编写协议，使用“协议库 → 新建协议”，示例见 `源程序/docs/python-lab/extensions.md`。
2. 在“设备”中选择一台 PC、交换机或路由器，打开“本机协议”。选择本机继承、某个 Python 版本或关闭一个角色，点“应用到本机”。同一程序可供不同设备使用。逐端核对发送、接收和转发，实验设置会随工程保存。
3. 新工程、内置场景和故障挑战默认开启完整记录。运行后回到“分层仪表”，筛选层次、观察设备和跟踪业务。沿时间轴核对同一笔业务在不同设备上的处理。若旧工程缺少记录，在“时序”开启完整记录后重跑。改变筛选范围只影响显示，关闭角色会改变运行结果。

物理层可试 `a5` 编为 `9966` 再还原。网络层把 TTL 从 3 改成 1，检查路由器是否停止转发。应用层把 DNS 应答地址改为 null，观察收到名称不存在的应答。资料见 `源程序/docs/python-lab/five-layers.md`。

**带网页的集成包**可以双击 `NetworkLab.exe`。确认信任本机协议包后输入 `Y` 并回车，直接回车则退出。服务就绪后自动打开 [本机工作台](http://127.0.0.1:8792/)，也可以复制窗口显示的地址。启动时不执行工程。逐一审阅程序后再在网页内确认运行。保留控制台窗口，完成后按 Ctrl+C 停止服务。如有端口占用提示，请先确认占用者，程序不会跳转到已有服务。

**选择版本**　教学包解压后的 `NetworkLab-Integration` 目录包含工作台网页、标准协议库和实验场景。若看到“先读我.md”，建议从其中的改道实验开始。单独构建的 NetworkLab-Core 提供同网段实验、跨网段装配预检、回放和统计工具。NetworkLab-Protocols 还提供标准协议和场景，可用命令行或 WebSocket 运行校园网。

## 命令行检查

第二轮集成包还可从“可直接运行程序”目录独立验证协议组合。审阅程序后运行 `.\NetworkLab.exe experiment examples/experiments/arp.experiment.json --trusted-local`。含标准库的版本可运行 `.\NetworkLab.exe experiment examples/experiments/fragments.experiment.json --library scenarios/standard.library.json --trusted-local`。查看 `源程序/contracts/v1/experiments/README.md` 了解步骤引用和改动后的对照。

在资源管理器地址栏输入 `powershell` 并回车。所有版本均可使用以下命令。

下面两条命令只读取数据。第二条展示双网段的实际端口、掩码和默认网关。把 direct 换成 campus 可检查四台路由器、故障时间和预排的 30 个原报。

```powershell
.\NetworkLab.exe inspect S1 --project examples\learn.json
.\NetworkLab.exe check examples\direct.json
```

工作进程具有本机用户权限。先审核工程和独立库的 `programs[].source`，以及工程内嵌的 `protocols.programs[].source`，仅对可信程序显式使用 `--trusted-local`。不要执行陌生工程。以下命令都使用新建文件名，重复运行时换个名字。

```powershell
.\NetworkLab.exe run examples\learn.json --trusted-local --output learn-result.json
.\NetworkLab.exe inspect S1 --project examples\learn.json --replay learn-result.json --seq 6
.\NetworkLab.exe report learn-result.json --project examples\learn.json --csv packets.csv
```

第 6 条事件发生在 261 ms，S1 从 p2 学到 B 的 MAC。将序号改为 5 就能查看学习之前的空表。逐包 CSV 共两行数据，A、B 在 318 ms 和 1274 ms 各交付一次。

## 从独立协议实验到整网

含完整协议库的版本先读 `scenarios/standard.library.json`，它与五报工程内嵌的程序相同。审阅后可先单独试运行，再运行五报实验，预期结果见 `源程序/docs/python-lab/module-tests.md`。以下命令在“可直接运行程序”中执行。

```powershell
.\NetworkLab.exe protocol --library scenarios/standard.library.json --test examples/protocols/request.case.json --trusted-local
.\NetworkLab.exe run scenarios/programmable.project.json --stack protocols --trusted-local --output five.json
.\NetworkLab.exe report five.json --project scenarios/programmable.project.json --csv five.csv
```

预期 3 报成功、2 报分别触发 TTL 耗尽和 DF 超限，共生成 3 片。源码版执行同样命令时将程序名换为 `python -m netsim`，将 `examples/protocols` 换为 `contracts/v1/protocols`。

下面使用带标准协议和场景的版本。先单独调用 Python 应答程序，再把同一份库装入两主机工程。两轮只改变应答方的程序选择。

```powershell
$lab = "examples/protocols"
foreach ($name in "arp", "quiet") {
    .\NetworkLab.exe protocol --library "$lab/$name.library.json" --test "$lab/request.case.json" --trusted-local
    if ($LASTEXITCODE -ne 0) { throw "独立回调失败" }
    .\NetworkLab.exe run "$lab/two-host.project.json" --library "$lab/$name.library.json" --trusted-local --stack protocols --output "$name.run.json"
    if ($LASTEXITCODE -ne 0) { throw "整网运行失败" }
}
.\NetworkLab.exe compare arp.run.json quiet.run.json
```

普通应答返回 reply，154 ms 交付。静默应答返回 ignore，1500 ms 地址解析超时。比较命令应在第 7 个事件首次发现动作不同，返回码为 1。

## 只改交换决策

```powershell
.\NetworkLab.exe run examples\flood.json --trusted-local --output flood-result.json
.\NetworkLab.exe compare learn-result.json flood-result.json
.\NetworkLab.exe inspect C --project examples\learn.json --replay learn-result.json
.\NetworkLab.exe inspect C --project examples\flood.json --replay flood-result.json
```

对照输入只改了交换程序源码。比较命令报告第 6 个事件的 learn 字段出现差异，此处预期退出码为 1。结果相同返回 0，输入错误返回 2。查看 C 的 `cursor.counts`，学习组共收到 1 帧，泛洪组收到 4 帧。多出的 1 帧 ARP 应答和 2 帧 IPv4 数据被目的 MAC 过滤。两组的上层交付相同。

## 运行真实校园网和拒收对照

适用于含有 `scenarios` 和 `_internal/protocols` 的版本。先审核该目录中的设备程序及工程中的 Python 源码。每次运行都新建输出文件。把下面的命令作为一组执行，会为本次实验创建独立目录。

```powershell
$dir = New-Item -ItemType Directory -Name ("replay-" + (Get-Date -Format yyyyMMdd-HHmmss-fff))
foreach ($name in "campus","campus-reject","campus-again") {
    $project = "scenarios/" + $name.Replace("-again","") + ".project.json"
    .\NetworkLab.exe run $project --trusted-local --stack protocols --output "$dir/$name.json"
    if ($LASTEXITCODE -ne 0) { throw "本轮仿真失败" }
    $r = .\NetworkLab.exe report "$dir/$name.json" --project $project --link R1-R4 --route R1 192.168.20.0/24 --csv "$dir/$name.csv" | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0) { throw "读取回放失败" }
    $r.metrics | Select-Object sent,delivered,lost,fragments
    $r.windows | Format-Table startMs,up,sent,delivered,lost,routeDelayMs
}
.\NetworkLab.exe compare "$dir/campus.json" "$dir/campus-again.json"
```

在随附的标准场景中，首尾两轮均交付 28/30，比较结果 equal 为 true。中间一轮只换 R1 的 RIP 程序绑定，交付 18/30。可打开输出目录查看每个原报的 CSV 行，或在命令行查看 `$r.losses` 和 `$r.fragmentRx`。具体时刻、改参方法和复算说明见源程序的 `docs/python-lab/ac.md`。

## 本机服务

- `.\NetworkLab.exe serve` 只提供 D1 固定样例。`.\NetworkLab.exe serve --trusted-local` 启用同网段工作进程。仅监听本机，默认地址为 `http://127.0.0.1:8792/`，按 Ctrl+C 结束。核心联调包根地址只显示健康状态。
- 在协议联调包或集成联调包中，审核协议包后可运行 `.\NetworkLab.exe serve --trusted-local --stack protocols`。同一标志也可用于 `run scenarios\direct.project.json`。缺包会明确报错。只有含工作台的版本才在根地址显示网页。
- 若 8792 已有工作台，保留原窗口。在新版集成包目录运行 `.\NetworkLab.exe serve --trusted-local --stack protocols --port 8793`，手动打开 [第二个工作台](http://127.0.0.1:8793/)。可选端口范围为 1024 至 65535。两个端口的会话和浏览器本地保存内容彼此独立，迁移工程或回放时先导出再导入。不要把启动命令中的地址改为公网地址。
- 服务从 `NetworkLab.exe` 旁的 `scenarios` 目录读取供工作台选择的场景。用浏览器打开 `http://127.0.0.1:8792/api/v1/scenarios` 可查看列表。未安装时列表为空。只将供页面读取的工程放入该目录，个人草稿和结果另存。
- 如果端口已被占用，请先核对已有服务。任何模式下都不要把执行服务转发到校园网或公网。
