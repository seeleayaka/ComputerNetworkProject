"""Measurements over verified events. Each non-empty sample points into its own replay."""
from dataclasses import dataclass
from operator import eq, ge, gt, le, lt, ne

from netsim.wire import WireError
from netsim.wire.extensions import interface
from netsim.wire.library import active_roles


@dataclass(frozen=True)
class Metric:
    label: str
    unit: str
    description: str
    node: bool = False
    packet: bool = True


METRICS = {
    "delivered": Metric("交付原报", "个", "目的主机已交付的原报，未计应答是否返回。"),
    "lost": Metric("丢失原报", "个", "结束前以 LOST 结算的原报。"),
    "sent": Metric("发出原报", "个", "业务流发出的原报，不含控制报文。"),
    "pending": Metric("待结算原报", "个", "完整轮次应全部结算。"),
    "deliveryRate": Metric("交付率", "%", "交付数 ÷ 发送数 × 100。没有原报时无样本。"),
    "meanDelayMs": Metric("平均交付时延", "ms", "已交付原报从 SEND 至 DELIVER 的平均耗时。"),
    "fragments": Metric("产生分片", "片", "合计每次 SPLIT 的输出片数。未分片的原报计 0。"),
    "splits": Metric("分片操作", "次", "执行 SPLIT 的次数。一次操作可产生多片。", True),
    "firstLength": Metric("首个输出包长", "B", "首次转发或分片的第一个 IPv4 输出总长，包含首部。", True),
    "secondOffset": Metric("第二片偏移", "×8 B", "首次分片的第二片偏移字段。未分片时无样本。", True),
    "reassembled": Metric("重组完成", "次", "REASSEMBLED 事件次数。", True),
    "icmpReceived": Metric("收到 ICMP 差错", "次", "收到的 ICMP 差错，不含只在本地生成的通知。", True),
    "dnsReturned": Metric("DNS 收到回答", "次", "客户端接收的肯定与否定回答总数。", True),
    "dnsAnswered": Metric("DNS 返回地址", "次", "客户端收到非空 IPv4 地址的次数。", True),
    "dnsMatched": Metric("DNS 地址正确", "次", "返回的非空地址与该流配置的 IPv4 地址相同。", True),
    "dnsNegative": Metric("DNS 否定回答", "次", "返回了否定回答。没有返回报文时不计。", True),
    "dnsRttMs": Metric("DNS 平均往返时间", "ms", "从发出原报到客户端接收回答，含否定回答。", True),
    "echoReturned": Metric("回显应答返回", "次", "请求方收到回显应答的次数。", True),
    "echoRttMs": Metric("回显平均往返时间", "ms", "从发出原报到请求方收到回显应答。", True),
    "ripTx": Metric("RIP 发出通告", "次", "RIP_TX 事件次数，可只观察一台路由器。", True, False),
    "ripRx": Metric("RIP 收到通告", "次", "RIP_RX 事件次数。", True, False),
    "routeChanges": Metric("路由表处理", "次", "全部 ROUTE 事件，包含直连、刷新和撤销。", True, False),
    "linkChanges": Metric("链路状态变化", "次", "观测窗内生效的 LINK 事件。", False, False),
    "tx": Metric("发出帧", "帧", "TX 事件。未限定业务流时包括控制报文。", True),
    "rx": Metric("收到帧", "帧", "RX 事件。接收帧不代表上层处理成功。", True),
    "maxQueueMs": Metric("最大发送排队时间", "ms", "所有已发送帧中最大的出口排队耗时。", True),
    "wireDrops": Metric("传输中丢帧", "帧", "WIRE_DROP 事件，不计协议拒收。", True),
    "arp": Metric("ARP 处理", "次", "ARP 事件数，包括查询、学习和缓存使用。", True),
    "switch": Metric("交换决策", "次", "交换机 SWITCH 事件数。", True),
    "protocolOff": Metric("协议停用", "次", "PROTOCOL_OFF 事件数。", True),
    "udpAccepted": Metric("UDP 接受", "次", "UDP 接收角色返回 accept 的次数。使用内置处理时需采集内置调用。", True),
    "udpDropped": Metric("UDP 拒收", "次", "UDP 接收角色返回 drop 的次数。使用内置处理时需采集内置调用。", True),
}

_KINDS = {
    "splits": "SPLIT", "reassembled": "REASSEMBLED", "ripTx": "RIP_TX", "ripRx": "RIP_RX",
    "routeChanges": "ROUTE", "linkChanges": "LINK", "tx": "TX", "rx": "RX", "arp": "ARP",
    "wireDrops": "WIRE_DROP", "switch": "SWITCH", "protocolOff": "PROTOCOL_OFF",
}
_OPS = {"==": eq, "!=": ne, ">": gt, "<": lt, ">=": ge, "<=": le}


def metrics_for(project):
    """Offer only numeric readings declared by configured program versions."""
    metrics = METRICS.copy()
    if project.get("lab"):
        metrics.update(
            labInput=Metric("本层输入", "次", "实际执行的输入，不计未触发的计划。", True),
            labOutput=Metric("本层交付", "次", "每个收到解码结果的端口各计一次。", True),
            labLearn=Metric("学习源地址", "次", "交换决定中 learn 为真。", True),
            labForward=Metric("选中出口", "个", "交换转发决定中选定端口的合计数。", True),
            labFiltered=Metric("目的地址不符", "次", "只计旁路主机的 MAC 过滤。", True),
            labTrigger=Metric("条件已触发", "次", "匹配成功的条件，含延时超过观察窗口的条件。", False, False),
        )
    for x in project.get("extensions", []):
        versions = {x["send"], x["receive"]}
        for node in project["nodes"]:
            versions.update(node.get("extensionRoles", {}).get(x["id"], {}).values())
        for program in x["programs"]:
            if program["id"] not in versions:
                continue
            for field in interface(program["source"]).signals:
                if field.type != "number":
                    continue
                key = f'reading.{program["id"]}.{field.key}'
                label = f'{x["name"]} · {field.name}'
                if len(versions - {None}) > 1:
                    label += f' · {program["name"]}'
                metrics[key] = Metric(label, field.unit, "所选范围内该版本最后一次记录的数值。没有记录时显示无样本。", True)
    return metrics


def check_scope(project, rules):
    nodes = {n["id"] for n in project["nodes"]}
    native = {f["id"]: f["count"] for f in (project.get("lab") or {}).get("inputs", [])}
    flows = {f["id"]: f["count"] for f in project["flows"]} | native
    metrics = metrics_for(project)
    for i, rule in enumerate(rules):
        path = f"/study/rules/{i}"
        spec = metrics.get(rule["metric"])
        if not spec:
            raise WireError(path + "/metric", "没有这个观测指标")
        if "nodeId" in rule and (not spec.node or rule["nodeId"] not in nodes):
            raise WireError(path + "/nodeId", "此指标不支持所选设备，或设备不存在")
        if "flowId" in rule:
            scoped = rule["flowId"] in native
            metric = rule["metric"]
            if metric.startswith("lab") and not scoped or scoped and not (metric.startswith("lab") or metric in _KINDS):
                raise WireError(path + "/flowId", "本层输入与原报业务不能混用该指标")
            if not spec.packet or rule["flowId"] not in flows:
                raise WireError(path + "/flowId", "此指标不支持所选流，或流不存在")
            if rule.get("ordinal", 1) > flows[rule["flowId"]]:
                raise WireError(path + "/ordinal", "包序号超出这条流的原报数")


def _count(events, note=""):
    return len(events), next(iter(events), None), note or f"命中 {len(events)} 条事件"


def _mean(samples, missing):
    if not samples:
        return None, None, missing
    mean = sum(value for value, _ in samples) / len(samples)
    return round(mean, 3), samples[0][1], f"取 {len(samples)} 个样本的平均值"


def _protocol(name, events, packets, flows, node_id):
    dns = name.startswith("dns")
    kind = "DNS" if dns else "ECHO"
    selected = {key: p for key, p in packets.items()
                if (flows[p["flowId"]].get("traffic") or {}).get("kind") == kind.lower()
                and (node_id is None or flows[p["flowId"]]["source"] == node_id)}
    if not selected:
        return None, None, f"选定范围内没有 {kind} 请求"
    returns = [e for e in events if e["kind"] == kind and e["data"]["phase"] == "returned"
               and e["traceId"] in selected]
    if name.endswith("RttMs"):
        return _mean([(e["tMs"] - selected[e["traceId"]]["sentMs"], e) for e in returns],
                     "未收到回答，无法计算往返时间")
    if name == "dnsMatched":
        matches = [e for e in returns if e["data"]["address"] is not None and
                   e["data"]["address"] == flows[selected[e["traceId"]]["flowId"]]["traffic"]["answerIp"]]
    elif name in ("dnsNegative", "dnsAnswered"):
        matches = [e for e in returns if (e["data"]["address"] is None) == (name == "dnsNegative")]
    else:
        matches = returns
    note = f"发起 {len(selected)} 次，收到 {len(returns)} 次回答，符合 {len(matches)} 次"
    if dns and returns:
        note += "。首个回答为" + (returns[0]["data"]["address"] or "否定回答")
    return len(matches), next(iter(matches or returns), None), note


def _udp(rule, events, packets, flows, project):
    # Hosts process requests, and DNS clients also process the response.
    # Without a flow filter a router can additionally receive RIP over UDP.
    receivers = set()
    for packet in packets.values():
        flow = flows[packet["flowId"]]
        kind = (flow.get("traffic") or {}).get("kind")
        if kind != "echo":
            receivers.add(flow["target"])
        if kind == "dns":
            receivers.add(flow["source"])
    if "flowId" not in rule:
        receivers.update(n["id"] for n in project["nodes"] if n["type"] == "router")
    if "nodeId" in rule:
        receivers.intersection_update([rule["nodeId"]])
    if not receivers:
        return None, None, "此范围没有 UDP 接收端"
    if not project["settings"].get("captureBuiltins"):
        for node in project["nodes"]:
            if node["id"] in receivers and "receive" not in active_roles(project, node).get("udp", {}):
                return None, None, "范围内含未采集的内置 UDP 接收端，请开启协议输入和内置处理采集后重跑"
    action = "drop" if rule["metric"] == "udpDropped" else "accept"
    matches = [e for e in events if e["kind"] == "PROTOCOL" and e["data"]["protocol"] == "udp"
               and e["data"]["role"] == "receive" and e["data"]["action"] == action]
    coverage = "含内置处理采集" if project["settings"].get("captureBuiltins") else "选定端点采用显式接收配置"
    return _count(matches, f"命中 {len(matches)} 次，{coverage}")


def measure(rule, payload, flows, project):
    name = rule["metric"]
    packets = {p["traceId"]: p for p in payload["metrics"]["packets"]
               if ("flowId" not in rule or p["flowId"] == rule["flowId"])
               and ("ordinal" not in rule or p["ordinal"] == rule["ordinal"])}
    selected = {e["traceId"] for e in payload["events"] if e["kind"] == "LAB_INPUT"
                and e["data"]["inputId"] == rule.get("flowId")
                and ("ordinal" not in rule or e["data"]["ordinal"] == rule["ordinal"])}
    events = [e for e in payload["events"]
              if ("flowId" not in rule or e["traceId"] in packets or e["traceId"] in selected)
              and ("nodeId" not in rule or e["nodeId"] == rule["nodeId"])]
    if name.startswith("reading."):
        _, version, key = name.split(".")
        for event in reversed(events):
            data = event["data"]
            if (event["kind"] == "EXTENSION" and data["programId"] == version
                    and key in data.get("observations", {})):
                return data["observations"][key], event, f'{event["nodeId"]} · 最后一次读数'
        return None, None, "没有匹配的程序读数，请检查版本、设备、业务与采集设置"
    if name.startswith("lab"):
        kind = {"labInput": "LAB_INPUT", "labOutput": "LAB_OUTPUT", "labTrigger": "TRIGGER",
                "labLearn": "SWITCH", "labForward": "SWITCH", "labFiltered": "DROP"}[name]
        hits = [e for e in events if e["kind"] == kind]
        if name == "labForward":
            count = sum(len(e["data"]["outputs"]) for e in hits)
            return count, next(iter(hits), None), f"{len(hits)} 次交换决策，共选择 {count} 个出口"
        if name == "labLearn":
            hits = [e for e in hits if e["data"]["learn"]]
        if name == "labFiltered":
            hits = [e for e in hits if e["data"]["reason"] == "mac_filter"]
        return _count(hits)
    if name in _KINDS:
        return _count([e for e in events if e["kind"] == _KINDS[name]])
    if name.startswith(("dns", "echo")):
        return _protocol(name, events, packets, flows, rule.get("nodeId"))
    if name == "icmpReceived":
        return _count([e for e in events if e["kind"] == "ICMP" and e["data"]["phase"] == "received"])
    if name in ("udpAccepted", "udpDropped"):
        return _udp(rule, events, packets, flows, project)
    if name == "maxQueueMs":
        event = max((e for e in events if e["kind"] == "TX"), default=None,
                    key=lambda e: e["data"]["queuedMs"])
        if not event:
            return None, None, "没有已发送的帧"
        return event["data"]["queuedMs"], event, "取排队时间最长的一帧"
    if name in ("firstLength", "secondOffset"):
        for e in events:
            if e["kind"] in ("SPLIT", "FORWARD"):
                headers = e["data"]["headersOut"]
                if name == "firstLength" and headers:
                    return headers[0]["len"], e, f"该次输出 {len(headers)} 个 IP 包，取第一个总长"
                if name == "secondOffset" and e["kind"] == "SPLIT" and len(headers) > 1:
                    offset = headers[1]["offset"]
                    return offset, e, f"第二片从原载荷的第 {offset * 8} 字节偏移处开始"
        return None, None, "没有第二片" if name == "secondOffset" else "未观察到 IPv4 转发或分片"

    # The following metrics refer to original packets; never count control
    # traffic or a reply as another original packet.
    packets = list(packets.values())
    if name == "fragments":
        split = next((e for e in events if e["kind"] == "SPLIT"), None)
        return sum(p["fragments"] for p in packets), split, f"统计 {len(packets)} 个原报"
    if name in ("sent", "delivered", "lost", "pending"):
        selected = [p for p in packets if name == "sent" or p["status"] == name]
        kind = {"lost": "LOST", "delivered": "DELIVER"}.get(name, "SEND")
        event = next((e for e in events if e["kind"] == kind), None) if selected else None
        if packets and name == "delivered" and not selected:
            cause = next((e for e in events if e["kind"] == "LOST"), None)
            if cause:
                return 0, cause, f"未交付，首个 LOST 原因为 {cause['data']['reason']}"
        return len(selected), event, f"选中 {len(packets)} 个原报，符合 {len(selected)} 个"
    delivered = [p for p in packets if p["status"] == "delivered"]
    arrivals = {e["traceId"]: e for e in events if e["kind"] == "DELIVER"}
    if name == "deliveryRate":
        if not packets:
            return None, None, "未发出原报，交付率无分母"
        evidence = next((e for e in events if e["kind"] == "LOST"), None) or next(iter(arrivals.values()), None)
        return round(100 * len(delivered) / len(packets), 3), evidence, f"交付 {len(delivered)} / {len(packets)}"
    if name == "meanDelayMs":
        return _mean([(p["doneMs"] - p["sentMs"], arrivals[p["traceId"]]) for p in delivered],
                     "没有已交付的原报")
    raise WireError(None, "未知指标")


def evaluate_rules(study, index, project, payload):
    rows = []
    flows = {f["id"]: f for f in project["flows"]}
    metrics = metrics_for(project)
    for rule in study.rules:
        actual, event, note = measure(rule, payload, flows, project)
        metric, op = rule["metric"], rule["op"]
        spec = metrics[metric]
        target = rule.get("expected")
        if isinstance(target, list):
            target = target[index]
        if actual is None:
            status = "missing"
        elif op == "observe":
            status = "observed"
        else:
            status = "pass" if _OPS[op](actual, target) else "fail"
        rows.append(dict(metric=metric, label=spec.label, unit=spec.unit, actual=actual, op=op,
                         expected=target, status=status, seq=event["seq"] if event else None,
                         tMs=event["tMs"] if event else None, note=note))
    checked = {r["status"] for r in rows if r["op"] != "observe"}
    if not checked:
        return ("missing" if all(r["actual"] is None for r in rows) else "observed"), rows
    return next(s for s in ("fail", "missing", "pass") if s in checked), rows
