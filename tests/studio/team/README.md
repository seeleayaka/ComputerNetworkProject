# 重建四人测试材料

组员先看[四人测试目录](../../../docs/python-lab/team-tests/README.md)。下列命令在仓库根目录执行，供维护者更新材料。Windows 解压包已带运行环境，组员不用执行这些命令。

## 只生成检查表

```powershell
node tests/studio/team/checklist.mjs
```

输出在 `build/team-guide/测试目录.html`。页面由同一组 Markdown 文件生成，离线使用，没有外部资源。生成时检查任务编号、分工数量、文档链接、16 组目标、功能覆盖引用和 44 组样例对应关系。清单 R2 还逐行检查旧表 86 行和 16 项验收映射、四人总数及工时。附上 manifest 时同时比对 D1-45 完整帧和 W05 实际发送字节。改变案例数量时同时更新总表与断言。

安装前端依赖与 Edge 后，运行 `node tests/studio/team/checklist-browser.mjs`。可将自定义的 HTML 路径作为第一个参数。脚本使用新的浏览器上下文，核对 4 个代号、6 种宽度、搜索、筛选、进度隔离、重开、禁用存储和导出，结果截图放在 `studio/build/screenshots`。

## 重新生成样例并验证归档

先按[源码运行](../../../docs/python-lab/source.md)准备 Python 环境、前端依赖和工作台资源。在审核过的仓库副本中使用空闲端口，避免连接同学正在使用的工作台。下面的程序会执行仓库自带的 Python 示例。不要把待测者的程序放进示例目录。

```powershell
npm.cmd --prefix studio run build
$env:STUDIO_PYTHON = (Get-Command python).Source
$env:STUDIO_TEST_PORT = '61515'
& $env:STUDIO_PYTHON -m tests.core.backend_examples --trusted-local --out build/prob-examples
node tests/studio/live.mjs --native-port --team-files
```

生成控制样例需要一个不存在的 `build/prob-examples`。同一版本已生成时可复用，换版本时用干净工作副本。测试打印新建的 `build/team-files-*` 路径，用真实界面依次配置、运行、保存、重新导入并复跑，比较每条事件和整轮指标。生成过程中会运行 variants.mjs，在新生成的工作副本上验证手工样值、校验反例、PPP 转义、二次分片、按地址清表、动态触发的来源与执行时间、未命中及原始事件配对。R01 最后导入配套的 MTU 对照设置。只有全部通过才在该目录写入 `manifest.json`。

复测[Windows 打包版](../../../docs/python-lab/integration.md)时用下面的命令替换最后一行。环境变量指向包含 NetworkLab.exe 和 _internal 的目录。仅测试进程使用隔离的搜索路径，原有工作台不受影响。

```powershell
$env:NETLAB_PACK = (Resolve-Path -LiteralPath 'build/<本轮目录>/unpacked/NetworkLab-Integration/可直接运行程序').Path
node tests/studio/live.mjs --packaged --native-port --team-files
```

将下列路径替换为脚本实际打印的样例目录，再用清单核对索引里的每一行。任何实际差异都需追到配置或行为变化并复核预期。

```powershell
node tests/studio/team/checklist.mjs build/team-guide build/team-files-<本轮编号>/manifest.json
node tests/studio/team/checklist-browser.mjs
```

## 交付内容

- 完整的可直接运行程序目录，保留程序、依赖、环境说明、协议示例和场景。
- 本轮生成的 NetLab实验目录、辅助材料、压力材料。网络拓扑 4 份，网络快照与实验记录各 44 份。压力目录包含 60 个正常样例和 1 个故意损坏的输入。
- 测试目录.html、四人测试目录下的 Markdown 说明和简短启动说明。用新的空文件夹打包，不包含个人结果、缓存、真实用户文件或本机访问授权。
- 交付前核对 ZIP 的文件名、数量、校验和与解压后启动。自动化的文件夹选择器用私有文件系统替代系统对话框，Windows 实际授权、跨机复现和首次上手仍按共同步骤及 D1 清单人工核对。
