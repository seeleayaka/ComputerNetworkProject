# 工作台操作图与复测记录

## 2026-12-30 · 实验判定与故障排查

B 在 `lab/studio` 从 `f5a2907` 更新到 `98c6ef3`。按 A 的多模块联调手册，在独立目录组合 A `57e359e` 的 `netsim`、`contracts`、`tests/core`，C `62cd6ac` 的 `protocols`、`scenarios`、`tests/protocols` 和 B 的 `studio`、`tests/studio`。接口为 v1。Windows x64、Node 22.15.0、CPython 3.12.16、无界面 Edge 159.0.4402.78。复用已安装且与前端锁文件对应的依赖，使用独立回环端口。

| 输入与操作 | 实测结果 |
| --- | --- |
| 双网段直连，交付期望改为至少 2，随后用同一轮判定未采集的内置 UDP 接收次数 | 交付 1 个，首项未通过。未采集时即便指定“不等于 1”也只显示无样本。两次复判都不发运行请求。开启完整记录重跑，接收 1 次、拒收 0 次。 |
| 草稿仅 1 包，导入原报数为 2、3 的方案，观察第 2 包 | 修复前下拉框显示全部包。修复后保留第 2 包，两组各交付该包 1 次。改为 1、3 时提示超出范围，未提交运行。 |
| TTL 为 1、2、64。取消后重跑，再用首组真实回放替换第二组的判定请求 | 正常交付数为 0、1、1。取消后同一连接可重跑。错组时停在第 2 组，保留第 1 组，第 3 组未提交，工程与原游标不变。[错组提示](evidence/studies/wrong-group.png) |
| 无业务的 RIP 工程，周期 1000、2000 ms | 发出 8、6 次通告，两组交付率均无样本。 |
| DNS、子网和二次分片挑战 | 初始通过组数分别为 0/1、0/3、3/5。只改普通方案的期望不会改变挑战，改无关 TTL 不能提交。DNS 改成 192.0.2.8 或主机前缀改成 /23 时，实测均通过，页面和 Markdown 仍说明目标配置尚未恢复。[DNS 实测](evidence/studies/dns-target.png) |
| 依次按题设恢复应答 192.0.2.7、前缀 /24、R3.ppp2 出口 1500 B | 三题分别通过 1/1、3/3、5/5 组，均显示已修复。 |

在组合源码根目录执行以下命令。使用已安装依赖的 Python 3.12 和已审阅的教学程序，可按需替换空闲端口。工作台单测 95 项全部通过，离线浏览器 5 套和实连 2 套通过，Python 专项 65 项通过。本次仅复测源码组合，未重打 Windows 包。

```powershell
npm.cmd --prefix studio test
npm.cmd --prefix studio run test:browser
$env:STUDIO_TEST_PORT = '59477'
node tests/studio/live.mjs --native-port --study
$env:STUDIO_TEST_PORT = '59478'
node tests/studio/live.mjs --native-port --challenges
python -m pytest -q tests/core/test_study.py tests/core/test_study_input.py tests/core/test_challenge_service.py tests/protocols/test_studies.py tests/protocols/test_challenges.py
```

## 2026-12-29 第三轮 · 每台设备的角色与 408 五层

B 从 `71481eb` 起，在独立目录用 A、C 的固定提交和 B 的 `studio`、`tests/studio` 组装。Windows x64，Node 24.22.3、CPython 3.12.16、Edge 150.0.4078.83。使用无界面 Edge，联调仅用 `127.0.0.1` 的空闲高位端口，旧服务保持运行。

| B 提交 | 交付与证据 |
| --- | --- |
| `f1221eb` | 本机协议选择、整组开关、设备版本直达单测、工程和回放保护。离线 Edge 在三主机草稿指定接收版本、审阅、撤销、重做、保存、重开，错误引用不替换草稿。全程无执行消息。 |
| `1ce5489` | 分层仪表、设备和业务筛选、真实帧和共享字段。A `ae27548` 与 C `b1a7267` 的 Edge 实连两种 UDP 版本，导出并重开回放，带入设备实际版本试运行。原来 4 份全交付，关闭 B 接收后 B 的 2 份判失，C 的 2 份仍交付。零业务 RIP 有 76 条记录，能展开每个通告条目。 |
| `7bb7ebd` | A `9531649`、C `c14e0b4` 的物理、数据链路、网络、传输、应用共 7 套同层实验。每套先核对原样导出，再审阅、运行、改输入、复跑，共 14 次组合请求。未生成整网运行请求，空白工程不变。`a5` 对应打包电平 `9966` 并还原，IPv4 TTL 改 1 阻塞后继，UDP 对端读到新端口 8888，DNS 只改发起端名称后客户端忽略不匹配应答。 |
| `0476eb2` | A `c7387c4`、C `8b4d95d`。本机版本对照、物理层和 DNS 双向字节校验。Edge 在两台 PC 本机选择 DNS 模板，保持全局空映射。正常和名称不存在均交付，关闭服务端接收不交付，关闭查询方 UDP 接收时只有去程交付、无 RTT。物理编解码匹配交付 1 份，单端不匹配及关闭均为 0 份，篡改收发样值均拒绝。 |
| `4eb45d2` | `device-matrix.mjs` 实测 9 组整网配置，涵盖交换、RIP、IPv4、PPP、线路、跨路由 DNS 和回程缺片。 |
| `357540f` | IPv4 首部按上下文标为源 IP 和目的 IP，以太网地址保留源 MAC 和目的 MAC。Edge 在独立测试、IPv4 同层实验、整网仪表均有断言。 |
| `5cce794` | 预热入队电平、RX 校验、跨零点 ARP 来源与反例。Edge 的 `preheat-levels` 核对负入队时刻、前 32 个样值和完整电平，草稿导入没有执行消息。 |
| `50b0c07` | 图表、拓扑、时序和五层仪表改为黑白灰。发送、交付与判失依次使用实线、虚线与点线。排队用斜纹，RIP 不可达用方框叉号，链路断开用虚线和叉号。Edge 在截图时核对可见数据区域的文字、底色、线条、SVG 填充、阴影与边框 RGB 三个通道相等。 |
| `4890eca` | 首帧排队、同发送口连续排队及链路代际校验，按游标区分 DNS 客户端忽略、服务端忽略与未收到应答。 |
| `1b814d2` | 本机接收调用、UDP 实际报文和关闭方向校验。`device-matrix.mjs` 共 12 组实测，新增 B、C 同用接收程序，内置 UDP 解码及双向停用。跨路由 DNS 正常 299 条，回程缺片 284 条，按查询交付 2 份，缺片的回执无 RTT。 |

### 复测

组合源码根目录执行。`STUDIO_PYTHON` 指向已安装 A 依赖的 Python，使用已审阅的本地教学程序。示例端口若占用，请在 59460–59479 中另选空闲端口。`--native-port` 测试自启并回收临时服务。每次构建完成再运行测试，避免并发重写本机生成的校验器。

```powershell
npm.cmd --prefix studio ci
npm.cmd --prefix studio test
npm.cmd --prefix studio run test:browser
$env:STUDIO_TEST_PORT = '59471'
node tests/studio/live.mjs --native-port --devices
node tests/studio/live.mjs --native-port --peers
node tests/studio/live.mjs --native-port --services
node tests/studio/live.mjs --native-port --chain
node tests/studio/device-matrix.mjs
node tests/studio/preheat.mjs --browser
# 可选，两个参数分别指向 X 的原始目录，仅读取，不运行导入源码
node tests/studio/device-replays.mjs $env:X_MATRIX $env:X_WHITEBOX --browser
# 追加 X-20 至 X-22、3 份对照和 2 份合法策略丢弃
node tests/studio/device-replays.mjs $env:X_MATRIX $env:X_WHITEBOX --browser --adjacent $env:X_ADJACENT
```

- 另从 A `b7b234f` 取 `tests/core/recheck_instruments.mjs`，将 X 的 `output/five-layers.replay.json` 分离为组装目录下 `source-devices/five-layers.project.json` 和 `source-devices/five-layers.json`。在 `src` 目录运行 `node tests/core/recheck_instruments.mjs ..`。同一笔查询的 DNS 消息、UDP 载荷、IPv4 封装、以太网和真实线路样值逐层相符，游标回退时看不到未来 RTT。拓扑、波形、五个层次、时序和应答共九处截图均有深浅对比，未发现连续彩色笔画或色块。该脚本单独考虑了字体边缘的子像素抗锯齿。
- `X_ADJACENT` 指向 X 的 `build/role-x/b7b234f-replay`。X-20 核对 UDP 业务发送与本机子网判断，X-21 检查主动拒绝是否紧接同次丢弃，X-22 核对停用方向和丢弃父记录。RIP 通告的触发端口可为空或与出口不同，按本机、业务和时刻关联。Edge 离线验证两份合法策略丢弃和 28 份异常文件，拒绝后保留草稿和游标，全程没有执行消息。另复核 A 的 16 份设备回放、旧场景 25 组、预热 7 组及普通业务和 RIP 各两个程序主动丢弃正例。
- 第三轮修订在 A `97102fd`、C `8b4d95d` 上复验。`X_MATRIX` 为 `build/role-x/092033d-0476eb2-8b4d95d`，`X_WHITEBOX` 为 `build/round3/x-408-whitebox`。正常 33 份，损坏 18 份，额外验证 DNS 忽略和回程丢失，以及冷启动首帧把排队改为 1 或 5000 ms 两个反例。X-17 检查调用与父事件的端口、设备、时刻及业务，X-18 按实际收帧、重组、UDP 首部与校验和核对采集输入输出，X-19 核对丢弃原因和本机停用角色。离线 Edge 的逐包表分别显示“客户端忽略应答”和“未收到应答”。20 份损坏文件没有替换草稿或移动游标，无执行消息。
- A `6926252`、C `8b4d95d` 的 `preheat.mjs` 从已审阅的 RIP 场景生成四种配置。帧在 −100 ms 编码，140 ms 发出。采集内置 NRZ、采集曼彻斯特、两者都不启用、只选程序的回放分别有 168、168、64、89 条事件。只有未采集且无自定义程序的老式帧不带 `preheatLevels`。其他三种都要求该字段，旧版缺失样值时必须用新版内核重新运行。跨零点 ARP 只选物理接收、只选以太网接收、两者均选时分别有 43、39、48 条事件，跳过解码父记录、调换物理帧均拒绝。
- Node 在完整组装目录执行 84 项，包括 A 的 `tests/core/fixtures/dns-wire.json` 无采集回放与 9 个篡改反例。单独 B 树缺该测试材料时只跳过依赖它的一项。协议目录 10 协议、20 角色、22 回调，原标准库仍为 16 角色、17 回调。
- 离线 Edge 依次通过原五场景、源码页与纯文本降级、标准库、对照、错误导入保护和本机角色。实连按顺序选择物理、数据链路、网络、传输和应用，回退到 TX 时看不到实际 RX，未触发和关闭不生成假输入。内置结果没有程序提取按钮。
- 原版 25 组完整结果共 14,942 条事件，逐组 CSV 一致，109 项截短损坏被拒绝。另用第二轮 `evidence.mjs` 复验正常回放 7 份、损坏 27 份，全部符合预期。
- 浏览器截图由脚本生成在 `studio/build/screenshots`，包括 `device-roles`、`layers-device`、`layers-rip`、`layers-wire`、`line-peer`、`ipv4-peer`、`dns-peer`、`layers-line`、`layers-dns`。工程与回放导出在 `studio/build/{roles-lan,dns,line}.replay.json`。这些本地结果不随源码提交。
- 最终组装复跑 `--devices`。原生采集 32 条，两种接收版本 162 条，关闭 B 的 UDP 接收后 164 条，零业务 RIP 88 条。相较首版增加了真实的物理编码和解码记录。
- 同一组装用 59471 顺序复跑 `--services`、`--devices` 和 `--chain`。原四组组合模板、改输入、阻塞、取消后重跑、提取及原游标均通过。旧回放复测和损坏反例使用下方第二轮保留的本地语料。
- `device-matrix.mjs` 用 A 的 CLI 和 C 的四个固定场景生成 9 组输入与原始结果到 `studio/build/matrix`，再由 B 的 Replay 和分层筛选读取。核对交换转发、RIP 收发、IPv4 转发、PPP 收发逐项关闭，在途断线只在真实 WIRE_DROP 后可见。DNS 回程经 R2 分片，正常 299 条事件，注入第二片丢失时 284 条。两次查询都交付，缺片时客户端没有收到成功应答，另一条名称不存在的应答正常。

## 2026-12-29 第二轮业务、复测与组合实验

从 B `335328c` 开始，沿用 `studio` 的构建入口。Windows x64、CPython 3.12.16、Node.js 24.22.3、npm 11.19.1、Edge 150.0.4078.83。仅在 B 忽略的构建目录组装源码，C 固定为 `26c53be`。首轮对接 A `b1e8965`、`2246390`，真实端口和最后三组页面实连使用 `ca5c36c`。另用 A `af50aa8` 重新生成分层回放并复核。以下是 B 的源码自测。解压版由 A 另测，B 没有启动或替换 8792 的服务。

| B 本地提交 | 已复核的内容 |
| --- | --- |
| `e2958d7` | 按流选择默认 UDP、自定义端口与可选载荷、Echo 应答。导入保存、单流对照、分方向收片和回退。 |
| `edbdca2` | 记录输入、程序摘要、定位真实调用，含交换决策与每个 RIP 条目。独立复测对照原值。 |
| `0f6c435` | 零设备组合实验、四个模板、编辑步骤和嵌套引用、独立文件、实测提取、逐步结果及阻塞。 |
| `2795717` | 本机 HTTP 与 WebSocket 取页面同一端口。保留文件离线、Node 默认值和原隔离映射。 |
| `2da9698` | 离线读帧核对回显、重组、ARP 和安装的路由，覆盖 X-08 至 X-13 及 X-15。 |
| `1ae3363` | 解码角色启用时必须保留跨零点父引用。沿连续 ROUTE 核对 RIP 决策、旧值、下一跳、端口及补丁。UDP 和 Echo 共用分片覆盖校验。两轮分别按游标显示 RTT。 |
| `51f84bf` | 仅测试入口。当 `--running` 和 `--native-port` 同时指定时，必须提供有效测试端口。未设置、空字符串、49151、65536、非数字和小数均在浏览器启动前拒绝。 |
| `424979a` | 从初态按节点和前缀维护独立路由表，对照每次更新与整个补丁。拒绝对其他前缀的改写、重复前缀、缺失变更和忽略后多装。允许表项换序，值未变时可不打补丁。 |

### 操作和结果

- **构建与回归**　`npm.cmd --prefix studio test` 最终通过 64/64。四组离线 Edge 测试覆盖空白画布、编辑器回退、协议库、独立时间轴、跨工程比较、导入保护。旧版默认实连和 `--library` 通过，覆盖手搭网络、泛洪、掩码、TTL、MTU、DF、丢片、RIP 拒收与恢复、角色优先级及全部 17 个回调。旧场景按已核对的 `b1e8965 / 335328c / 26c53be` 源码录制复读 17 + 8 组，共 14,942 条事件，CSV 25/25。X-07 截短路径拒绝 109/109。
- **发包**　[实连用例](../tests/studio/traffic-live.mjs)在真实端口 59465 和 59468 跑过。直连三流共 36 条事件，三份均交付。第 27 条出现 RTT 102 ms，退到第 26 条隐藏。只开启 `quiet` 应答后有 41 条事件、两次回执。双向 MTU 620 的三轮分别交付 5、4、5 份，产生 6、3、6 片。完整往返 RTT 1000 ms，去程和回程各丢第 2 片时，仅相应方向缺少 `[600, 1200)`，回程丢失保留去程交付。
- **采集**　[采集用例](../tests/studio/capture-live.mjs)核对 1,244 条事件里的 830 次调用、17 个回调。游标前一条不能提取。浏览器复测 ARP、交换、同一通告的两条 RIP 和 IPv4 重组输入，原输入、程序 ID、返回值一致。把 ARP 的目标改成本机后从 `request` 变为 `skip`，可恢复原输入。返回原网络后草稿和游标未改。
- **组合**　[组合用例](../tests/studio/chain-live.mjs)从空画布访问目录及四个模板。ARP 单变量显示差异，以太网和 PPP 末步还原载荷，乱序 3、1、2 片实际得到 `wait / wait / deliver`。将末步改为引用 `receive1.payload` 会阻塞，引用未来步骤在发送前被拒绝。测试了保存重开、取消重跑和 700 像素宽度。通过 `POST /api/v1/extract` 提取第 3 条 ARP 决策，组合复测无差异。导入、提取、审阅均未自动执行程序。
- **离线证据**　[分层回放用例](../tests/studio/evidence.mjs)通过 7 份真实输入，含预热延迟 823、824、825 ms，824 ms 组往返 1690 ms。用 A `af50aa8` 重跑分层脚本，加入整表反例后 Node 拒绝 27 项篡改。离线 Edge 在整轮文件、原始事件配对两个入口各拒绝 26 次，另拒绝同 ID 替换源码。草稿、基线、游标、整轮文件和 CSV 保留，未发送运行消息。
- **RIP 连续更新**　只读复核 X 的 `af50aa8-26c53be/evidence/rip`，将原始消息按文件名前缀配对 `inputs/default.project.json` 或 `inputs/weighted.project.json`。两份正常消息在第 36、37、38 条的 `West` 路由表中，`172.20.20.0/24` 的度量分别稳定在 2、15。两组各 7 份损坏消息均在导入前被拒绝。第二次整表更新偷偷改变前一条路由定位到第 37 条，末项改为 `ignore` 后仍执行的额外更新定位到第 38 条。复现不依赖 X 的大文件，分层用例直接修改对应字段，边界测试另覆盖旧 UDP 校园网的路由顺序和缺省补丁。
- **X 样本**　只读核查 X 三轮的 `damage`、`adjacent` 和 `neighbors`，分别拒绝 11、14、20 份损坏记录。另接受 X 的 24 份正常对照和上述 7 份分层回放。包括明确丢弃而没有回执、未启用以太网解码的真实跨零点。保留解码却清空 ARP 父引用的三份样本均在第 2 条被拒。重组后丢弃仍核对引用，不允许用 ARP 替代收到的 IP 分片。额外的[边界测试](../tests/studio/evidence.test.mjs)验证连续 RIP 更新、乱序 UDP 及重复偏移。X-14 属于服务端 HTTP 参数检查。

### 复测步骤

在已审阅的 A、B、C 组合源码根目录运行。下例用 A 支持 `--port` 的版本，Python 环境需已安装项目锁定的依赖。将环境变量设为实际解释器和未占用的独立端口。未加 `--native-port` 的旧用例仍把无界面浏览器映射到指定测试端口。最后两条命令使用三方联调已有的对应录制目录。

```powershell
npm.cmd --prefix studio ci
npm.cmd --prefix studio test
npm.cmd --prefix studio run test:browser
$env:STUDIO_PYTHON = (Resolve-Path .venv\Scripts\python.exe).Path
$env:STUDIO_TEST_PORT = '59468'
node tests/studio/live.mjs --traffic --native-port
node tests/studio/live.mjs --capture --native-port
node tests/studio/live.mjs --chain --native-port
node tests/studio/live.mjs --library
node tests/studio/live.mjs
& $env:STUDIO_PYTHON -m tests.core.recheck_layers --trusted-local --out ../layers
node tests/studio/evidence.mjs ../layers --browser
node tests/studio/recheck.mjs ../source-results
node tests/studio/recheck.mjs ../source-roles
```

若 A 的验收脚本已启动专用解压版服务，将 `STUDIO_TEST_PORT` 改为该进程实际监听的 49152 至 65535 内端口，用 `node tests/studio/live.mjs --running --native-port --chain`。该命令不启动也不关闭已有服务。不要在使用非默认端口时省略 `--native-port`。完整操作见 [工作台说明](README.md)。

## X-07 未分片判失路径核验

2026-12-29，Windows x64，CPython 3.12.16、Node.js 22.15.0、Edge 159.0.4402.78。按 [A 的复测要求](https://github.com/seeleayaka/ComputerNetworkProject/blob/8914c811de664189bee6f2f22d834cacaa595ec3/docs/python-lab/x-feedback.md?plain=1#L20-L33)组装 A `8914c81`、[B `d06a844`](https://github.com/seeleayaka/ComputerNetworkProject/commit/d06a84409bf10da93ab2e7b9826fcf7125141261)、C `2435814`。以下为 B 自测。

修复前，`3672aa5` 的源码页和解压版各有 8 次损坏导入进入确认框。修复后，两端均能打开两份正常记录，并在确认前拒绝全部 8 次截短。每条路径各做两种改动，只留起点或只删终点，再分别通过整轮回放和原始事件配对导入。

| 正常记录 | 原报路径及本机事件序号 | 截短时的错误位置 |
| --- | --- | --- |
| `ttl1` 第 1 报 | PC-A → S1 → R1。收帧 23、丢弃 24、判失 33 | `/payload/metrics/packets/0/path` |
| `programmable` 第 4 报 | PC-A → S1 → R1 → R2。收帧 707、协议决策 708 和 709、丢弃 710、判失 1128 | `/payload/metrics/packets/3/path` |

- A 的离线脚本在终点核对旧轮。B 的[实连测试](../tests/studio/guard-live.mjs)分别停在第 24 和 710 条事件，源码服务和 Windows 解压版各拦截 8/8 次，草稿、游标和逐包 CSV 保持不变。X-04 的虚构跳转仍定位到 `/payload/metrics/packets/2/path/1`。
- [逐段截短](../tests/studio/recheck.mjs)共拦截 109/109 次，其中 TTL 耗尽 10、DF 超 MTU 39、无路由 60。Python 和 EXE 的 `report` 各通过 2 份正常记录，拒绝 4 份损坏记录，未写出错误 CSV。[边界用例](../tests/studio/loss-path.test.mjs)覆盖丢帧、过滤副本、控制帧、因果记录缺失及分片超时。
- 三方联调的 25 组输入及完整回放一致，共 280 份原报、14,942 条事件。逐包 CSV 25/25，角色与信任 4/4。前端 51 项、内核与协议 543 项及 66 个子测试通过。打包时提示缺少可选的 `tzdata`，虚拟时钟使用整数毫秒。
- 源码页与解压版均通过 M16、M17 的五类场景和十组对照。另在源码服务实跑 19 轮、核对 12 组。H2 到 PC-B 在 R1–R4 断开前、期间和恢复后分别交付 10、12、8 份，指定丢片后仅第 11 报重组超时。

**复现方法**　在已审阅的 A 工作区用上述提交执行 `python -m netsim.integration --core 8914c81 --protocols 2435814 --studio d06a844 --with-studio --package --trusted-local`。进入生成的 `src` 目录后运行下列命令。实连时按 [README](README.md#开发自测) 为源码服务选空闲测试端口。已核对同版解压程序在本机运行时，再执行 `node tests/studio/live.mjs --running --guards`。

```powershell
$page = "../unpacked/NetworkLab-Integration/可直接运行程序/_internal/studio/dist/index.html"
node tests/core/recheck_loss_paths.mjs ..
node tests/core/recheck_loss_paths.mjs .. $page
node tests/studio/recheck.mjs ../source-results ../exe-results
node tests/studio/recheck.mjs ../source-roles ../exe-roles
node tests/core/recheck_scenarios.mjs ..
node tests/core/recheck_scenarios.mjs .. --page $page
npm.cmd --prefix studio run test:browser
node tests/studio/live.mjs
node tests/studio/live.mjs --guards
node tests/studio/live.mjs --contrasts
```

## M16、M17 工程对照与回放核验

2026-12-29 在 Windows x64 上按提交组合 A `552c2fb`、B `4cce656`、C `2435814`。使用 CPython 3.12.16、Node.js 22.15.0、Edge 159.0.4402.78。[完整浏览器输出](evidence/m16-m17/browser.md)和[两端运行编号、逐包记录、前端文件摘要](evidence/m16-m17/results.json)对应本次组装。A 的自动清单不运行浏览器，浏览器检查另行执行。

| 验证内容 | 实测结果 |
| --- | --- |
| 空白页、五种预设和示例回放 | A 的场景脚本在源码页、解压版页面分别通过。两主机无分片时不提供丢片操作。打开示例需主动选择，取消保留原稿。 |
| 单变量编辑 | 5 类工程、10 对回放、10 次应用和撤销及自定义工程通过。另验多目标、未保存提示、回退、过期配置、320 px 窄屏和跨工程确认。 |
| 实连 | 源码和解压版各执行 19 轮、核对 12 组。两端的整轮统计、事件数及所选原报一致，标准 15 轮的完整结果分别与 CLI 核对。另各跑 3 轮保护性测试。 |
| 既有功能 | 前端 46 项，内核与协议 538 项及 66 个子测试通过。正常回放和逐包 CSV 25/25，角色和信任 4/4。源码与解压版共 14,942 条事件一致，另从 EXE 导出 25 份 CSV 逐字节核对。 |
| X-01、X-02、X-06 | 旧定时动作没有自动绑定 L2。手动重选后判失，去掉动作后 284 ms 交付。换拓扑、移动节点、连续撤销、重做和导出旧轮名称一致。取消重开同一或其他录制时游标仍在第 16 条。 |
| X-03、X-04、X-05 | 两端各预检 25 份回放、280 份原报。错误前缀、自动 IP、迟到响应及虚构路径均未覆盖有效结果。坏路径定位到 `/payload/metrics/packets/2/path/1`。对象键重排不报差异，真实静默决策仍定位在第 7 条。 |

**自建双向工程**　[修改前](evidence/m16-m17/custom-before.project.json)和[修改后](evidence/m16-m17/custom-after.project.json)仅 `/flows/reply/ttl` 从 48 改至 1。正向 `request` 仍交付，反向 `reply` 由交付变为 `ttl_expired`。

**扩展校园网**　[修改前](evidence/m16-m17/h2-before.project.json)和[修改后](evidence/m16-m17/h2-after.project.json)仅差 `/settings/dropOnce`。H2 到 PC-B 经 R2、R3、R4。R1–R4 断开前、期间、恢复后分别交付 10、12、8 份。选中分片事件后，在 R2 的 ppp23 出口丢弃第 11 份原报的第 2 片，只有这份原报重组超时。

**复测**　在 A 端按 `docs/python-lab/studio.md` 用上述提交组装。进入生成的 `src` 执行下列命令。须已审阅本机程序并准备好 Python 环境、Edge 和前端依赖。若 8792 已占用，按照 [README](README.md#开发自测) 指定独立端口或使用已核验同版服务的 `--running` 选项。

```powershell
node tests/core/recheck_scenarios.mjs ..
node tests/core/recheck_scenarios.mjs .. --page "../unpacked/NetworkLab-Integration/可直接运行程序/_internal/studio/dist/index.html"
npm.cmd --prefix studio run test:browser
node tests/studio/live.mjs --contrasts
node tests/studio/live.mjs --guards
```

这里只记录 B 自测。其他浏览器内核、另一台电脑的断网启动和角色 X 的独立复验未纳入本次结果。

## 协议库与整网联调

2026-12-29，A `9baed74`，B `2d6dc73`，C `2435814`。运行环境为 Windows x64、CPython 3.12.16、Node.js 22.15.0、Edge 159.0.4402.78。仅变更 `studio/` 和 `tests/studio/`。[截图索引、实际运行编号和五个原报](evidence/library.json)与 [A 的联调清单](evidence/library-manifest.json)分开保存。清单中 `browserStatus` 是 A 的自动脚本状态，浏览器操作由 B 另跑。

**问题复现与修正**　旧版 `aa99946` 在省略 `programs` 的 `programmable.project.json` 上导入失败。补空数组后，审阅窗口仍漏掉 `protocols.programs`。本轮兼容省略的旧字段，审阅两个程序列表，按全局角色解析实际程序。A 的回放与 CSV 复核由 16/25 变为 25/25，全局选择、源码与角色更改撤销信任、拒绝错配回放由 0/4 变为 4/4。

**M13 源码和解压版**　组合构建时读取 C 的模板，IPv4 发送、转发、接收都用 `std-ipv4-v2`。内核与协议 507 项及 66 个子测试、前端 31 项通过。17 组整网和 8 组跨拓扑实验共 14,942 条事件，逐组核对工程、完整回放内容和逐包 CSV，结果一致。单独检出 B 时也已同步模板，并新增一项复制转发程序的回归测试，前端共 32 项通过。单独构建与组合构建的 6 个前端文件逐字节相同。

| 用例 | 操作与实测 | 证据 |
| --- | --- | --- |
| M01、M02 | 零设备导入 `arp.library.json`。审阅与导入不发运行命令，明确试运行后返回 `request`，仅把下一跳改成本机返回 `skip`。未选版本即使含异常语句也未执行。标准库 9 份源码、16 个角色逐项核对，17 个回调的动作及输出与算例一致 | [独立回调](evidence/lab-request.png) · [审阅](evidence/lab-review.png) · [IPv4](evidence/lab-ipv4.png) |
| M03、M04 | `two-host.project.json` 加 ARP 库。3 次收帧分别在 51、102、154 ms，H2 上交 1 份。只将 `/protocols/roles/arp/responder` 改为 `quiet-v1`，首次差异在事件 #7 的 `data.action`，从 `reply` 变为 `ignore`。只发 1 帧，1500 ms 超时，2500 ms 判失。省略、指定和显式 `null` 三态保存重开后分别保留 | [正常](evidence/lab-delivered.png) · [对照](evidence/lab-compare.png) |
| M05、M06 | 同库用于直连、三主机交换和跨网段，交付依次为 1、2、1。PC-A 先查 192.168.10.1，R1 再查 192.168.20.10。全局交换与 RIP 接收覆盖单机，去掉旧绑定结果不变。撤回后 1264 条事件与原校园网完全一致，交付 28/30 | [真实浏览器脚本](../tests/studio/library-live.mjs) |
| M07–M10 | 新场景仅用独立协议库。15 种入口在 `PROTOCOL`，交换和 RIP 收表分别读 `SWITCH` 和 `RIP_RX.entries`。R1 到 192.168.20.0/24 度量 2 → 16 → 4 → 2，备用路径在 6053 ms 生效，不可达 1053 ms | [路由](evidence/lab-route.png) · [五份原报](evidence/lab-packets.png) |
| M11、P0-09 | 同毫秒 6 → 7 → 8 → 6，只有经过 #7 才显示应答端程序和动作，回退清除，未重发请求。另只在 25 ms 切断两主机链路，在途帧从 1 变 0，回退恢复。独立试运行后整网游标和统计不变 | [#7 拓扑](evidence/lab-quiet.png) · [#7 字段](evidence/lab-quiet-fields.png) |
| M12、P0-11 | 语法、回调异常定位第 3 行，非法返回定位到回调定义第 2 行。取消、运行中断开、重连、超时后保留旧游标，重连未重发。重新选择原程序后完整事件与成功轮一致 | [失败恢复脚本](../tests/studio/library-live.mjs) · [连接状态测试](../tests/studio/library.test.mjs) |

全协议工程 `programmable.project.json` 的 1128 条事件中，原报明细如下。时间均为虚拟毫秒。

| 业务流 | 发送 | 观察结果 |
| --- | ---: | --- |
| normal | 250 | 经 R1、R4，921 交付 |
| ttl | 2500 | R1 在 2604 丢弃，PC-A 在 2706 收到 ICMP 11/0 |
| split | 7000 | R2 在 7224 分成 620、620、300 B，经过 R3、R4，7500 重组并交付一次。[#544 拓扑](evidence/lab-campus.png) · [同一事件首部](evidence/lab-campus-fields.png) |
| df | 8500 | R2 在 8724 丢弃，PC-A 在 8879 收到 ICMP 3/4，出口 MTU 620 B |
| restored | 12000 | 主路恢复，经过 R1、R4，12263 交付 |

在能读取这三个提交的 A 工作目录复跑。先按源码说明安装 Python 依赖，并按 B 锁文件准备 npm 离线缓存。以下命令复现清单中的 Windows 解压版。只测源码可改用 `--verify`。先审阅三个提交及随附程序。

```powershell
$py = (Resolve-Path .venv\Scripts\python.exe).Path
& $py -m netsim.integration --core 9baed74 --protocols 2435814 --studio 2d6dc73 --with-studio --package --trusted-local
```

在生成的 `src` 目录用同一个 `$py` 执行以下命令。8792 已占用时按 [测试说明](README.md) 使用独立测试端口。每次运行会生成新的运行编号，截图写到 `studio/build/screenshots/`。

```powershell
$env:STUDIO_PYTHON = $py
npm.cmd --prefix studio run test:browser
node tests/studio/live.mjs --library
node tests/studio/live.mjs --library-failures
node tests/studio/live.mjs
node tests/studio/live.mjs --failures
```

## 早期工作台基线

2026-12-29，开发组 B，`lab/studio`。基于接口提交 `a7b5027`，工作台主体 `fb5d230`，回放与逐包视图 `44c60f1`，页面生命周期 `f365452`，浏览器与复算脚本 `cc2de27`，NetLab 界面与录制实验 `3df199f`，键盘跳转 `54521d6`。联调使用 A `9d20a4a` 和 C `549d12b`，协议构建标识 `protocols-v1`。Windows x64，CPython 3.12.16，Node.js 22.15.0，npm 10.9.2，Edge 159.0.4402.78。本文记录开发自测，正式独立验收另行记录。

[启动与命令](README.md) · [运行编号与事件索引](evidence/index.json)。时间轴使用秒，事件和原始索引使用毫秒。空白页尚无运行编号，其他截图按文件名对应索引中的键。每次重跑都会生成新的运行编号。编辑弹窗记录打开时背景的最近成功轮次，对照页记录右栏轮次，左栏编号直接显示在图内。

## 录制实验的界面核对

以下三张图来自 `protocols-v1` 的同一份校园网录制实验。工程由本机 EXE 计算，时间从录制消息还原。实验入口和实际运行按钮分开，切换示例不发送运行命令。

| 界面 | 定位和核对 |
| --- | --- |
| [三片在途](evidence/campus-fragments.png) | 6.524 秒，游标为 #408。#405 分片，#406 至 #408 分别发出，第一片尚未到达 R3。观察已发送 13 份、已交付 10 份、待决 3 份。箭头只画到已发送的链路。 |
| [R1 设备详情](evidence/campus-device.png) | 输入 3.000 秒，选 R1。#185 时已发送 6 份、已交付 5 份，R1 到 192.168.20.0/24 经 10.0.14.2，度量为 2。 |
| [933 像素窗口](evidence/campus-compact.png) | 点击“IPv4 分片”再次定位三片在途。点击第二段载荷可返回 #405 的协议详情。 |

`tests/studio/appearance.mjs` 核对秒数与事件序号输入、跳转和取消、前后单步、收起面板、设备选中、三段载荷以及 320 至 1440 像素宽度下的裁切。`tests/studio/lessons.test.mjs` 逐一校验五份录制实验、回放终值和布局独立性。录制实验用于演示，下面的联调图来自另行运行的真实轮次。

## 建网和交换

| 用例 | 复现与观察 | 操作图 |
| --- | --- | --- |
| P0-00 | 空白搭建 H1 到 H4、S1 和 S2。主机地址依次为 192.168.30.1 至 .4，前缀 /24。每台交换机 p1、p2 各接一台主机，两台交换机用 p3 互联。删 p3 后撤销，把 H4 改接 S2 的 p4。保存重开，6 台设备、5 条线，H1 经 S1、S2 到 H4 交付 1 次 | [空白](evidence/blank.png) · [重开并运行](evidence/built.png) |
| P0-07 | 另从空白搭 A、B、C 和 S1。三台主机分别用 192.168.1.10、.20、.30，均 /24，依次接 p1、p2、p3。250 ms 发 B→A，1250 ms 发 A→B，均 128 B。固定基线，仅修改 S1 为禁学习并泛洪。第二个 UDP 原报从只出 p2 变为出 p2、p3。C 收帧但不交付，B 两轮各交付 1 次 | [编辑 S1](evidence/edit.png) · [出口对照](evidence/switch-compare.png) |
| P0-05、06 | 打开 `direct`。默认 /24 查询网关，交付 1 次。仅改 PC-A 为 /16，直接解析异网段目标并以 `arp_timeout` 结束。另从默认工程仅改 TTL 为 1，出现 ICMP 11/0，无交付 | [复现脚本](../tests/studio/live.mjs) |

## 校园网改道和分片

选择本机 `campus.project.json`，检查并运行。先保存一轮“工程与回放”，固定为基线。每次对照都以原始配置为起点。下列序号用于该版本这组固定输入，其他工程从事件类型、原报和设备重新定位。

| 用例 | 观察位置 | 实测与操作图 |
| --- | --- | --- |
| P0-01、09 | R1 到 192.168.20.0/24 | 初始度量 2，5000 ms 变 16。6053 ms 的 #370 收到度量 3，#371 安装经 10.0.12.2 的度量 4 路由。退一步仍为 16。11053 ms 回到 2。改道和回切分别耗时 1053 ms、53 ms。[R1 路由表](evidence/reroute.png) |
| P0-02 | 首个成功绕行的 `data` 第 13 份原报 | 6250 ms 发出。6474 ms 在 R2 的 #405，由 ppp12 入、ppp23 出，MTU 620。对照同一事件的[拓扑](evidence/split-topology.png)、[字段](evidence/split.png)和[小屏视图](evidence/split-laptop.png) |
| P0-02 | 第二片 | 1500 B 原报首部 20 B，三片总长 620、620、300 B，偏移 0、75、150，MF 依次为 1、1、0。第二片覆盖 [600, 1200)，TTL 由 63 减至 62，校验和 BAC4，含校验和的 16 位反码和为 FFFF |
| P0-02、09 | 目的网卡与协议栈 | #439 至 #441 收到三帧，#442 重组 1480 B 载荷，#443 交付 1 次，完成时刻 6750 ms。退到 #441，收片已齐但尚无重组事件。[重组](evidence/reassembled.png) · [逐包统计](evidence/packets.png) |
| P0-02 | 只改丢片条件 | 在 #405 选择第二片并点“下一轮丢弃第 2 片”，主动重跑。#412 为 `WIRE_DROP / injected`，目的端 #430、#431 只收首尾两片，剩余缺口 [600, 1200)。7726 ms 的 #528 重组超时，最终判失另见 `LOST`。[缺片](evidence/missing.png) |
| P0-08、10 | 只改 R1 的 `rip` | 在“仅修改本设备”中加入和 `reject-v1` 一致的条件。对邻居 10.0.12.2 通告的 192.168.20.0/24 返回 `ignore`。R2 至 R4 仍绑定 `rip-v1`。恢复后完整结果与第一次标准组一致。[编辑](evidence/rip-edit.png) · [拒绝理由](evidence/rip-reject.png) · [双轮比较](evidence/compare.png) |

### 单变量对照

| 输入 | 发送 | 交付 | 判失 | 生成片数 | 核对点 |
| --- | ---: | ---: | ---: | ---: | --- |
| 标准组及恢复组 | 30 | 28 | 2 | 30 | 原始事件和终值一致 |
| P0-02 缺片 | 30 | 27 | 3 | 30 | 已生成的片仍计入片数 |
| P0-03 R2 的 ppp23 出口改为 1500 | 30 | 28 | 2 | 0 | 保留绕行 |
| P0-04 仅打开 DF | 30 | 18 | 12 | 0 | 出现 ICMP 3/4 |
| P0-08 仅拒绝备用通告 | 30 | 18 | 12 | 0 | 对应通告被忽略，不从 R2 绕行 |

## 可靠性与问题复测

- P0-09、10 读取 C 的 11 份输入及回放，共 6904 条事件。按序核对“已发送 = 已交付 + 已判失 + 待决”，在跨快照回退、同毫秒末尾和重播终点再次检查。逐包 CSV 对照 A 的 `netsim report`，去掉浏览器文件起始的 UTF-8 BOM 后 11 份一致。
- P0-11 使用真实本机服务。重复编号在导入阶段拒绝，S1 语法及回调错误定位到第 3 行。取消、断线和超时保留旧结果，重连后未自动发送。手动恢复有效绑定并重跑，结果与正常轮一致。非法帧和迟到消息另由单元测试覆盖。
- P0-12 将联调包解压到新中文路径，使用包内 EXE 重跑 11 组，输入和回放载荷与源码版一致。通过本机网页复测空白搭网、双程序编辑和分片对照。检查离线编辑、CodeMirror 降级、保存重开、导入零执行、320 至 1600 像素宽度，监测页面未向外部发起 HTTP 或 WebSocket 请求。该检查不涵盖另一台实体机的物理断网签验。
- 在解压的源码目录用完整本机缓存执行 `npm.cmd --prefix studio ci --offline` 和 `npm.cmd --prefix studio test`。再将 `studio/dist` 的 6 个文件与可运行目录的 `_internal/studio/dist` 逐一核对。静态模板和许可说明统一输出 LF，避开 Windows 源文件检出换行差异。
- 复测案例一。从预设进入不会触发改名弹窗。改用空白手搭三主机，发现改名缺少弹窗导入，补齐后通过 A、B、C 三次改名及发包。复测案例二。初态没有原报，空表分支曾缺失模板占位符，补齐后在事件 #0 打开逐包表显示“游标前尚未发出原报”。
- 当前限制。原始消息不含源码，单独导入时只能校验可见配置和事件引用，最终配对需使用者确认。优先保留带冻结输入的整轮回放。复测原始记录留在本地，截图用于操作演示，不能替代独立复算。
