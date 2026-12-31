# NetLab 后端接口交接

2026-12-31 · proB · `feature/prob-backend` · 基线 `8825818` → `f94e3a6`

**接入状态**　下表 14 个 v2 接口已开放，执行沿用 v1 WS。可用 `GET /contracts/v2/frame.prepare.json` 取得[首帧样例](../../../contracts/v2/frame.prepare.json)，再 POST 给 prepare。后端验证范围和复现命令见 [F01–F16 复测](acceptance.md)。[本轮共识](frontend.md)优先于历史架构稿。A 负责页面与交互，B 负责后端、运行时、协议实现、数据契约与测试。新分支不修改 `studio/`。不向 main 推送。

## A 现在能接什么

现有服务用 Python 3.12 启动，在仓库根执行 `python -m netsim serve --stack protocols --trusted-local --port 8793`。同源访问 `http://127.0.0.1:8793`。仅在审阅本机代码后启动可信执行。服务仅监听回环地址，未提供不可信脚本沙箱。

| 已有 v1 路径 | 调用与边界 |
| --- | --- |
| GET `/api/v1/health`、`/api/v1/session` | 查 build、ready/busy，取一次性 token。重连取新 token，不重发运行请求 |
| GET `/api/v1/catalog`、`/api/v1/protocols`、`/api/v1/protocols/standard` | 设备、角色签名、已安装的标准库。发布的 16 项协议与 8 种仪表见 [lab-catalog.json](../../../contracts/v1/lab-catalog.json) |
| POST `/api/v1/plan` | 请求体为原始 v1 工程。返回端口、链路、计划时刻和 warnings，不执行程序 |
| WS `/api/v1/ws` | 沿用 `session.open`、`run.start`、`run.cancel`、`protocol.test`、`protocol.chain`、`extension.test`。消息见 [schema](../../../contracts/v1/message.schema.json) |
| POST `/api/v1/extract` | 传 `{project,message}` 列出可复测的用户调用，加 `seq`、RIP 的零基 `entry` 及 `part:"experiment"` 可取原版本、输入、预期输出。没有采集时拒绝提取 |
| POST `/api/v1/study/catalog`、`/api/v1/study/plan` | 原有变量和分组预检。保留旧文件，不要求新版填写判题规则 |

基线已有单一虚拟时钟、每轮独立子进程、原生帧、无主机业务、按事件触发、断链恢复、指定丢片、TCP 首数据或首确认丢失、逐设备角色覆盖和回放配对。基线高层会自动补网段、IP 与网关，RIP 周期为全局值，ARP 缺少手动清表。新版采用显式地址、逐设备配置和统一操作。新快照、临时操作与只读记录通过下表的接口区分。WebSocket 仅发送受理和终态，不能用进度推断交付。

## 新版调用顺序

所有新增 HTTP 请求均为同源 UTF-8 JSON，只读变换或预检，不执行 Python、不读写用户指定路径。A 可先按下面的样例造草稿。HTTP 成功后仍需用户主动确认运行。以 GET `/api/v2/catalog` 的可用性识别新服务；旧服务不可静默降级执行新快照。

| 接口 | 请求 JSON | 成功响应 |
| --- | --- | --- |
| GET `/api/v2/catalog` | 无 | `{version,protocols,layers,requires,carriers,deviceRoles,meters,parameters,interfaces,readings,controls,limits}`。参数含键、适用对象、类型、分组、单位、默认值及范围 |
| POST `/api/v2/prepare` | `{snapshot,planId?,temporary?,variation?}`，下称 request | `{project,inputDigest,plan,warnings,variables,bindings,sourceDigests,configurations,budget}`。project 是可直接交给 v1 run.start 的独立输入，plan 是只读预检 |
| POST `/api/v2/batch` | `{request,variable,values}`，2–12 个整数 | `{groups:[{value,inputDigest,warnings}]}`。逐组将 `variation:{variable,value}` 放回同一个 request，分别 prepare、运行。只保存主动选中的组 |
| POST `/api/v2/files/topology` | `{project}` | 仅物理接线的工程对象 |
| POST `/api/v2/files/open` | `{file}` | `{kind,readOnly,warnings,...}`。可编辑时返回 snapshot，回放时返回 project、message，不下发执行命令 |
| POST `/api/v2/files/record` | `{request,message,name,note?}`，message 为本轮完整的 run.completed | 核对后返回实验记录对象。冻结时用运行前保留的 request，不能取运行后又改过的草稿 |
| POST `/api/v2/plans/import` | `{snapshot,source,planId}`，source 为另一份快照 | `{snapshot,warnings,sourceBindings,targetBindings,bindingChanges}`。只复制指定编排到副本，引用或版本冲突报错，不改目标网络 |
| POST `/api/v2/versions/export` | `{snapshot,programId}` | 单版本 v1 协议库，扩展含所需下层版本，不带设备角色 |
| POST `/api/v2/versions/import` | `{snapshot,library,programId,asId?}` | `{snapshot,programId,protocol,added,sourceDigest,deployed:false}`。只保存选中版本，不继承外部角色 |
| POST `/api/v2/versions/apply` | `{snapshot,assignments}` | `{snapshot,before,after,warnings}`。批量修改指定设备的角色副本，任一项冲突则整组拒绝 |
| POST `/api/v2/observe` | `{project?,message,seq?,nodeId?,traceId?,offset?,limit?}` | `{cursor,state,counts,readings,actions,...}`。seq 从 0 开始，0 为初态，缺省到终点。读数带事件号、时间、单位、来源 |
| POST `/api/v2/calls` | `{project,message,seq?,entry?,offset?,limit?}` | 省略 seq 取得调用目录，指定 seq 取得原版输入、输出、来源及可用的独测请求。不携带执行授权 |
| POST `/api/v2/compare` | `{left,right}`，两份实验记录 | `{differences,singleVariable,commonPrefix,left,right,...}`。指标按整轮，两侧单独用 observe 定位。只在输入和起点可核对且只有一个可变参数改变时标单变量 |
| POST `/api/v2/report` | `{project?,message,seq?,linkId?,route?}` | 完整轮次或指定游标的报告材料，含统计范围、来源、单位、逐包、分片接收、链路窗口与路由变化，无程序源码 |

### 从目录生成表单和仪表

- `interfaces.builtin[协议][角色]` 给出与 v1 同源的回调签名、输出和动作。`interfaces.programRoles` 列出没有内置算法兜底的角色，当前为 bridge.forward、rip.receive。未选择时 mode 为 unbound，明确关闭时为 disabled。`optionalSignals` 是内置协议允许额外声明的读数，不保证算法已提供。部署前仍要查本次的 bindings。
- 从纯接线工程开始时，通过 GET `/api/v1/protocols/standard` 获取标准库。读取 `library.roles.bridge.forward`，调用 versions/import 只保存这个版本，再用 versions/apply 绑定交换机的 forward 角色。可在新建网络时向用户展示默认选择。旧工程保持原绑定。完整用例见 [first_frame](../../../tests/core/recheck_backend.py)。
- `interfaces.extensions[协议]` 标明 available，缺少安装资源时附 reason。可用时提供 layer、lower、number、openEvent、fields、ports、signals，均来自发布方固定声明，不读取工程代码。字段 access 为 input 或 output，initial 为原值，scale 默认 1。示例 temperature.temp 初值 234，比例 0.1，显示 23.4 °C。整数边界查 `interfaces.ranges[type]`，文本上限 maxTextBytes 个 UTF-8 字节。
- `interfaces.callbacks` 为扩展的三个可选方法签名，实际调用的方法必须实现。返回单个动作或最多 16 个动作，`interfaces.actions` 按动作列出必要字段。wait.delay 用毫秒，范围 1–1500，需有 on_timer。VLAN 发送只能返回一个 down 或 drop，接收只能返回一个 up 或 drop。
- `readings.fields` 按观测键给出 name、type、unit、source。例如 TX.queuedMs 的单位为 ms。`*.fdb` 等星号匹配实际产生表变更的事件类型。`readings.compatible` 给出 number、text 或 event 对应的仪表集合。专用图形还需要相应的实际事件。叠加须确认同单位同口径。目录声明不代表已有样本。
- 显式网络的 RIP_RX.entries 新增 interfaceCost，当前每跳 1。接收通告、接口代价、平台候选值、程序返回与 ROUTE 生效值分别展示。缺接口代价的历史记录保持缺失。不开 captureInputs 时没有 decisionMetric。captureBuiltins 为 true 需要同时开启 captureInputs，组合无效时返回 `/settings/captureBuiltins`。

### 最小发帧请求

以下为 `POST /api/v2/prepare` 的完整请求体。两端无 IP，未启用 IP 层。也可将 inputs 移至 temporary，令 plans 为空并省略 planId。

```json
{
  "snapshot": {
    "format": "netlab-snapshot",
    "version": 2,
    "project": {
      "format": "python-lab",
      "version": 1,
      "nodes": [
        {"id":"A","type":"host","x":80,"y":100,"ports":[{"id":"e0","medium":"ethernet","mtu":1500,"mac":"02:00:00:00:00:01","ip":null,"bits":null,"gateway":null}]},
        {"id":"B","type":"host","x":320,"y":100,"ports":[{"id":"e0","medium":"ethernet","mtu":1500,"mac":"02:00:00:00:00:02","ip":null,"bits":null,"gateway":null}]}
      ],
      "links": [{"id":"L","a":{"nodeId":"A","portId":"e0"},"b":{"nodeId":"B","portId":"e0"},"rateKbps":1000,"delayMs":10,"up":true}],
      "settings": {"periodMs":2000,"coldArp":true,"warmupMs":0},
      "lab": {"layer":"link","enabled":["ethernet"],"inputs":[],"endMs":1000},
      "flows": [],
      "actions": []
    },
    "plans": [
      {"id":"first","name":"单帧","inputs":[
        {"id":"F1","nodeId":"A","portId":"e0","startMs":10,"intervalMs":1,"count":1,"body":{"kind":"ethernet","dst":"02:00:00:00:00:02","etherType":34997,"payload":"0102"}}
      ]}
    ]
  },
  "planId": "first"
}
```

下方节选自 `b739070` 的 prepare 实测响应，仅列出 project 的部分字段和第一项变量。A 取整个 `project`，不重建地址和动作。

```json
{
  "project": {
    "format":"python-lab","version":1,
    "runtime":{"addressing":"explicit"},
    "settings":{"periodMs":2000,"coldArp":true,"warmupMs":0,"captureInputs":true,"captureBuiltins":true}
  },
  "inputDigest": "0c5a30aa7eec5f97f2f26c2abe5dc3c34c3c289cf4ad6fcd5cc2b4bb602d2f16",
  "budget": {"activeInputs":1,"endMs":1000,"requestBytes":1083,"captureInputs":true,"captureBuiltins":true},
  "warnings": [],
  "variables": [{"id":"link.L.delayMs","label":"链路 L 传播时延","unit":"ms","min":0,"max":1000,"current":10}]
}
```

同源调用示意。把连接和确认执行分成两步，首次运行或实现改变时必须让用户看到来源、版本和设备范围并重新确认。保存文件不需要 trusted 字段。

```js
const response = await fetch('/api/v2/prepare', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(request)
});
const prepared = await response.json();
if (!response.ok) throw new Error(prepared.detail.message);
const { token } = await (await fetch('/api/v1/session')).json();
const socket = new WebSocket('ws://' + location.host + '/api/v1/ws');
socket.onopen = () => socket.send(JSON.stringify({
  v: 1, type: 'session.open', runId: null, payload: { token }
}));
// Call only after session.ready and explicit approval of the frozen project.
function runApprovedProject(runId) {
  socket.send(JSON.stringify({
    v: 1, type: 'run.start', runId,
    payload: { project: prepared.project, trusted: true }
  }));
}
```

保留 `run.accepted.payload.warnings`。终态为 `run.completed`、`run.error` 或 `run.cancelled`。同一连接内每轮使用新 runId。重播、切换仪表或调整游标只读记录。追加动作保留此前的输入及时刻，从初始条件重新计算；前段不一致时从头播放。暂停不是挂起子进程。

## 数据结构与默认值

- 标识符沿用 v1 的 Id，英文字母起始，最多 32 位，可含字母、数字、下划线或短横线。时间均为整数 ms，速率为 kbit/s，长度为 B，字节串为成对十六进制字符。未配置 IP、前缀和网关用 null。
- 工程 `{format:"netlab-topology",version:2,nodes,links}`。设备保留 id、type、x、y、ports，每口保留 id、medium、mtu、mac。接线保留 id、两端、rateKbps、delayMs、up。无上层地址、VLAN、程序、编排与结果。
- 网络快照 `{format:"netlab-snapshot",version:2,project,plans:[]}`。project 复用 [v1 结构](../../../netsim/wire/project.py)，保留程序全文、角色、端口、设置、lab、objective。公共层 flows、actions、lab.inputs、scenes 为空，计划数据只放 plans，静止打开。新网缺省完整采集、冷缓存，不安排暗中预热。
- 编排 `{id,name,inputs:[],flows:[],actions:[],controls:[]}`，可按需覆盖 lab、settings，兼容旧场景的设备和角色覆盖。temporary 用同名四个数组，不含 id 和 name，追加到选中编排；不回写 plans。未选编排只运行当前临时操作及已配置定时器。没有独立编排文件。
- inputs 为 [NativeInput](../../../netsim/wire/lab.py)，flows 和 actions 沿用 [Flow、Action](../../../netsim/wire/project.py)。有 when 时 startMs 或 tMs 为相对命中事件的偏移。例 `{"linkId":"L","up":false,"tMs":50,"when":{"event":"RX","nth":1,"nodeId":"B"}}`。未触发不填时间，命中用 TRIGGER 的 parentSeq 和 dueMs，实际效果另查 LINK 等事件。
- 实验记录 `{format:"netlab-record",version:2,name,note,request,message}`。note 缺省空串。request 包含冻结快照及所用编排、临时动作和单组变量；message 含初态、events、metrics、inputDigest、构建与采集版本信息。当前引擎无随机故障，不填写虚构种子。重跑须另建副本，重新核对代码。PDF 由 A 使用实测数据排版，不能用 PDF 代替回放。

### 网络配置与动作

新增可选 `project.runtime`。v1 不带此字段沿用老装配。v2 新网默认 `addressing:"explicit"`，没有手填地址就不分配 IP、子网和网关。设备配置以设备 ID 为键。运行中协议停用与界面筛选分别处理。

```json
{
  "addressing": "explicit",
  "devices": {
    "R1": {
      "rip": {"enabled":true,"periodMs":3000,"interfaces":{"ppp12":"active","ppp13":"passive"}},
      "arp": {"timeoutMs":1500,"ageMs":60000}
    }
  }
}
```

| 字段 | 类型、缺省与含义 |
| --- | --- |
| addressing | `explicit` 或 `legacy`。后者仅用于明确选择原版自动装配的复现路径 |
| devices | 对象，默认空。RIP 仅路由器，ARP 仅具备该能力的端点 |
| ripDefaultEnabled | runtime 下的布尔值。lab 已明确选配 RIP 时缺省 true。若由个别设备启用操作推导参与栈，prepare 将默认值设为 false，避免其他路由器跟随发送 |
| rip.enabled / periodMs | 设备上的布尔开关优先于 ripDefaultEnabled，仍须本轮选配 RIP。周期整数 1000–4000 ms，缺省继承 settings.periodMs。仅调整周期不会启动 RIP |
| rip.interfaces | 端口 ID 到 `active/passive/off`。课堂版在 PPP 交换，缺省 active，passive 仅收，off 不收发 |
| arp.timeoutMs / ageMs | 查询等待 1–10000 ms 与缓存寿命 1–120000 ms，整数，缺省 1500 / 60000。清表不伪造应答 |
| controls | 统一动作列表，默认空。编排和即时操作复用，不允许未知动作。定时项用 tMs 及可选 when |

```json
[
  {"kind":"arpClear","nodeId":"A","portId":"e0","tMs":100},
  {"kind":"link","linkId":"L","up":false,"tMs":200},
  {"kind":"port","nodeId":"A","portId":"e0","up":false,"tMs":300},
  {"kind":"direction","linkId":"L","nodeId":"A","portId":"e0","up":false,"tMs":400},
  {"kind":"protocol","nodeId":"A","protocol":"udp","enabled":false,"tMs":500},
  {"kind":"fragment","flowId":"U","ordinal":1,"nodeId":"R1","portId":"ppp12","fragmentIndex":2},
  {"kind":"tcp","flowId":"T","fault":"first_ack"}
]
```

上表为独立形态，按真实拓扑和选配使用。恢复用相同对象的 up 或 enabled 为 true。arpClear 可加 targetIp 删除单项。主动 ARP 查询用 inputs 的 `body:{"kind":"arp","targetIp":"192.0.2.1"}`。fragment 和 tcp 是传递前选择器，沿用单轮一条指定分片规则和每流一种 `first_data/first_ack`，不重复丢重传。实际是否命中以回放为准。概率丢失、任意 Python 热恢复不在本轮范围。

## 错误、兼容与联调

HTTP 422 返回 `{"detail":{"code":"INVALID_PROJECT","path":"/planId","nodeId":null,"message":"编排不存在"}}`。容量超限 413 / LIMIT，媒体类型 415，跨源拒绝 403。WS 使用已有 run.error，含 code、message、path、nodeId、programId、line、column，缺失值为 null。只显示可核实证据。前端不要把未采集、尚无样本或条件未触发显示成实测 0。

旧工程、场景与回放原件只读保留。转入快照保留活动输入、全部旧场景、源码版本和旧采集开关。无摘要或版本不可核实的历史结果只供查看，不标单变量，不擅自重跑。程序同名异码或引用缺失明确定位，交给用户另存、重选或取消。导入和查看均不载入用户程序。保留旧判定数据兼容，新接口不评分。

基准上限为 32 台设备、48 条线、单轮 60 次主动输入、100000 个调度任务、50000 条事件、1 MiB 运行请求、16 MiB 结果、15000 ms 墙钟。不得自动抽样或关闭采集。性能对照记录输入、事件量、字节数和耗时。

## 开发与验收顺序

联调入口为 [recheck_backend.py](../../../tests/core/recheck_backend.py)。源码运行 `python -m pytest -q tests/core/test_backend_rounds.py`。在已审阅的 Windows 解压包上可运行 `python -m tests.core.recheck_backend --trusted-local --exe <NetworkLab.exe> --port 59481`。使用空闲本地端口，依次覆盖三帧学习与带入独测、版本交换与重连拒绝执行、空载 RIP 到条件断链、批量修改 MTU 和仅保存选中轮次。脚本不替 A 执行界面操作。

加 `--matrix` 可复测 38 个显式网络，每个网络分别关闭采集、只采集协议输入、同时采集内置处理。每轮核对执行结果、记录重开、报告及仪表统计。服务端每页取 100 条，源码按默认页长取数，逐条核对顺序和内容。该项只使用测试库提供的工程。

| 阶段 | 路径 | 目标与验证 |
| --- | --- | --- |
| 1 | netsim/wire、netsim/service、contracts | 先固定三类对象、编排选取与合并、只读预检和旧数据迁移，覆盖 F01、F10、F16 |
| 2 | netsim/core、netsim/runner、protocols | 显式地址、逐设备 ARP/RIP、控制与故障证据，覆盖 F03–F05、F08、F14 |
| 3 | netsim/hardware、netsim/study、netsim/service | 统一游标、对比、批量、提取与错误定位，覆盖 F02、F06–F09、F13、F15 |
| 4 | tests/core、tests/protocols、本文及 [基准复测](acceptance.md) | 旧用例回归、真实 HTTP/WS 联调与容量实测。F11、F12 只报告后端隔离和兼容，不代签 A 的界面或真人验收 |

### 运行时第一批

- `runtime` 放在 project 根。新网显式模式需配置 lab、coldArp 为 true，允许零主动输入。缺少地址或掩码时保留草稿，计划返回设备和端口警告。发包受阻产生 `BLOCKED`，例如 `data={"flowId":"U","ordinal":1,"reason":"missing_ipv4"}`，事件的 nodeId 和 portId 指向缺项。未生成原报，不计入 sent 或 lost，同轮低层发帧继续。显式模式 RIP_TX.portId 为真实出口。
- 新设备配置已纳入运行摘要。旧文件未带 runtime 时保持旧摘要和自动装配。运行前校验以本分支生成的 project.schema.json、message.schema.json 为准。A 需让枚举与只读事件检查识别 BLOCKED。
- 基线 Python 3.12.16 全量 988 项及 66 子测试通过。本批 `python -m pytest -q tests/core/test_explicit.py tests/core/test_lab.py` 通过 56 项，覆盖未配置地址的混合输入、空载 RIP、周期、接口参与与 ARP 参数。后续全量结果见[验收记录](acceptance.md)。

### 文件与预检

- [v2 契约](../../../contracts/v2)随 `python -m netsim.wire --check` 核对。浏览器同源路径为 `/contracts/v2/` 加文件名。新网无 lab 时，prepare 从输入推导参与协议，返回实际选配供审阅。指定 lab 时保留原有选择。快照可含 0–25 套编排。新快照可直接按 schema 保存，文件和预检内容不带 trusted。
- 旧工程打开后选择 `planId:"current"`，其他场景依次为 scene1、scene2 等。编排里原生输入统一放 inputs，覆盖 lab 时其 inputs 必须为空。大文件建议用紧凑 JSON。prepare 上限 2 MiB，编译后运行消息仍限 1 MiB。
- `python -m pytest -q tests/core/test_workspace.py` 首轮 47 项通过，含真实 HTTP 预检、WS 发送和只读重开。38 组迁移后摘要与完整运行结果逐项相等。旧演示目录四份无摘要回放与一份独测文件另作只读检查，均可读取，无摘要不推定可重跑。

### 动态控制与回放事件

- `prepare` 将 link、fragment、tcp 分别映射到旧 actions、settings.dropOnce、traffic.fault。其余按编排、临时操作的先后写入 `project.runtime.controls`。事件索引指向 **prepare 返回的 project** 中对应数组，均从 0 开始。
- 冷启动时先执行零时刻的链路和管理动作，再启动显式网络。常规时刻依次处理链路与管理、帧、定时器、主动输入。条件命中后，在当前回调结束后按同一优先级规则入队。没有触发就没有 TRIGGER。已命中而偏移超出窗口时保留 TRIGGER，未执行操作。
- 动态操作记录 `CONTROL`，例如 `{"index":0,"command":{"kind":"port","nodeId":"A","portId":"e0","up":false,"tMs":300}}`。若带条件，其 parentSeq 指向 `TRIGGER`，group 为 controls。链路状态仅在物理接线与两端管理状态的合成结果变化时出现 LINK。单端开启不能恢复仍断开的接线。
- direction 指定**发出**方向，在实际出队时取状态，仍消耗线路时间，到达时可见 `WIRE_DROP.reason="direction_down"`。协议恢复只解除动态停用，保留角色绑定与配置，发生调用时的 `PROTOCOL_OFF.controlSeq` 指向停用操作。ARP 手动清除每个已有条目产生 `ARP` 的 `op="flush",outcome="manual"` 及表更新。空表只记操作，不改变在途查询。

### 观察、对比与报告接入

`prepare.bindings` 是选配的设备与角色清单，含 nodeId、protocol、role、mode（program、builtin、disabled 或 unbound）、programId（可空）。这是运行前范围，不代表已发生调用。sourceDigests 是版本 ID 到源码 SHA-256 的映射。输入摘要用于配对与复核变更，不是数字签名，不能证明外部文件可信。

```js
// Keep the original prepared project and the completed message together.
const point = await post('observe', { project: prepared.project, message, seq: 3 });
const whole = await post('observe', { project: prepared.project, message });
const diff = await post('compare', { left: firstRecord, right: secondRecord });
```

- `cursor` 含 runId、build、seq、tMs、complete、nodeId、traceId。指定 seq 得到第 seq 条事件后的状态，0 为初态。省略 seq 表示整轮截止时间，包含末事件后的空闲时段。最后事件早于截止时间时，指定最后序号仍为 complete=false，未命中条件继续 waiting。对象和追踪筛选只限制读数、计数和证据，state 始终为全网，actions 始终为本轮全局动作。原始消息无 project 可只读，verifiedInput 为 false，缺少声明时不推测单位或动作。
- `observe` 和 `report` 都返回 `activeControls:[{seq,tMs,command}]`，从截至游标实际发生的 CONTROL 提取仍在生效的端口、方向和协议停用，恢复后从列表移除。条件动作以外层 tMs 为实际发生时刻。ARP 清表只记一次动作。线路实际连通看 state.links，程序配置看 bindings，仪表隐藏由 A 本地维护。
- `readings` 每条含 key、name、value、unit、source（runtime 或 program）、programId、meters、nodeId、portId、traceId、seq、tMs、kind。RIP 收到的通告、平台候选值、已采集的函数输出与生效表项分别为 `RIP_RX.advertised`、`RIP_RX.candidate`、`RIP_RX.decisionMetric`、`ROUTE.metric`，按 prefix、entry 定位。自定义读数为 `reading.版本ID.信号键`。同单位且 meters 兼容再叠加，换仪表不重跑。专用图形从同一事件取真实字段，禁止补算算法输出。
- `offset` 是从 0 开始的读数偏移，limit 默认及最大 2000，最小 1。按 `page.nextOffset` 继续，null 表示读完，total 是筛选后的总读数。分页不改变状态、计数与证据。capture 表示采集开关和参与协议，signals 含声明、单位、状态、样本数。notParticipating、notCollected、noSamples、measured 分开，measured 的 value 可以为 0。未参与项在指定 nodeId 时列出。
- `counts` 按事件类别计数，`evidence.kinds.TX` 等数组直接索引到消息的 events[seq-1]，traces 按 traceId 分组，reasons 按类别和原因列出 seqs。totals 分列 sent、delivered、blocked、fragments、nativeOutputs、wireDrops、lost、unfinished。原始 LOST 中 reason 为 observation_end 的归到 unfinished。旁听丢副本不能当成业务丢失。整轮 PDF 使用省略游标与筛选的汇总，局部表标明范围。
- actions 的 group、index 指向预检后的数组。status 为 scheduled、waiting、matched、notTriggered、outsideWindow、preheat、applied、partial、blocked 或 unchanged。dueMs、triggerSeq、causeSeq 无依据时为 null。seqs 为执行事件，effects 为后续实测影响。管理操作执行但无实际受影响对象时 effects 为空。故障选择器另以 group=faults、kind、selector、status、seqs 返回。
- `compare` 接受 v2 记录或可读旧回放。返回 differences（计算输入变更，按稳定 ID 定位，源码仅摘要）、initialDifferences、verifiedInputs、singleVariable 和 variable。每侧独立给出 cursor、capture、counts、totals、evidence。commonPrefix 是起点相同的连续相等事件数。只有 canSkipPrefix 为 true 才可从下一条开始播放。配置或旧条件改变、版本不符、证据不完整均应从头展示。

### 指定接口与分层封装

显式网络的 Flow 可带 `sourcePortId`、`targetPortId`，类型 Id 或 null。只有一个端口时可省略，多端口必须指定。路由器可作为 IPv4 数据报、UDP 的发送和接收端，转发报文不会生成本机 UDP 交付。发送口不符合实际选路时报告 `route_egress_mismatch`。DNS、回显及应用扩展业务沿用主机端点。开启 RIP 但无已配置的参与 PPP 口时允许先做低层实验，RIP 接收未选版本则 bindings.mode 为 unbound。具备参与条件后要绑定版本或明确关闭角色。

```json
{"id":"U","source":"PC-A","sourcePortId":"eth0","target":"PC-B","targetPortId":"eth0","dstMac":"02:00:00:00:00:03","startMs":1200,"intervalMs":100,"count":1,"ipBytes":32,"ttl":17,"df":false,"traffic":{"kind":"udp","srcPort":7600,"dstPort":8800,"payload":"01020304"}}
```

`dstMac` 是可选的首跳以太网目的地址。例中应使用本机接入路由器的实际 MAC，内层地址仍取 PC-B 的已配置接口。仅显式网络的 IPv4 或 UDP 且以太网、IPv4 已选配时可传。手填时不生成首跳 ARP 或网关，SUBNET.nextHop 为 null，源端 SPLIT.route 为 null，SEND.data.dstMac 可核对。下游路由器独立选路。自动模式省略 dstMac。纯原始帧依旧走 inputs，不构造虚假的 IP 交付。

### 参数与继承

`GET /api/v2/catalog` 的 parameters 含 name、key、type、group、unit、default、devices、可选的 min/max、values、medium、builtinRole 与 inherit。prepare.configurations 按设备给出 changed（全部改动项数）、advancedChanged（高级改动项数）和 fields，每项含 key、group、portId、default、value、changed、inherited。恢复默认删除该设备下相应键，不改其他设备。数值项可用 `device.R1.rip.periodMs`、`device.A.arp.retries` 等变量做批量预检。settings.periodMs 改变时，继承它的端口与设备不会被重复计成独立变量。

例如未显式选层时，在 `project.runtime` 填入 `{"addressing":"explicit","devices":{"R1":{"rip":{"enabled":true}}}}`，只启动 R1。若手动指定 lab.enabled 含 rip 且仍只允许个别路由器参与，请同时设置 `runtime.ripDefaultEnabled=false`，再逐台覆盖。旧网未填写该字段时保留原有选配行为。

| 设备字段 | 类型与默认 | 作用 |
| --- | --- | --- |
| arp.retries | 0–5，默认 0 次 | 每次 timeoutMs 未收到应答才重试，原请求之外的次数。收到应答或链路断开取消。显式网络的主动 ARP 查询会重新发出请求 |
| rip.triggeredUpdates | 布尔，默认 true | 路由变化时是否额外通告。关闭不影响周期通告、实际路由变化或接收 |
| rip.reverseMode | poison、omit 或 off，默认 poison | 仅内置发送角色。分别表示毒性逆转、水平分割和正常通告。用户自定义发送实现时不允许用此参数覆盖其输出 |
| rip.timeoutMs / garbageMs | 各 1000–60000 ms，默认 12000 / 8000 | 以最后一次有效更新为准，先失效后回收。RIP 的设备和端口选配仍然生效 |

### 版本接入与跨网复用

- 导出返回 `python-lab-protocols` 或 `python-lab-library`，与旧协议库共用格式。对同一 ID、内容和修订重复导入会返回 added=false。冲突时指定新 asId，不替换现有版本。扩展须已在目标网络选择其协议，导入本身不能改变部署或启用状态。外来文件不携带执行授权。
- 例 `assignments:[{"nodeId":"R1","protocol":"rip","role":"receive","programId":"rip-edited"}]`。programId 为 null 表示关闭角色。恢复继承用 `{"nodeId":"R1","protocol":"rip","role":"receive","inherit":true}`，省略 programId。一次 1–512 条。before 和 after 给出当前选配的绑定，旧场景的独立设备覆盖不随之改写，运行前仍要预检实际使用的编排。
- 显式网络中，同一设备使用同一版本的收发回调共享实例，R1 与 R2 以及不同轮次各自初始化。多步独测用 step.instance 指定局部实例名。同名实例上的同一版本可跨回调保留状态，不导入整网运行内存。旧工程及未命名独测保留原有角色作用域。
- 跨快照导入会核对设备类型、端口、介质、接线、条件与版本。只交换一条线的 a/b 顺序不改变物理端点。同 ID 的协议、修订号、名称或源码冲突时拒绝。编排明确引用缺失版本时拒绝。继承网络默认值导致角色不同时，返回预览和警告。A 应展示差异，用户确认后采用副本，取消则保留原草稿。
- `bindingChanges` 逐项列出 nodeId、protocol、role、source、target、missingVersion。source 和 target 为 `{mode,programId}` 或 null，null 表示此侧没有该选配角色。missingVersion 为目标未安装的来源版本 ID，否则为 null。例如 S1 从 bridge-learn-v1 变为 flood 时可先取消并导入缺失版本，接口不会替用户部署。

### 在同一面板独测与带入实际调用

1. POST `/api/v2/calls`。省略 seq 时返回 `{total,offset,calls:[origin]}`，offset 默认 0，limit 默认 500，范围 1–2000。指定从 1 开始的事件号，只有 RIP_RX 同时传从 0 开始的 entry。返回 `{origin,inputs,outputs,observations,trialType,payload}`。origin 含 build、runId、seq、eventSeq、tMs、traceId、nodeId、portId、protocol、role、callback、entry、programId、sourceDigest、reason。多动作共享首次调用序号 seq，eventSeq 含该次返回的全部动作，中间可以穿插下层事件。保存进入面板前原始游标，勿将这个 seq 覆写为返回位置。
2. reason 为 null 时可以独测。其余值为 disabled（未调用）、not_captured（未采输入）、builtin（无用户版本）、missing_context（旧回放缺调用上下文）或 unsupported（旧协议不在本版目录）。这些情况只展示已有证据，trialType、payload 为 null。内置输入可另选兼容的实现作对照。
3. 用户确认后发送 WS 消息 `{v:1,type:trialType,runId:新ID,payload:{...payload,trusted:true}}`。普通角色走 protocol.chain，实验最多 32 步，expect 是原输出，返回 differences。前一步的报文可以用 `{"$from":"call","field":"raw"}` 带入后续字段。扩展沿用 extension.test 的旧双端方式，也接受下述逐次调用。只执行显式列出的回调，无自动收发或触发定时器。
4. 扩展逐次调用含 extensions（本协议和依赖声明）、protocol 和 calls（1–16 次）。每步 programId、callback、meta、values、hex 必填。meta 是实际 API 用的参数，now_ms 单位 ms。VLAN 带 mode、vlans。其他协议带本端和对端地址、端口、原报编号、上下层与开关。on_timer 传 timerKey 字符串，其余省略或 null。只允许 on_send 传非空 values。下例是把第一步第一条 up/down 动作的字节传给第二步的改法，两个索引均从 0 开始。

```js
const test = structuredClone(sendDetail.payload)
const peer = structuredClone(receiveDetail.payload.calls[0])
test.calls.push({ ...peer, hex: '', take: { step: 0, command: 0 } })
```

返回 extension.completed 的 steps 按 inputIndex 对应输入，含 tMs、nodeId、data。data 中的动作、outputs、observations 取自试跑，可与原 outputs 数组及 observations 对照。整网 EXTENSION 在显式网络开启 captureInputs 后用 data.callSeq 分组，首条另有 invocation（meta、timerKey、count）。新试验重新初始化实例，连续步骤按 node_id 和 programId 共享状态。缺少原先状态时允许输出不同，需补前置步骤或从工程重算。

### 程序异常与前段证据

显式网络在真实回调中断时，`run.error.payload` 延续 code、message、path、nodeId、programId、line、column，并按可用性增加 context 和 partial。下面是第二帧进入交换机时发生异常的 context。

```json
{"protocol":"bridge","role":"forward","callback":"on_frame","portId":"p2","traceId":"input-second-1","tMs":202,"evidence":"prefix"}
```

- evidence 为 prefix 时，partial 含 build、inputDigest、initial、lab、events、endMs、warnings 和实际启用的来源、角色字段。endMs 是停止时刻，lab.endMs 是原计划截止时间。没有 metrics，不填充未来事件，不给在途原报补记 LOST。
- 直接把原 run.error 作为 message 交给 `POST /api/v2/observe`，可选携带当时的 project。返回 cursor.interrupted=true、complete=false。seq 仍然从 0 开始。保存本轮输入以便定位版本、修复后另起一轮。中断前段不能作为完整实验记录归档、批量对比或提取调用。
- evidence 为 warmup（零点前失败）、size（证据连同信封超过上限）、unavailable（前段未通过校验）时无 partial。编译、初始化、外部终止、超时等没有已核验现场的情况可没有 context 和 partial。不要推测端口、函数、异常时刻，也不要把旧记录当作此次结果。
- 拒绝信任可继续检查输入、版本及只读回放。断线后重新获取一次性令牌并建立会话，服务不会恢复子进程或自动提交上轮输入。A 保留草稿、来源和执行确认入口。

### 容量与运行前提示

`GET /api/v2/catalog` 的 limits 包含 maxEndMs=90000、maxControls=512、maxPackets=60、maxEvents=50000、maxTasks=100000、maxInputBytes=1048576、maxResultBytes=16777216、timeoutMs=15000。maxPackets 是 flows 和 inputs 合计主动次数，含尚未命中的条件项。控制动作、协议收发、重传与派生帧按实际事件计入窗口和结果上限。每个 controls 列表、合成后的 runtime.controls 和 temporary.actions 最多各 512 项。为兼容旧工程，plans 内的 actions 沿用 v1 链路动作格式和运行预算，可超过 512 项。不能保证所有上限同时用满。

设备、链路、编排、分组、角色分配超限时，HTTP 413 的 detail 含 code=LIMIT、path、message 和 nodeId。第 33 台设备在 prepare 中定位到 `/snapshot/project/nodes`，直接打开快照时定位到 `/project/nodes`。提示给出上限。A 应保留原输入并让用户缩减规模或分轮运行。对应的 5 项拒绝、恢复预检和旧版 513 次链路动作迁移见 `recheck_backend.capacity`。

`prepare.budget` 给出 activeInputs（次数）、endMs（实验截止毫秒，旧版自动窗口为 null）、requestBytes（以 128 个 ASCII 字符的 runId 预留的紧凑 UTF-8 请求字节数）、captureInputs 和 captureBuiltins。建议使用短 ASCII runId，服务仍按实际信封校验。每套编排的采集策略由用户确认。容量不足时显示 LIMIT 原因及调整建议，勿自动关采集或删事件。复测命令见验收记录。

### 打开历史文件与未完成编排

- `files/open` 对快照和旧工程返回 planChecks，逐套给出 `{planId,ready:true,warnings}` 或 `{planId,ready:false,code,path,nodeId,message}`。ready 仅表示输入通过静态预检，没有检查 Python 运行是否成功。path 是合成该编排后的工程路径。个别编排缺端口或版本时保留原文，其余编排可继续使用。空快照返回空数组。
- 基础绑定引用已缺失的程序时，仅供审阅和修复，返回 readOnly 和 warnings。历史回放无法配对源程序时，只在消息自身通过校验后提供独立 message 与 unpairedProject。不要把 unpairedProject 用作 observe 的 project，不能自动用当前版本替代旧版。
- 已识别旧版含研究标注的摘要与无摘要旧回放，保留原消息并标注 verifiedInput=false、canRecompute=false。若需对照请另开原始工程重算。其他不匹配摘要及新版实验记录的任何不一致仍拒绝配对。

### 已验证的通信范围

`observe.communication` 仅查看游标内的事件，含 attempts 和 highest。attempts 每条对应已发生的 SEND、LAB_INPUT 或 BLOCKED，含 id、ordinal、traceId、seq、tMs、nodeId、portId、status、receiptSeqs、returnSeqs、dropSeqs、handoffSeqs，业务终态另有 terminalSeq。status 为 pending、received、resolved、delivered、blocked、lost、unfinished 或 unconfirmed。unconfirmed 表示窗口内没有收到所需回执，不能据此推断丢弃原因。泛洪副本的 dropSeqs 可以与实际接收同时存在。

highest 为每对有向端口按范围分别保留的最高实测层，同一层使用最近一次证据。每条含 source、target（各有 nodeId、portId）、scope、layer、protocol、traceId、seq、tMs。scope 为 traffic（帧或业务实际交付）、handoff（含透明服务或邻接交接）、routing（收到 RIP 通告）或 resolution（学到 ARP 应答）。控制面的证据不能代替业务交付。只看到一个方向时不能推定反向已通。没有证据返回空数组。

VLAN 双向检查用两个不同 ID 的 ethernet 输入，分别填源端口与对端 MAC，第二个按实际安排的时刻发出。通过各输入的 receiptSeqs 回看 LAB_OUTPUT 的 nodeId 和 portId，与用户指定目标核对。需要定位漏放行时用 dropSeqs 和调用中的实际 VLAN meta。nodeId 筛选保留该节点参与的整次输入及其关联序号，最高层仍只列与该节点直接有关的端点。

### PDF 数据和范围

- 把已完成轮次的 project 与原始 message 发给 `report`。不要求保存记录，不发起运行。省略 seq 时 scope 为 round，tMs 为仿真截止时间，lastEventMs 为末事件时间，无事件时为 0。传入 seq（包括 0）时 scope 为 prefix，只统计该序号以前及该条事件。中断前段只走 observe。
- 例 `{project,message,linkId:"L14",route:{nodeId:"R1",prefix:"192.168.20.0/24"}}`。linkId 可省，windows 按真实状态改变分段，同状态重复操作不另开窗口，按原报发出时刻归组。route 可省，routes 按前缀列出实际表项变化。firstRouteSeq 与 routeDelayMs 仅表示对应窗口内该路由首次变更为有效路径，不代表全网收敛。
- conditions 含选配、采集、设置、绑定、配置及可取得的版本摘要。units 约定时间 ms、长度 B、路由度量为跳。metrics.packets 含原报序号和实际路径。未到终态为 pending，截止未交付为 unfinished，不并入真实丢失。echoes 和 dns 的 rttMs 只有收到返回后才有值。splits、reassembled、fragmentRx、losses、evidence、communication 可回查事件。没有原工程时 verifiedInput 为 false，不推断缺失条件。
- 对比 PDF 用 compare 的 differences 和单变量判断，左右分别取 report，曲线用同一 runId 和 seq 的 observe 分页读数。由 A 排版、分页和导出 PDF，输出范围与证据序号应同时标明。

## A 接入前需要处理的基准回放校验

先用 [backend_examples.py](../../../tests/core/backend_examples.py) 输出下列 9 组样例。每次指定新目录。第一条只生成可直接交给 prepare 的请求。第二条适用于已审阅的本地仓库，另外执行样例并导出记录。请求里不包含执行授权。

```powershell
python -m tests.core.backend_examples --out build/prob-requests
python -m tests.core.backend_examples --trusted-local --out build/prob-examples
```

用 `POST /api/v2/files/open` 读取 `{file: 记录对象}`，取返回的 project 和 message。9 组均通过服务配对和只读观察。在 `f94e3a6` 的隔离副本中，将这一对值交给 `new Replay(project, message)`。旧版 checkDraft 和 checkMessage 都接受，但 Replay 只通过 first、direction、flush、rip。另 5 份触发下表 4 类旧校验。不能把 v2 的记录外壳直接当作 v1 工程，也不要删除校验或用旧算法重推结果。

| 样例名与输入 | 基准版问题与位置 | A 应核对的实际事件 |
| --- | --- | --- |
| blocked，无地址时三帧与 UDP 同轮 | [replay.js](../../../studio/src/replay.js#L343) 以计划数量等于 SEND 数校验，报「整轮统计与事件不一致」 | 第 28 条 BLOCKED 在 250 ms，A.eth 缺地址。sent、lost 都是 0，blocked 为 1，nativeOutputs 为 3 |
| port，0 ms 停用 S1.p2 | [replay.js](../../../studio/src/replay.js#L57) 只核对原 actions，报「回放中存在工程未配置的通断动作」 | 第 1 条 CONTROL 使第 2 条 LINK 生效。按父序号验证生效链路，保留物理接线 |
| off、recovery，200 ms 停用 B 的 UDP，后者在 450 ms 恢复 | [replay.js](../../../studio/src/replay.js#L289) 只接受设备静态关闭，报「角色未在本机关闭，或关闭事件修改了协议表」 | 第 46 条 PROTOCOL_OFF 的 controlSeq 为 1。恢复后第 48 条 CONTROL 解除停用。两例分别交付 0、1 个原报，绑定未被删除 |
| timed，首个 DELIVER 后 10 ms 停用 B 的 UDP | [lab-evidence.js](../../../studio/src/lab-evidence.js#L92) 缺少 controls 分组，报「存在未经设置的条件触发」 | 第 46 条交付，47 条 TRIGGER 在 264 ms 命中，48 条 CONTROL 在 274 ms 生效，64 条 PROTOCOL_OFF 引用 48 |

新版优先消费 observe 提供的 cursor、state、activeControls、actions、evidence 和 totals。离线读取也应保留原始事件、输入与来源。无法验证时只读并提示限制。以上给出的是基准网页适配位置，不代表新版页面已完成联调。
