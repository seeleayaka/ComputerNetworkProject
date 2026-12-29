# 源程序 · 环境及配置说明

完整初版的使用与验收从 `docs/python-lab/handoff.md` 开始。以下步骤用于源码安装、独立复算和重新构建。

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

只有正式协议、场景和前端全部就位后才使用 `--integrated`。先按 B 的说明在 `studio` 内构建前端并检查 `studio/dist/index.html`。确认 C 提供 `protocols/__init__.py` 的 `register_devices` 和 `scenarios` 下的 JSON 工程。`& $py -m netsim.package --integrated` 会额外携带这些实现。可运行目录只收录能通过装配预检的场景。若没有有效工程，打包会停止，可用 `& $py -m netsim check 场景文件名` 排查原因。集成打包检查资源和 A 的联调用例，正式页面、路由、分片和断网验收仍需逐项复跑。
