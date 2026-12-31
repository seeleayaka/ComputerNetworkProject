"""Optional, bounded experiment plan. Omission preserves the v1 execution path."""
from typing import Annotated, Literal, NotRequired, TypedDict, get_args

from pydantic import Field

from .common import LIMITS, IPv4, Id, Mac, Model, WireError
from .extensions import LAYERS, METERS, Layer

CatalogId = Literal["line", "ethernet", "ppp", "bridge", "vlan", "arp", "ipv4", "icmp", "rip",
                    "udp", "tcp", "dns", "http", "mail", "temperature", "water"]
# A release selects the workbench inputs and the existing services it exposes.
# A saved project can choose an implementation, never supply its own menu or layer.
ENTRIES = {
    "line": dict(layer="physical", name="数字线路", purpose="发送比特与观察波形", input="bits"),
    "ethernet": dict(layer="link", name="以太网", purpose="收发以太网帧", input="ethernet"),
    "ppp": dict(layer="link", name="PPP", purpose="收发 PPP 帧", input="ppp"),
    "bridge": dict(layer="link", name="交换转发", purpose="观察交换机学习", input="ethernet",
                   lower="ethernet", callback=True),
    "vlan": dict(layer="link", name="VLAN", purpose="VLAN 隔离", input="ethernet"),
    "arp": dict(layer="network", name="ARP", purpose="查询 MAC 地址", input="arp",
                lower="ethernet", callback=True),
    "ipv4": dict(layer="network", name="IPv4", purpose="转发与分片", input="flow"),
    "icmp": dict(layer="network", name="ICMP", purpose="回显与差错", input="flow", lower="ipv4", callback=True),
    "rip": dict(layer="network", name="RIP", purpose="路由通告与收敛", input="timer", callback=True),
    "udp": dict(layer="transport", name="UDP", purpose="传送 UDP 数据", input="flow", lower="ipv4"),
    "tcp": dict(layer="transport", name="TCP", purpose="建立连接与重传", input="flow"),
    "dns": dict(layer="application", name="DNS", purpose="查询域名", input="flow", lower="udp"),
    "http": dict(layer="application", name="HTTP", purpose="HTTP 请求", input="flow"),
    "mail": dict(layer="application", name="邮件收发", purpose="发送与收取邮件", input="flow"),
    "temperature": dict(layer="application", name="温度上报", purpose="温度上报", input="flow"),
    "water": dict(layer="application", name="液位采样", purpose="液位采样", input="flow"),
}
if tuple(ENTRIES) != get_args(CatalogId):
    raise ValueError("实验目录与工程协议编号不一致")
CATALOG = {key: spec["layer"] for key, spec in ENTRIES.items()}
REQUIRED = {"bridge": ["ethernet"], "vlan": ["bridge"], "arp": ["ethernet"],
            "rip": ["ipv4", "ppp"], "icmp": ["ipv4"]}
# The implicit carrier is an implementation dependency, not permission to
# schedule an independent input from a layer above the selected goal.
CARRIERS = {"rip": ["udp"]}
RELEASE = {"layers": CATALOG, "requires": REQUIRED, "carriers": CARRIERS, "meters": METERS,
           "entries": {k: {field: v for field, v in entry.items() if field != "layer"}
                       for k, entry in ENTRIES.items()}}
Bytes = Annotated[str, Field(pattern=r"^(?:[0-9a-fA-F]{2})+$", max_length=4096)]
Payload = Annotated[str, Field(pattern=r"^(?:[0-9a-fA-F]{2})*$", max_length=3000)]
Time = Annotated[int, Field(ge=0, le=90_000)]


class When(TypedDict):
    """One shot. The regular startMs/tMs becomes a delay from this event."""
    event: Literal["learn", "RX", "ROUTE", "SPLIT", "DELIVER", "DROP", "LAB_OUTPUT", "LINK", "RIP_RX", "reply"]
    nth: Annotated[int, Field(ge=1, le=LIMITS["maxEvents"])]
    flowId: NotRequired[Id]
    nodeId: NotRequired[Id]
    portId: NotRequired[Id]
    mac: NotRequired[Mac]
    linkId: NotRequired[Id]


class Bits(TypedDict):
    kind: Literal["bits"]
    payload: Bytes
    # Optionally inject measured samples directly, retaining the expected bits.
    levels: NotRequired[Annotated[str, Field(pattern=r"^(?:[0-9a-fA-F]{2})+$", max_length=8192)]]


class Ethernet(TypedDict):
    kind: Literal["ethernet"]
    dst: Mac
    src: NotRequired[Mac]
    # IEEE 802.3 stores the unpadded data length in the same two octets.
    etherType: Annotated[int, Field(ge=0, le=65535)]
    payload: Payload


class PointToPoint(TypedDict):
    kind: Literal["ppp"]
    payload: Bytes


class RawFrame(TypedDict):
    kind: Literal["raw"]
    raw: Bytes


class Resolve(TypedDict):
    kind: Literal["arp"]
    targetIp: IPv4


Body = Annotated[Bits | Ethernet | PointToPoint | RawFrame | Resolve, Field(discriminator="kind")]


class NativeInput(Model):
    id: Id
    nodeId: Id
    portId: Id
    startMs: Time
    intervalMs: Annotated[int, Field(ge=1, le=90_000)]
    count: Annotated[int, Field(ge=1, le=LIMITS["maxPackets"])]
    when: When | None = None
    body: Body


class LabPlan(Model):
    layer: Layer
    goal: CatalogId | None = None
    enabled: list[CatalogId] = Field(max_length=len(CATALOG))
    inputs: list[NativeInput] = Field(max_length=LIMITS["maxPackets"])
    endMs: int = Field(ge=1, le=90_000)


def participants(enabled):
    # RIP has a mandatory UDP 520 carrier even for a network-layer-only plan.
    return set(enabled).union(*(CARRIERS.get(item, ()) for item in enabled))


def selected(project, protocol):
    return not project.get("lab") or protocol in participants(project["lab"]["enabled"])


def _reply(when, event, sent):
    """Correlate a response with the actual originating flow, never a lower ACK."""
    if not sent or sent["data"]["flowId"] != when.get("flowId") or sent["nodeId"] != event["nodeId"]:
        return False
    traffic = sent["data"].get("traffic") or {}
    data = event["data"]
    if traffic.get("kind") == "extension":
        return (event["kind"] == "EXTENSION" and data["protocol"] == traffic["protocol"]
                and data["action"] == "up")
    return (event["kind"] in ("DNS", "ECHO") and data["phase"] == "returned"
            and event["kind"].lower() == traffic.get("kind"))


def matches(when, event, sent=None):
    kind = when["event"]
    data = event["data"]
    if kind == "reply":
        return _reply(when, event, sent)
    if kind == "learn":
        if event["kind"] != "SWITCH" or not data["learn"]:
            return False
        if "mac" in when and data["srcMac"].lower() != when["mac"].lower():
            return False
    elif kind != event["kind"]:
        return False
    return (all(key not in when or when[key] == event[key] for key in ("nodeId", "portId"))
            and ("linkId" not in when or when["linkId"] == data.get("linkId")))


def _condition(when, path, ports, links):
    if not when:
        return
    if "nodeId" in when and when["nodeId"] not in ports:
        raise WireError(path + "/nodeId", "触发设备不存在")
    if "portId" in when and when["portId"] not in ports.get(when.get("nodeId"), {}):
        raise WireError(path + "/portId", "请指定触发设备及其已有端口")
    if "mac" in when and when["event"] != "learn":
        raise WireError(path + "/mac", "MAC 条件仅用于交换机学习")
    if "linkId" in when and (when["linkId"] not in links or when["event"] not in ("RX", "LINK")):
        raise WireError(path + "/linkId", "链路条件需要收帧或通断事件及已有链路")
    if when["event"] == "LINK" and "nodeId" in when:
        raise WireError(path + "/nodeId", "通断事件按链路选择")


def check_lab(project, nodes, links, ports):
    lab = project.lab
    if not lab:
        for collection in ("actions", "flows"):
            for i, item in enumerate(getattr(project, collection)):
                if item.when:
                    raise WireError(f"/{collection}/{i}/when", "条件触发需要设置实验目标和截止时间")
        return
    enabled = set(lab.enabled)
    if not any(CATALOG[p] == lab.layer for p in enabled):
        raise WireError("/lab/enabled", "请至少选择一个本层协议")
    if lab.goal and (lab.goal not in enabled or CATALOG[lab.goal] != lab.layer):
        raise WireError("/lab/goal", "测试目标必须在本层且已选配")
    if lab.goal == "vlan" and not any(n.vlan for n in nodes.values() if n.type == "switch"):
        raise WireError("/lab/goal", "请先在交换机端口配置 VLAN，再运行隔离实验")
    if len(enabled) != len(lab.enabled):
        raise WireError("/lab/enabled", "协议不能重复选配")
    for i, protocol in enumerate(lab.enabled):
        if LAYERS.index(CATALOG[protocol]) > LAYERS.index(lab.layer):
            raise WireError(f"/lab/enabled/{i}", "所选协议高于本次实验的最高层")
    if lab.layer in ("physical", "link") and project.settings["warmupMs"]:
        raise WireError("/settings/warmupMs", "物理层和链路层实验无需网络预热")
    if sum(t.count for t in (*project.flows, *lab.inputs)) > LIMITS["maxPackets"]:
        raise WireError("/lab/inputs", "本层输入和流量合计不能超过 60 次", "LIMIT")

    def require(protocol, path):
        if protocol not in enabled:
            raise WireError(path, f"此项需要选配 {protocol} 协议")

    ids = {flow.id for flow in project.flows}
    for group, items in (("flows", project.flows), ("lab/inputs", lab.inputs), ("actions", project.actions)):
        for i, item in enumerate(items):
            rule = item.when
            if not rule:
                continue
            if rule["event"] == "reply":
                if (rule.get("flowId") not in ids or group == "flows" and rule["flowId"] == item.id
                        or rule.keys() - {"event", "nth", "flowId"}):
                    raise WireError(f"/{group}/{i}/when", "请指定另一条业务的发起端收到响应后触发")
            elif "flowId" in rule:
                raise WireError(f"/{group}/{i}/when/flowId", "来源业务仅适用于收到响应")
    for i, task in enumerate(lab.inputs):
        path = f"/lab/inputs/{i}"
        if task.id in ids:
            raise WireError(path + "/id", "实验输入标识重复")
        ids.add(task.id)
        port = ports.get(task.nodeId, {}).get(task.portId)
        if not port:
            raise WireError(path + "/portId", "实验输入端口不存在", nodeId=task.nodeId)
        body = task.body
        kind = body["kind"]
        if kind == "ethernet" and body["etherType"] < 1536 and body["etherType"] * 2 != len(body["payload"]):
            raise WireError(path + "/body/etherType", "802.3 长度应等于填充前载荷字节数，以太网 II 类型应从 0600 开始")
        if kind == "ethernet" and body.get("src") and int(body["src"][:2], 16) & 1:
            raise WireError(path + "/body/src", "源 MAC 应为单播地址")
        if kind != "bits" and nodes[task.nodeId].type == "switch":
            raise WireError(path + "/nodeId", "请从主机或路由器发出帧")
        if kind in ("ethernet", "arp") and port.medium != "ethernet" or kind == "ppp" and port.medium != "ppp":
            raise WireError(path + "/portId", "输入与端口介质不匹配")
        if kind == "bits" and "levels" in body and len(body["levels"]) not in (
                len(body["payload"]), 2 * len(body["payload"])):
            raise WireError(path + "/body/levels", "每个信息位需要一个或两个样值")
        require({"raw": port.medium, "bits": "line"}.get(kind, kind), path)
        if kind == "arp":
            require("ethernet", path)
        _check_time(task, path, lab, ports, links)
    for i, flow in enumerate(project.flows):
        path = f"/flows/{i}"
        traffic = flow.traffic or {"kind": "udp"}
        kind = traffic["kind"]
        protocol = traffic.get("protocol") if kind == "extension" else "icmp" if kind == "echo" else kind
        require(protocol, path)
        if "fault" in traffic and "tcp" not in enabled:
            raise WireError(path + "/traffic/fault", "请选配 TCP 或取消数据段和确认丢失故障")
        _check_time(flow, path, lab, ports, links)
    for i, action in enumerate(project.actions):
        path = f"/actions/{i}"
        _condition(action.when, path + "/when", ports, links)
        if action.tMs > lab.endMs or action.when and action.tMs < 0:
            raise WireError(path + "/tMs", "动作超出实验时间范围")
    if "ethernet" in enabled and "bridge" not in enabled:
        # Frames hitting a physical switch need a real forwarding decision.
        # A separate, unconnected switch or a raw bit test imposes no role.
        sending = {(t.nodeId, t.portId) for t in lab.inputs if t.body["kind"] in ("ethernet", "raw", "arp")}
        network = ("ipv4" in enabled and project.flows) or ("arp" in enabled and not project.settings["coldArp"])
        for link in project.links:
            for end, peer in ((link.a, link.b), (link.b, link.a)):
                if getattr(nodes.get(peer.nodeId), "type", None) != "switch":
                    continue
                if (end.nodeId, end.portId) in sending or network and getattr(nodes.get(end.nodeId), "type", None) != "switch":
                    raise WireError("/lab/enabled", f"帧经过交换机 {peer.nodeId}，请选配交换转发",
                                    nodeId=peer.nodeId)
    for item, dependencies in REQUIRED.items():
        if item in enabled:
            for dep in dependencies:
                require(dep, "/lab/enabled")


def _check_time(item, path, lab, ports, links):
    _condition(item.when, path + "/when", ports, links)
    if item.startMs + (item.count - 1) * item.intervalMs > lab.endMs:
        raise WireError(path + "/startMs", "末次输入晚于实验截止时间")
