# M16、M17 浏览器输出

A 552c2fb · B 4cce656 · C 2435814。所有命令均以退出码 0 结束。下列输出来自组装后的测试目录，源码服务和解压版使用独立浏览器会话。

## A 的场景脚本，组合源码页

```text
已核对 5 类场景， 10 组单变量回放和逐包配对
M16 空白与五种预设通过
M17 10 组对照和自定义工程通过，工程内容与一步撤销一致
msedge 159.0.4402.78 · 页面无脚本异常或外部请求
```

## A 的场景脚本，解压版页面

```text
已核对 5 类场景， 10 组单变量回放和逐包配对
M16 空白与五种预设通过
M17 10 组对照和自定义工程通过，工程内容与一步撤销一致
msedge 159.0.4402.78 · 页面无脚本异常或外部请求
```

## 工作台和教学回放

```text
离线五场景、三片在途、逐跳回退、条件对比及桌面和窄屏布局通过
空白建网、预算、端口删除与撤销、改线、保存和重开通过
离线 CodeMirror、纯文本降级、源码审阅、时间游标、旧回放、窄屏布局通过
msedge 159.0.4402.78 · 页面无脚本异常或外部请求
```

## 离线协议库

```text
离线 M01–06、M11 · 17 个回调、源码版本、应答三态、回放与拓扑复用通过
msedge 159.0.4402.78 · 页面无脚本异常或外部请求
```

## 对照入口、撤销、窄屏与跨工程检查

```text
M16 · 直连与交换缺失程序提示、换用拓扑、撤销重做、取消和未保存保护通过
M17 · 游标回退、丢片选择、过期记录、返回基线和窄屏通过
M17 · 跨工程比较需明确选择，更换后不继承确认，全部操作未发送运行消息
msedge 159.0.4402.78 · 页面无脚本异常或外部请求
```

## 对象引用、回放导入、标题与取消

```text
X-02 · 换用拓扑、移动、连续撤销、重做、冻结回放和建议文件名一致
X-06 · 取消同一录制和其他录制后页面、游标、信任、角色与草稿不变
X-05 · 单条和递归对象重排均不产生伪差异
X-03、X-04 · 离线未知装配只读回看，不可固定或导出。虚构路径不覆盖旧结果
msedge 159.0.4402.78 · 页面无脚本异常或外部请求
```

## 源码服务，单变量对照

```text
protocols-v1 16 条事件 1 1 0 0
protocols-v1 11 条事件 1 0 1 0
单变量对照通过 quiet /protocols/roles/arp/responder data · 1
protocols-v1 34 条事件 2 2 0 0
protocols-v1 43 条事件 2 2 0 0
单变量对照通过 lan3-flood /nodes/S1/bindings/bridge flow-A-B · 1
protocols-v1 44 条事件 1 1 0 0
protocols-v1 33 条事件 1 0 1 0
单变量对照通过 ttl1 /flows/data/ttl data · 1
protocols-v1 14 条事件 1 0 1 0
单变量对照通过 mask16 /nodes/PC-A/ports/eth0/bits data · 1
protocols-v1 1264 条事件 30 28 2 30
protocols-v1 1254 条事件 30 27 3 30
单变量对照通过 missing /settings/dropOnce data · 13
protocols-v1 936 条事件 30 18 12 0
单变量对照通过 campus-reject /nodes/R1/bindings/rip data · 13
protocols-v1 1014 条事件 30 28 2 0
单变量对照通过 mtu1500 /nodes/R2/ports/ppp23/mtu data · 13
protocols-v1 1004 条事件 30 18 12 0
单变量对照通过 df /flows/data/df data · 13
protocols-v1 1128 条事件 5 3 2 3
protocols-v1 1107 条事件 5 2 3 3
单变量对照通过 program-missing /settings/dropOnce split · 1
protocols-v1 938 条事件 5 0 5 0
单变量对照通过 program-quiet /protocols/roles/arp/responder normal · 1
protocols-v1 36 条事件 2 2 0 0
protocols-v1 38 条事件 2 1 1 0
protocols-v1 2012 条事件 30 30 0 90
protocols-v1 2002 条事件 30 29 1 90
扩展校园网 · H2 到 PC-B 断线前、断线中、恢复后 10/12/8 份同路径交付。仅原报 11 第 2 片被丢弃后重组超时
M16、M17 · 19 轮真实运行， 12 组逐包核对，自建双向业务流一步撤销通过
msedge 159.0.4402.78 · 页面无脚本异常或外部请求
```

## 解压版服务，单变量对照

```text
protocols-v1 16 条事件 1 1 0 0
protocols-v1 11 条事件 1 0 1 0
单变量对照通过 quiet /protocols/roles/arp/responder data · 1
protocols-v1 34 条事件 2 2 0 0
protocols-v1 43 条事件 2 2 0 0
单变量对照通过 lan3-flood /nodes/S1/bindings/bridge flow-A-B · 1
protocols-v1 44 条事件 1 1 0 0
protocols-v1 33 条事件 1 0 1 0
单变量对照通过 ttl1 /flows/data/ttl data · 1
protocols-v1 14 条事件 1 0 1 0
单变量对照通过 mask16 /nodes/PC-A/ports/eth0/bits data · 1
protocols-v1 1264 条事件 30 28 2 30
protocols-v1 1254 条事件 30 27 3 30
单变量对照通过 missing /settings/dropOnce data · 13
protocols-v1 936 条事件 30 18 12 0
单变量对照通过 campus-reject /nodes/R1/bindings/rip data · 13
protocols-v1 1014 条事件 30 28 2 0
单变量对照通过 mtu1500 /nodes/R2/ports/ppp23/mtu data · 13
protocols-v1 1004 条事件 30 18 12 0
单变量对照通过 df /flows/data/df data · 13
protocols-v1 1128 条事件 5 3 2 3
protocols-v1 1107 条事件 5 2 3 3
单变量对照通过 program-missing /settings/dropOnce split · 1
protocols-v1 938 条事件 5 0 5 0
单变量对照通过 program-quiet /protocols/roles/arp/responder normal · 1
protocols-v1 36 条事件 2 2 0 0
protocols-v1 38 条事件 2 1 1 0
protocols-v1 2012 条事件 30 30 0 90
protocols-v1 2002 条事件 30 29 1 90
扩展校园网 · H2 到 PC-B 断线前、断线中、恢复后 10/12/8 份同路径交付。仅原报 11 第 2 片被丢弃后重组超时
M16、M17 · 19 轮真实运行， 12 组逐包核对，自建双向业务流一步撤销通过
msedge 159.0.4402.78 · 页面无脚本异常或外部请求
```

## 源码服务，断线计划与装配核验

```text
protocols-v1 5 条事件 1 0 1 0
protocols-v1 13 条事件 1 1 0 0
X-01 · 旧动作失效。手动重选 L2 后 link_down，删除动作后交付 284 ms
protocols-v1 44 条事件 1 1 0 0
X-03 · 自动和显式 /24、/16 错配、两端自动 IP、保存重开与重算 910 ms 通过
X-03 · 预检期间切换草稿，迟到的响应被丢弃
X-03、X-04 · 实际预检 25 份正常回放、 280 份原报。两种坏路径均拒绝，旧轮 CSV 完整
msedge 159.0.4402.78 · 页面无脚本异常或外部请求
```

## 解压版服务，断线计划与装配核验

```text
protocols-v1 5 条事件 1 0 1 0
protocols-v1 13 条事件 1 1 0 0
X-01 · 旧动作失效。手动重选 L2 后 link_down，删除动作后交付 284 ms
protocols-v1 44 条事件 1 1 0 0
X-03 · 自动和显式 /24、/16 错配、两端自动 IP、保存重开与重算 910 ms 通过
X-03 · 预检期间切换草稿，迟到的响应被丢弃
X-03、X-04 · 实际预检 25 份正常回放、 280 份原报。两种坏路径均拒绝，旧轮 CSV 完整
msedge 159.0.4402.78 · 页面无脚本异常或外部请求
```

## 合成回放服务

```text
d1-synthetic 34 条事件 2 2 0 0
D1 WebSocket 取消、完成、脚本定位和非法端口提示通过
msedge 159.0.4402.78 · 页面无脚本异常或外部请求
```

## 标准场景实连

```text
空白建网、预算、端口删除与撤销、改线、保存和重开通过
protocols-v1 37 条事件 1 1 0 0
从空白手搭三主机，改名、配址和双向发包通过
protocols-v1 34 条事件 2 2 0 0
protocols-v1 43 条事件 2 2 0 0
protocols-v1 34 条事件 2 2 0 0
protocols-v1 43 条事件 2 2 0 0
protocols-v1 44 条事件 1 1 0 0
protocols-v1 33 条事件 1 0 1 0
protocols-v1 14 条事件 1 0 1 0
protocols-v1 1264 条事件 30 28 2 30
protocols-v1 1254 条事件 30 27 3 30
protocols-v1 1014 条事件 30 28 2 0
protocols-v1 1004 条事件 30 18 12 0
protocols-v1 936 条事件 30 18 12 0
protocols-v1 936 条事件 30 18 12 0
protocols-v1 1264 条事件 30 28 2 30
protocols-v1 936 条事件 30 18 12 0
protocols-v1 72 条事件 1 1 0 3
protocols-v1 57 条事件 1 1 0 3
protocols-v1 54 条事件 1 0 1 3
protocols-v1 44 条事件 1 1 0 0
三主机与泛洪、掩码、TTL、选路回退、MTU、DF、缺片、RIP 拒收与恢复均通过
msedge 159.0.4402.78 · 页面无脚本异常或外部请求
```

## 协议库实连

```text
M01 真实回调 · 空画布 request / 自身 skip 通过
protocols-v1 16 条事件 1 1 0 0
protocols-v1 11 条事件 1 0 1 0
protocols-v1 15 条事件 1 1 0 0
protocols-v1 11 条事件 1 0 1 0
M03 / M04 / M11 · 3 帧 154 ms，静默 1500 / 2500 ms，三态与同毫秒回退通过
protocols-v1 37 条事件 2 2 0 0
protocols-v1 50 条事件 1 1 0 0
M05 · 同一份库直连、交换、跨网段交付 1 / 2 / 1，网关和路由器分段查询通过
protocols-v1 10 条事件 1 0 1 0
M11 · 25 ms 断开两主机链路，在途帧立即消失，回退后恢复
protocols-v1 1264 条事件 30 28 2 30
protocols-v1 1264 条事件 30 28 2 30
protocols-v1 1264 条事件 30 28 2 30
protocols-v1 1264 条事件 30 28 2 30
M06 · 全局优先、撤回恢复、无单机绑定运行通过，旧工程全事件一致
protocols-v1 1128 条事件 5 3 2 3
M11 · 全协议整网 5 份原报，17 个真实独立回调，原回放位置保持不变
msedge 159.0.4402.78 · 页面无脚本异常或外部请求
```

## 整网错误与恢复

```text
protocols-v1 34 条事件 2 2 0 0
protocols-v1 34 条事件 2 2 0 0
P0-11 实际语法及回调错误定位、取消、断线与重连、超时和重跑恢复通过
msedge 159.0.4402.78 · 页面无脚本异常或外部请求
```

## 独立回调错误与恢复

```text
protocols-v1 16 条事件 1 1 0 0
protocols-v1 16 条事件 1 1 0 0
M02 / M12 · 未选源码未执行，语法、运行时、非法输出、取消、断开重连、超时和恢复通过
msedge 159.0.4402.78 · 页面无脚本异常或外部请求
```

## H2 离线副本

```text
02-H2-先走R1-全程接通.replay.json 1218 30 份交付，CSV 完整
03-H2-先走R1-断开再恢复.replay.json 1736 27 份交付，CSV 完整
01-H2-按截图接线.replay.json 2012 30 份交付，CSV 完整
04-H2-断开期间丢第二片.replay.json 2002 29 份交付，CSV 完整
H2 实测 4 份独立离线回放，120 份原报，02/03 手动确认两项输入，01/04 单变量定位原报 11。
msedge 159.0.4402.78 · 页面无脚本异常或外部请求
```
