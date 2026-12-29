# 网络实验台 · B 工作台

一个浏览器页面完成搭网、Python 程序编辑、运行、逐事件回放与实验对照。服务仅限本机。工程和回放是数据，只有审阅信任后主动点击“运行”才会执行 Python。程序具有本机账户权限，请只运行已核对的本地源码。

## 打开工作台

**已解压的 Windows x64 联调包**　在“可直接运行程序”目录打开 PowerShell，保留 `NetworkLab.exe`、`_internal` 和 `scenarios` 的相对位置。

```powershell
.\NetworkLab.exe serve --trusted-local --stack protocols
```

打开 [本机工作台](http://127.0.0.1:8792/)，右上角应显示“本机已连接”。确认工程来源后选择“场景 → 本机服务 → 校园网改道”，审阅设备绑定与源码，选择“信任并导入”，再点“运行”。关闭服务用 Ctrl+C。可运行包无需另装 Python、Node.js 或访问外网。

**从源码构建**　在项目根目录执行以下命令。需要 Node.js 22 及以上、npm 和现代浏览器。首次安装需访问 npm 或已有完整的依赖缓存。正式运行需要同一目录下的 `netsim/`、`contracts/v1/`、`protocols/`、`scenarios/` 和本工作台。

```powershell
npm.cmd --prefix studio ci
npm.cmd --prefix studio run build
py -3.12 -m venv .venv
$py = (Resolve-Path .venv\Scripts\python.exe).Path
& $py -m pip install -r requirements-dev.lock
& $py -m netsim serve --trusted-local --stack protocols
```

**只看前端**　构建后直接打开 `studio/dist/index.html`，或运行 `npm.cmd --prefix studio run preview` 并访问 [静态预览](http://127.0.0.1:4173/)。可离线搭网、编辑、存取工程和回放。只有从 8792 端口打开工作台才能运行实验。场景菜单里的“D1 教学回放”使用接口合成数据，并在页面内标注。

## 操作

1. **搭网**　从零设备开始，点击放置、拖放或批量添加。按 C 依次选两端空闲端口，Shift 多选，Delete 删除，Ctrl+Z 撤销，F 适应画布。预算为 32 台设备和 48 条链路。选择设备可改编号、地址、网关、出口 MTU 和独立端口。主机保留单网卡。
2. **发包与时序**　在“发包”编辑 UDP 流、起点、间隔、总长、TTL、DF。在“时序”编辑预热和通断动作。点“检查”查看装配与计划。没有连线或尚缺参数的草稿也可先保存。
3. **改程序**　选中交换机的 `bridge` 或路由器的 `rip`，用“仅修改本设备”保存独立版本。批量修改选“更新共享模板”，核对引用者后勾选目标设备。旧版保留在绑定列表。源码变化须重新审阅。CodeMirror 加载失败会切换为纯文本编辑器。
4. **回放**　计算结束停在初态。空格播放或暂停，方向键逐事件移动，拖动滑块到某毫秒末尾。可直接输入事件序号，筛选设备、通信或类型。“协议详情”可追踪父事件、原报、帧、首部、RIP 条目和重组区间。“逐包”只统计游标前及当前事件，完整路径在终点展示。
5. **对照**　先固定基线，再单独调整一个条件重跑。“实验对比”展示整轮结果、输入差异和两条独立时间线，按流与原报序号配对。在分片事件选择“下一轮丢弃第 2 片”只会写入草稿，需再次运行。未命中会显示提示，可清除条件。
6. **保存**　Ctrl+S 保存当前草稿。工具栏的“导出整轮记录”可导出工程与回放、本轮冻结输入、原始事件或逐包 CSV。建议分享 `.replay.json`。单独的 `run.completed` 没有源码，需先打开对应工程并确认配对。导入、重连、回退均不触发计算。

## 开发自测

在根目录执行。浏览器测试默认使用已安装的 Edge，可用 `$env:STUDIO_BROWSER = 'chrome'` 切换。测试截图位于 `studio/build/screenshots/`，不随源码自动归档。

```powershell
npm.cmd --prefix studio test
npm.cmd --prefix studio run test:browser
$env:STUDIO_PYTHON = (Resolve-Path .venv\Scripts\python.exe).Path
npm.cmd --prefix studio run test:live -- --synthetic
npm.cmd --prefix studio run test:live
npm.cmd --prefix studio run test:live -- --failures
```

- `--synthetic` 使用 D1 约定样例，检查握手、取消、成功回放和错误定位。默认和 `--failures` 需要 A、B、C 组合源码。后者故意使用错误程序、短时休眠和测试页断连，验证旧结果保留与手动重跑。
- 测试只在 8792 空闲时启动临时服务，结束即退出。若已手动启动可信的可运行包，执行 `node tests/studio/live.mjs --running`。测试会运行本机预设与测试中明确写出的脚本，请先核对服务来源。
- 独立工作目录联调时可将 `STUDIO_LAB_ROOT` 指向组合源码根目录，`STUDIO_PYTHON` 指向该环境的 Python。服务读取组合目录的 `studio/dist/`，前端更改后要同步构建产物。
- 复核 C 的记录先用 `python -m tests.protocols.recheck --trusted-local --out records` 生成新目录，再用 `node tests/studio/recheck.mjs records` 检查 11 组回放。可追加第二个记录目录比较源码与可运行包。如同目录有 `<场景>.csv`，同时对照 `netsim report` 输出。

[操作图和实测索引](verification.md) · [接口约定](../docs/python-lab/wire.md) · [工作台规格](../docs/python-lab/studio.md) · [测试代码](../tests/studio/)

## 边界与来源

- 拓扑和回放用原生 JS、SVG 及本地打包的模板和图标实现。协议计算只在 Python 端进行。`replay.js` 校验配对关系，以初态和替换补丁恢复状态。`frames.js` 从已记录的帧字节读取字段，不生成报文。
- 空白、三主机和合成回放来自 A 的 `contracts/v1/examples/`。离线双网段、校园网和泛洪程序取自 C 的 `f423934` 场景，复核于 `549d12b`。联调、正式演示优先使用同包的本机服务场景。旧版工作台保留原状。
- `build.mjs` 预编译共享 v1 Schema 并生成 `dist/THIRD_PARTY.md`。浏览器无需联网拉取脚本、字体或样式。内部文件 `.replay.json` 封装冻结工程与原始消息，不改变 WebSocket 契约。
