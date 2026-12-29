# C 对 A 的源码复核

2026-12-29 · A lab/core 0e18c89，C lab/protocols d49ed34，v1，Windows CPython 3.12.16。
本轮在独立目录组合 A 的 netsim、contracts、tests/core、docs/python-lab 和 C 的三个目录。未修改 A。范围为协议接入、调度、回放、逐包报告、场景预检和打包。建议由 A 在锁定交付版前处理下面两项。合并仍由团队审核。

## 复现

先审核 scenarios 中的本地脚本。在组合源码根目录、按 A 的锁文件准备环境后执行。

~~~powershell
python -m pytest -q tests/core tests/protocols
python -m tests.protocols.review_core --trusted-local
~~~

第一行在上述基线上通过 320 项和 66 个子测试。第二行是独立的复核命令，发现下列问题返回 1，两个检查都符合预期才返回 0。保留在 C 目录，A 修复后可直接复测。

### 1. P0-09 断链后可视在途列表仍包含旧帧

位置为 netsim/report.py 第 79–89 行和第 125 行。lan3 只加 LB 在 255 ms 断开这一项。B 在 250 ms 发 ARP（seq 4），255 ms LINK（seq 5），261 ms WIRE_DROP（seq 8）。游标 4 和 5 的 inFlightTxSeq 均为 [4]，到 8 才清空。按 wire.md 第 3 节，游标 5 应立即为空。影响 B 的逐步回放，实际链路没有错误交付。

建议所有 LINK 都按 linkId 和 epoch 移除旧代帧，无论是否按该线分组。保留原到达时刻的 WIRE_DROP 作因果证据，其他链路在途项不变。以 link_id 缺省、LB、LA 三种参数复测。

### 2. P0-02 缺片回放能和未注入的标准工程配对

位置为 netsim/hardware/observe.py 第 38–91 行。campus 仅加 settings.dropOnce，选择 data 流第 13 报 R2 的 ppp23 第 2 片。产生 injected 及 reassembly_timeout，交付 27 份。把这份回放传给 report，project 却传未经修改的标准组，仍正常返回 27。标准组独立运行交付 28。两次独立运行都正确，风险在于报告误用另一组的证据。

建议 verify_project 核对已注入的 WIRE_DROP 与工程中的 dropOnce、SEND 的流和序号、出口及片序。最少应拒绝未配置却出现 injected 的配对。配置未命中仍允许带告警结束。不要据此声称 v1 可证明所有工程输入完全相同。

## 已核对及待办

- A 的 0e18c89 已修正无路由时路径丢失末跳。第 11、12 报均经过 PC-A、S1、R1。以 DROP 为真实丢弃时刻，以 LOST 为最终结算。
- netsim/package.py 的 _smoke 实际运行 d2-lan-probe。它验证了基础联调流程，不能证明正式协议包已被可执行程序加载。D6 必须另跑 --stack protocols，检查 build 和校园网首尾一致性。B 的 studio/dist 未交付，本轮未做正式集成包验收。
- v1 没有缓存单片的独立事件。B 可关联 RX、REASSEMBLED 和 DROP；若须逐帧更新重组表，请 A 先修订契约。C 不单独添加事件类型。
