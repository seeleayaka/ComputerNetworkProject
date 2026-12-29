# NetLab 网络实验台

一个浏览器页面完成搭网、Python 协议编程、独立试运行、整网回放与实验对照。只有审阅信任后主动点击“试运行”或“运行”才会执行 Python。程序具有本机账户权限，请只运行已核对的本地源码。

## 从空画布试验 ARP

1. 在右上角点“协议库”，左侧选“ARP 示例库”。也可导入 `contracts/v1/protocols/arp.library.json`。选“发起端”，查看 `on_resolve` 的参数、动作和返回值。单独导出协议库不包含设备、地址规划、业务流或回放。
2. 连接本机服务，审阅源码后点“试运行”。默认下一跳返回 `request`。把 `target_ip` 改为与 `local_ip` 相同，再试得到 `skip`。独立试运行不会发送物理帧或替换整网回放。
3. 点“复制编辑”写 Python。保存会创建新 ID 和版本，可取消勾选“保存后用于…”留作备选。取消时可继续编辑或放弃草稿。源码、角色或绑定改变后须重新审阅。可直接载入标准库，或只为所选角色启用只读模板的副本。
4. 点“换用拓扑 → 两主机直连”。确认信任后点左下角“运行”。在“协议决策”输入事件序号 7，查看 H2 的应答。跳到终点可见 3 帧发出、3 帧收到、1 份交付。固定基线。
5. 返回协议库选“应答端”，仅将角色版本换成 `quiet-v1`，重新审阅和运行。第 7 条决策改为 `ignore`。在“实验对比”核对输入只改变应答版本。选择“标准处理”会省略该字段，选择“关闭应答”则写入 `null`。
6. 通过“换用拓扑”复用当前库。打开“全部场景”会载入另一份完整工程。全局交换转发和 RIP 接收程序优先于单机版本，切回“沿用设备绑定”即可恢复原有绑定。无旧绑定时，先从属性栏补选兼容程序。

只看实测记录时，在“协议库”左侧选“正常应答”或“静默应答”。页面直接停在第 7 条事件。离线也可查看这两份记录、修改程序、保存工程或导出库。

[独立回调](evidence/lab-request.png) · [源码审阅](evidence/lab-review.png) · [静默决策](evidence/lab-quiet.png) · [整轮对比](evidence/lab-compare.png)

## 全协议校园网

选择“全部场景 → 全协议校园网”，核对 9 份程序和 16 个角色。运行后看“逐包记录”中的 `normal`、`ttl`、`split`、`df`、`restored`。在本轮事件记录中选择协议决策可查看当时的版本、理由和返回字段。交换机和 RIP 接收沿用 `SWITCH` 和 `RIP_RX`。点路由表中的前缀可查看截至当前事件的度量变化。

“协议详情”按实际事件显示下一跳、ARP 等待、MAC 表变化、帧时序、PPP 转义、IP 首部与分片、ICMP 回送路径。原报交付时延由交付时刻减去发送时刻计算。未交付的报文没有时延点，丢帧、局部丢弃和最终判失分别记录。

## 查看校园网故障切换

打开实验台时画布为空。点左侧“校园网故障切换”，或在空画布点“查看校园网故障回放”，即可查看随包记录。窄屏点左上角侧栏按钮展开实验列表。五个对照实验都能离线播放，无需启动服务或信任程序。

- 在播放键右侧输入 `3.000`，按回车，再点 R1。“设备详情”同时显示接口、最近的设备事件和当前路由表。
- 点时间轴“IPv4 分片”，或输入 `6.524`。拓扑上会出现三个带序号的信封。下方“数据报”可查载荷、总长、片偏移和 MF。点第二段载荷块，直接进入分片事件的第二片首部。
- 点“事件记录”按设备、原报或事件类型筛选。点右上角“收起详情”按钮，可扩大拓扑。需要更改设备时双击设备或点右上角“查看属性”。
- 点图钉固定当前轮，再从左侧切换到“丢失第二片”，打开“实验对比”。两轮先按业务流和原报序号配对，默认定位到结果、片数、原因或路径有变化的第一份原报。

[查看分片](evidence/campus-fragments.png) · [查看 R1](evidence/campus-device.png) · [窄屏工作台](evidence/campus-compact.png)

## 打开工作台

**已解压的 Windows x64 联调包**　在“可直接运行程序”目录打开 PowerShell，保留 `NetworkLab.exe`、`_internal` 和 `scenarios` 的相对位置。

```powershell
.\NetworkLab.exe serve --trusted-local --stack protocols
```

打开 [本机工作台](http://127.0.0.1:8792/)，左下角应显示“本机已连接”。确认工程来源后选择“全部场景 → 本机服务 → 校园网故障切换”，审阅设备绑定与源码，选择“信任并导入”，再点“运行”。关闭服务用 Ctrl+C。可运行包无需另装 Python、Node.js 或访问外网。

**从源码构建**　在项目根目录执行以下命令。需要 Node.js 22 及以上、npm 和现代浏览器。首次安装需访问 npm 或已有完整的依赖缓存。正式运行需要同一目录下的 `netsim/`、`contracts/v1/`、`protocols/`、`scenarios/` 和本工作台。

```powershell
npm.cmd --prefix studio ci
npm.cmd --prefix studio run build
py -3.12 -m venv .venv
$py = (Resolve-Path .venv\Scripts\python.exe).Path
& $py -m pip install -r requirements-dev.lock
& $py -m netsim serve --trusted-local --stack protocols
```

**只看前端**　构建后直接打开 `studio/dist/index.html`，或运行 `npm.cmd --prefix studio run preview` 并访问 [静态预览](http://127.0.0.1:4173/)。可离线搭网、编辑、存取工程和回放。解压包可直接打开“可直接运行程序/_internal/studio/dist/index.html”。只有从 8792 端口打开工作台才能运行实验。场景菜单里的“D1 教学回放”使用接口合成数据，并在页面内标注。

## 操作

1. **搭网**　从零设备开始，点击放置、拖放或批量添加。已有回放时，点“网络设备”旁的加号展开设备库。按 C 依次选两端空闲端口，Shift 多选，Delete 删除，Ctrl+Z 撤销，F 适应画布。预算为 32 台设备和 48 条链路。在属性栏可改编号、地址、网关、出口 MTU 和独立端口。主机保留单网卡。
2. **发包与时序**　在“发包”编辑 UDP 流、起点、间隔、总长、TTL、DF。在“时序”编辑预热和通断动作。点“检查”查看装配与计划。没有连线或尚缺参数的草稿也可先保存。
3. **改程序**　打开交换机或路由器的属性栏，找到 `bridge` 或 `rip` 程序，用“仅修改本设备”保存独立版本。批量修改选“更新共享模板”，核对引用者后勾选目标设备。旧版保留在绑定列表。源码变化须重新审阅。CodeMirror 加载失败会切换为纯文本编辑器。
4. **回放**　计算结束停在初态。空格播放或暂停，方向键逐事件移动，拖动滑块到某毫秒末尾。输入秒数或事件序号时自动暂停，按回车跳转，按 Esc 撤销输入。可按设备、通信或类型筛选事件。“协议详情”可追踪父事件、原报、帧、首部、RIP 条目和重组区间。包裹图标“逐包记录”只统计游标前及当前事件，完整路径在终点展示。
5. **对照**　先固定基线，再单独调整一个条件重跑。“实验对比”展示整轮结果、输入差异和两条独立时间线，按流与原报序号配对。在分片事件选择“下一轮丢弃第 2 片”只会写入草稿，需再次运行。未命中会显示提示，可清除条件。
6. **保存**　Ctrl+S 保存当前草稿。底栏的“导出整轮记录”可导出工程与回放、本轮冻结输入、原始事件或逐包 CSV。建议分享 `.replay.json`。单独的 `run.completed` 没有源码，需先打开对应工程并确认配对。导入、重连、回退均不触发计算。

## 开发自测

在根目录执行。浏览器测试默认使用已安装的 Edge，可用 `$env:STUDIO_BROWSER = 'chrome'` 切换。测试截图位于 `studio/build/screenshots/`，不随源码自动归档。

```powershell
npm.cmd --prefix studio test
npm.cmd --prefix studio run test:browser
$env:STUDIO_PYTHON = (Resolve-Path .venv\Scripts\python.exe).Path
npm.cmd --prefix studio run test:live -- --synthetic
npm.cmd --prefix studio run test:live
npm.cmd --prefix studio run test:live -- --failures
npm.cmd --prefix studio run test:live -- --library
npm.cmd --prefix studio run test:live -- --library-failures
```

- `--synthetic` 使用 D1 约定样例，检查握手、取消、成功回放和错误定位。默认和 `--failures` 需要 A、B、C 组合源码。后者故意使用错误程序、短时休眠和测试页断连，验证旧结果保留与手动重跑。
- `--library` 复核零设备回调、应答三态、拓扑复用、全局程序、五个原报和 17 个回调的动作与输出。`--library-failures` 复核语法、运行时异常、非法返回、取消、断线重连、超时和恢复。独立测试会故意执行测试文件中的异常或休眠程序。
- 默认只在 8792 空闲时启动临时服务，结束即退出。若 8792 正在使用，可在当前 PowerShell 进程设置 `$env:STUDIO_TEST_PORT = '54243'`，请选 49152–65535 内未占用且系统未保留的端口。只有无界面测试浏览器把本机请求导向测试端口，页面地址和服务的同源校验保持原样。用完执行 `Remove-Item Env:STUDIO_TEST_PORT`。
- 若已手动启动可信的可运行包，执行 `node tests/studio/live.mjs --running`。可追加 `--library`、`--failures` 或 `--library-failures`。测试会运行本机预设与测试中明确写出的脚本，请先核对服务来源。
- 独立工作目录联调时可将 `STUDIO_LAB_ROOT` 指向组合源码根目录，`STUDIO_PYTHON` 指向该环境的 Python。服务读取组合目录的 `studio/dist/`，前端更改后要同步构建产物。
- 组合目录直接从本地契约和场景构建。单独检出 `lab/studio` 时，可先 `git fetch origin lab/core lab/protocols` 取得 `materials.mjs` 固定的 A、C 提交，或设置 `STUDIO_LAB_ROOT`。前端构建只读 JSON，不运行模板。
- 用 `node tests/studio/recheck.mjs <本轮目录>/source-results <本轮目录>/exe-results` 复核 17 组，将最后两段目录名换成 `source-roles`、`exe-roles` 复核另外 8 组。只检查源码时省略第二个路径。A 的 `tests/core/recheck_studio.mjs` 另行核对回放、CSV、全局程序、信任和错误配对。

[操作图和实测索引](verification.md) · [接口约定](../docs/python-lab/wire.md) · [工作台规格](../docs/python-lab/studio.md) · [测试代码](../tests/studio/)

## 边界与来源

- 拓扑和回放用原生 JS、SVG 及本地打包的模板和图标实现。协议计算只在 Python 端进行。`replay.js` 校验配对关系，以初态和替换补丁恢复状态。`frames.js` 从已记录的帧字节读取字段，不生成报文。
- 空白、三主机和合成回放来自 A 的 `contracts/v1/examples/`。离线双网段、校园网和泛洪程序取自 C 的 `f423934` 场景，复核于 `549d12b`。联调、正式演示优先使用同包的本机服务场景。旧版工作台保留原状。
- `examples/recordings.json` 收录五份由联调包 EXE 生成的 `protocols-v1` 输入和回放，运行编号保留在索引中。`examples/lessons.json` 只提供演示布局、标签和图标。复录时先构建前端，再用 `node studio/recordings.mjs <回放目录>` 校验并打包对应的五份 `.replay.json`。更换样例后重新构建和测试。演示回放与本机新算的轮次分别保留各自的编号。
- `build.mjs` 预编译共享 v1 Schema 并生成 `dist/THIRD_PARTY.md`。浏览器无需联网拉取脚本、字体或样式。内部文件 `.replay.json` 封装冻结工程与原始消息，不改变 WebSocket 契约。
