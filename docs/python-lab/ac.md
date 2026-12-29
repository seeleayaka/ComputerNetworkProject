# A+C 联调记录与复现

2026-12-29 · Windows x64 · CPython 3.12.16 · 工程及消息 v1

A 的内核和 C 的设备程序已经在独立目录运行。A 的 `0e18c89` 修正丢包路径，`e39ee96` 增加分片接收统计，`011942e` 修正断链显示、丢片配对和冷 ARP 追踪。C 从 `549d12b` 继续开发，在 `b9ca881` 提供可脱离拓扑使用的标准库。完整协议栈配 A `4ddfa82` 已通过[25 组实测](module-tests.md)。两条分支保持独立。这里记录了 A 的联调结果，页面、答辩录屏和 E 的独立验收另行复核。

## 从 Git 提交复测

在 A 的 Git 工作区按[源码说明](source.md)准备 Python 环境。下列命令只读取本地已有的提交和远端跟踪引用，不拉取代码或切换分支。工作区未提交的改动不会进入组合源码。默认列出版本和缺件。先核对完整提交号，再用 `--prepare` 单独导出以供审阅。

```powershell
$py = ".\.venv\Scripts\python.exe"
& $py -m netsim.integration
& $py -m netsim.integration --core 4ddfa82 --protocols b9ca881 --prepare
```

审阅两个提交的程序、场景和测试脚本后，在本地使用相同的提交号执行。复测更新版时，替换为本次已审阅的两个提交号。以下两条命令任选一条。第二条包含第一条的步骤，在 Windows x64 上另行构建压缩包、解压、用其中的程序重跑所有对照，逐组核对工程与完整回放内容，允许外层运行号不同。

```powershell
& $py -m netsim.integration --core 4ddfa82 --protocols b9ca881 --verify --trusted-local
& $py -m netsim.integration --core 4ddfa82 --protocols b9ca881 --package --trusted-local
```

每次导出在 `build/integration-*/` 新建目录。`manifest.json` 记录参与的分支版本、已通过的步骤、每组计数和压缩包相对路径。失败时保留失败阶段，不能以已有压缩包判断成功。`src/` 存选定源码，`source-results/` 和 `source-roles/` 存标准对照和新增角色对照的工程、回放和逐包 CSV，打包模式另有 `unpacked/`、`exe-results/` 和 `exe-roles/`。运行脚本具有当前用户权限。

默认仅检查 A+C。加 `--with-studio --studio origin/lab/studio` 要求纳入 B，缺少入口就停止。审阅前端脚本和依赖后，复测模式会按 `studio/package-lock.json` 从本机 npm 缓存离线安装依赖（如有锁文件），在 `studio` 下执行 `npm test`、`npm run build` 并检查 `dist/index.html`。B `aa99946` 的旧回放验证通过，完整库工程还需按[工作台复测步骤](studio.md)接入。构建成功仍需在浏览器验证从空白搭网、改程序、回退和重开。

当前 `--with-studio` 还会在 `--verify` 或 `--package` 的最后调用 A 工具目录中的[回放复核脚本](../../tests/core/recheck_studio.mjs)，用本轮 B 的模块读取已核对的 25 组结果并执行 4 项专项检查。需使用包含 `programmable` 的 C 版本。看 `manifest.json` 中各项状态即可定位失败阶段。

- `recordingsStatus=verified` 表示已核对工程、回放及计数。即使前端复核失败，这些记录仍可用于[快速复测](studio.md)。
- `studioReplay` 单列回放、专项检查的通过数和失败项。有失败时命令以非零状态退出，总状态为 `failed`。已经生成的 ZIP 仅用于复现。
- `browserStatus=not-run` 表示此命令未操作浏览器。自动检查通过后仍需在实际网页完成交互和离线启动检查。

## 双网段的物理参数对照

用 A `9d20a4a`、C `549d12b` 的 `scenarios/direct.project.json`，从 PC-A 向 PC-B 发送一份 1500 B 的 IP 数据报，每次从原始工程重开，保留冷 ARP。下表为源码实测，时间从 SEND 到 DELIVER。

| 相对原始工程只改一处 | 交付耗时 | 可从回放核对的现象 |
| --- | ---: | --- |
| 基准，1000 kbit/s、单程 50 ms、出口 MTU 1500 B | 660 ms | 第一条线传过两个 64 B 的 ARP 帧和一个 1518 B 的数据帧，分别占用 1、1、13 ms |
| `PC-A-S1.rateKbps` 改成 100 | 779 ms | 占用时间改为 6、6、122 ms，合计多 119 ms |
| `PC-A-S1.delayMs` 改成 80 | 750 ms | 三次经过该链路，各多 30 ms，合计多 90 ms |
| R1 的 `lan2.mtu` 改成 620 B | 655 ms | 生成三个 IP 片，长度 620、620、300 B，经 S2 转发后在 PC-B 重组，原报只交付一次 |

本次分片组快 5 ms，原因可以从最后两段以太网的发帧时间复算。未分片时 1518 B 的帧在两条链路上各占 13 ms。分片后，R1 于 784、790、796 ms 依次开始发送，S2 在 840、846、852 ms 开始转发，最后一片在 905 ms 到达。S2 收齐第一片就能开始转发，后续各片仍在第一条线上传输或传播。该现象取决于本轮时延、速率、逐帧向上取整和排队条件。

## 从联合源码或解压包手动复跑

Windows 版解压后按[可运行版说明](portable.md)执行三轮对照。使用源码时，先按[开发环境](source.md)安装依赖。需要 A 的 `netsim/`、`contracts/` 和 C 的 `protocols/`、`scenarios/` 同级，测试分别在 `tests/core/` 和 `tests/protocols/`。只对已审阅的本地工程和协议包启用执行。

```powershell
$py = ".\.venv\Scripts\python.exe"
& $py -m pytest -q tests/core tests/protocols
$inputFile = "scenarios/campus.project.json"
& $py -m netsim check $inputFile
& $py -m netsim run $inputFile --trusted-local --stack protocols --output first-campus.json
$r = & $py -m netsim report first-campus.json --project $inputFile --link R1-R4 --route R1 192.168.20.0/24 --csv first-campus.csv | ConvertFrom-Json
$r.windows
$r.losses | ConvertTo-Json -Depth 4
$r.fragmentRx | Select-Object -First 1 | ConvertTo-Json -Depth 6
```

示例结果文件名只可新建，再测时换名。主线 ID 取自本次输入。C 的标准工程用 `R1-R4`，A 的接口样例用 `L14`。不要混用两份工程和回放。切回标准组后使用 `& $py -m netsim compare first-campus.json second-campus.json`，两次应得到相同的 payload，外层 runId 可以不同。

在解压后的“源程序”目录，确认已审核的协议与 5 份工程均为本次版本后，可用 C 的脚本分别驱动源码和同级的独立程序。每次指定新的输出目录，每组保留工程副本、完整回放和汇总 CSV。任一命令失败时先检查错误，避免使用部分输出作结论。

```powershell
& $py -m tests.protocols.recheck --trusted-local --out ..\source-results
& $py -m tests.protocols.recheck --trusted-local --exe ..\可直接运行程序\NetworkLab.exe --out ..\exe-results
& $py -m netsim compare ..\source-results\campus.json ..\exe-results\campus.json
```

## 校园网对照

从 `scenarios/campus.project.json` 分别另存副本，一轮只改一项。分片数按新生成的 IP 片计，交付数和丢失数按原报计。

| 本轮只改变的条件 | 发送 | 交付 | 丢失 | 生成片数 | 核对点 |
| --- | ---: | ---: | ---: | ---: | --- |
| 标准组 | 30 | 28 | 2 | 30 | 改道期间两份到达 R1 时无路由 |
| R1 拒收备用通告，直接使用 campus-reject | 30 | 18 | 12 | 0 | 断链期间没有经 R2 的业务，恢复后又能交付 |
| 仅将 R2 的 ppp23 出口 MTU 改为 1500 | 30 | 28 | 2 | 0 | 仍能绕行，完整报文经过 R2 |
| 仅将 flows[0].df 设为 true | 30 | 18 | 12 | 0 | 2 份无路由，10 份超过出口 MTU，收到 ICMP 3/4 |
| 只注入一次丢片 | 30 | 27 | 3 | 30 | 目的端另有 1 份重组超时 |

标准组在 5000 ms 断开主链路，R1 从 2 变为 16，在 6053 ms 安装备选路由，通告度量 3 加 1 得 4。11000 ms 接通，11053 ms 回到度量 2。按发包时段统计，三个时段分别交付 10/10、10/12、8/8。第 11 和 12 份原报在 5376 和 5876 ms 走到 R1 后丢弃，路径为 PC-A → S1 → R1。LOST 在整轮 17250 ms 结算，不能拿结算时刻代替实际丢弃时刻。

**缺片复算**。从本轮选取第一份成功绕行且分片的原报。本次为第 13 份，6250 ms 从 PC-A 发出，经 S1、R1、R2、R3、R4、S2，在 6750 ms 交付 PC-B。R2 的出口 MTU 为 620 B，扣去 20 B 首部后，非末片最多承载 600 B。三片总长为 620、620、300 B，偏移为 0、75、150，MF 为 1、1、0。每份首部含校验字段的 16 位反码和均为 0xFFFF。

在本次输入的 settings 中增加以下 dropOnce 对象。若更改过流量或时序，请从自己的回放重取 flowId 和 ordinal。

```json
{"dropOnce":{"flowId":"data","ordinal":13,"nodeId":"R2","portId":"ppp23","fragmentIndex":2}}
```

标准组第 439、440、441 条事件为 PC-B 收片，442 重组，443 交付。缺片组在第 412 条事件注入丢片，PC-B 于 6726 和 6740 ms 收到首片和末片，仍缺 [600,1200) 的 600 B。7726 ms 出现重组超时。对比某一片时先按 traceId 筛选，等待期间其他原报可以先完成。事件号仅对应这次输入和版本。

## 直连与交换

- `direct.project.json` 用 /24 时 PC-A 查询 192.168.10.1，R1 将 TTL 从 64 减至 63，首部校验和从 D5AB 变为 D6AB。1500 B 原报在 250 ms 发出，910 ms 到达。仅把 PC-A 的 bits 改为 16 时查询 192.168.20.10，ARP 等待超时。另从原始输入仅将 ttl 改为 1，R1 生成且 PC-A 收到 ICMP 11/0。
- `lan3.project.json` 与 `lan3-flood.project.json` 只切换 S1 的交换程序绑定。只追踪第二份业务的 IPv4 单播，标准组由 p2 发出，泛洪组由 p2 和 p3 发出。第三台主机收到的副本被 MAC 过滤，两组都只向 B 交付这份原报一次。

## 开发组内部复核

C 的 `cd24114` 加入两项跨模块复核，设备实现和标准场景与 `d49ed34` 相同。在包含该提交的联合源码目录运行 `& $py -m tests.protocols.review_core --trusted-local`。flight 核对断链立即清空旧代在途帧，pairing 核对缺片回放不能与标准工程混配，两项均应为 True。另一组补测在 direct 中只把 R1 的 lan2 出口改为 620 B。冷 ARP 应保留分片的原报归属，单独指定丢弃第 1、2、3 片均应命中，ARP 请求不计入片序。

本机使用 `serve --trusted-local --stack protocols`。通过 `GET /api/v1/scenarios` 列出五份标准工程，用户选择后读取 url，审阅源码并主动运行。按[消息约定](wire.md)重放，用 [report](integration.md) 对照任意游标。新工作台仍需验证空画布、手工改线、版本绑定、编辑重跑、回退和重开。正式交付还需在独立 Windows 环境断网验证。
