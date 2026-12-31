# 源程序 · 环境及配置说明

第一次使用请从[文档首页](./README.md)打开「统一版工作台」。想改写协议，可从三帧交换学习开始，在「协议库 → 单层测试」复制编辑交换转发实现，保存后只应用到 S1。本页用于源码安装、独立复算和重新构建。

查阅旧工程时可参考[旧版逐键手册](./web-guide.md)和[液位采样示例](./extensions.md)。新版入口以文档首页的工作台说明为准。

「单层测试」可以不搭拓扑。整网实验在「实验编排 → 时序与故障 → 实验准备与记录设置」核对采集范围，在「仪表查看」读当前事件。旧版[五层实验](./five-layers.md)和[本机协议配置](./device-roles.md)可供核对数据含义。

在“源程序”目录中打开 PowerShell。开发和复测使用 Windows x64、CPython 3.12.16、UTF-8。运行时依赖与测试工具版本记录在 `requirements-dev.lock`。首次安装需要网络或预先准备的离线依赖。解压后立即使用的版本在另一个“可直接运行程序”目录。

```powershell
py -3.12 -m venv .venv
$py = ".\.venv\Scripts\python.exe"
& $py -m pip install -r requirements-dev.lock
& $py -m pip check
& $py -m netsim.wire --check
& $py -m pytest -q tests/core
& $py -m netsim check contracts/v1/examples/campus.project.json
```

`check PROJECT` 仅读取工程并解析接线、地址和计划，既不执行脚本，也不预测选路。空画布可作为草稿保存，运行前应先添加设备。只对检查过的本机工程使用 `--trusted-local`。Python 脚本拥有当前账户权限。

在含标准协议包和工作台构建产物的集成源码中，可用 `& $py -m netsim serve --stack protocols --trusted-local --port 8793` 并打开 [本机预览](http://127.0.0.1:8793/)。省略 `--port` 使用 8792。测试解压包时，`& $py -m tests.core.recheck_service --run 联调目录 --trusted-local --port 59351` 会启动并回收独立进程。测试端口必须空闲，省略该选项则检查默认双击启动流程。

```powershell
$project = "contracts\v1\examples\lan3.project.json"
& $py -m netsim run $project --trusted-local --output first.json
& $py -m netsim report first.json --project $project --csv first.csv
& $py -m netsim inspect S1 --project $project --replay first.json --seq 6
```

`netsim/api` 为设备和程序接口，`netsim/core` 负责时钟和装配，`netsim/runner` 负责进程及回放，`netsim/service` 提供本机入口，`contracts/v1/examples` 有最小工程、双网段及校园网输入。阅读 `docs/python-lab/integration.md` 了解可复现实验、复测范围和交接事项。文档中引用的旧 JS 工作台等资料可在完整 Git 仓库查阅。

## 打包

审核示例中的 Python 代码后执行 `& $py -m netsim.package`。命令会打包并实际执行随附的学习、泛洪、再学习三轮测试。每次生成新的 `dist/portable-*/NetworkLab-Core.zip`。本包不附开发机虚拟环境。

若源程序已有 `protocols/` 和 `scenarios/`，可在不构建网页的情况下复测 A+C。先审阅协议包与工程内的 Python 程序，再运行以下命令。详见 `docs/python-lab/ac.md`。

```powershell
& $py -m pytest -q tests/core tests/protocols
& $py -m netsim run scenarios/campus.project.json --trusted-local --stack protocols --output campus-run.json
& $py -m netsim.package --with-protocols
```

产物为 `NetworkLab-Protocols.zip`。打包会核对注册入口文件和场景格式，不自动运行扫描到的协议或场景源码。交付前还应按可运行目录中的说明复测协议。

## 完整工作台

已解压的集成源码含 `studio/`、`protocols/` 和 `scenarios/`。在源码根目录使用 Node.js 22 或更新版本，首次安装需要网络或完整的 npm 缓存。前端单元测试会先生成 `studio/dist/index.html`。桌面集成包自带构建产物，直接使用 EXE 时无需 Node.js。

```powershell
npm --prefix studio ci --ignore-scripts --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { throw "前端依赖未就绪" }
npm --prefix studio test
if ($LASTEXITCODE -ne 0) { throw "工作台构建或单测失败" }
$env:STUDIO_PYTHON = (Resolve-Path $py).Path
$env:STUDIO_TEST_PORT = "59351"
node tests/studio/live.mjs --native-port --chain
if ($LASTEXITCODE -ne 0) { throw "多步测试未通过" }
node tests/studio/live.mjs --native-port --extensions
if ($LASTEXITCODE -ne 0) { throw "自编协议、整网承载或仪表复测未通过" }
& $py -m netsim.package --integrated
```

浏览器用例需要本机 Edge 和空闲的测试端口，使用已审核的标准程序运行。也可用 `--traffic`、`--capture` 依次替换 `--chain`。打包会携带工作台、标准协议、可通过预检的场景和模板。缺少可用场景时，用 `& $py -m netsim check 场景文件名` 排查原因。生成的 `NetworkLab-Integration.zip` 须另行解压复验。独立运行源码页面使用上文的 `serve` 命令。
