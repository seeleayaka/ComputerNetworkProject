"""Pair recorded measurements with a project without evaluating its programs."""
from math import isfinite

from netsim.wire.common import WireError
from netsim.wire.extensions import fits, interface, tcp_fault, tcp_service_fault


class ReadingCheck:
    def __init__(self, project, events):
        self.capture = bool(project["settings"].get("captureInputs"))
        self.explicit = (project.get("runtime") is not None
                         and project["runtime"].get("addressing", "explicit") == "explicit")
        self.nodes = {n["id"]: n for n in project["nodes"]}
        self.items = {x["id"]: x for x in project.get("extensions", [])}
        programs = [*project.get("programs", []), *(project.get("protocols") or {}).get("programs", [])]
        programs.extend(p for item in self.items.values() for p in item["programs"])
        self.sources = {p["id"]: p["source"] for p in programs}
        self.specs = {}
        self.flows = {}
        self.events = events
        self.faults = {}

    def _spec(self, version, path):
        if version not in self.sources:
            raise WireError(path, "读数缺少对应的程序版本")
        if version not in self.specs:
            self.specs[version] = interface(self.sources[version], path)
        return self.specs[version]

    def _validate_readings(self, data, path):
        if "observations" not in data:
            return
        if not self.capture or not data["observations"]:
            raise WireError(path, "读数为空或未开启采集")
        spec = self._spec(data.get("programId"), path)
        declared = {x.key: x.type for x in spec.signals}
        for key, value in data["observations"].items():
            kind = declared.get(key)
            valid = ((kind == "text" and type(value) is str and len(value.encode()) <= 1024)
                     or (kind == "number" and type(value) in (int, float)
                         and abs(value) <= 1e100 and isfinite(value)))
            if not valid:
                raise WireError(path + "/observations/" + key, "读数未声明或类型不符")

    def _extension(self, e, path):
        d, node = e["data"], self.nodes.get(e["nodeId"])
        x = self.items.get(d["protocol"])
        if not x or not node or any(x[k] != d[k] for k in ("layer", "lower", "name")):
            raise WireError(path, "协议标识、名称或层次与工程不符")
        role = d["role"]
        version = node.get("extensionRoles", {}).get(x["id"], {}).get(role, x[role])
        if d["programId"] != version:
            raise WireError(path, "自定义协议的本机版本不符")
        if (d.get("callSeq") is not None) != (self.explicit and self.capture and version is not None):
            raise WireError(path, "调用索引与实际采集配置不符")
        meta = (d.get("invocation") or {}).get("meta")
        if x["lower"] == "bridge":
            vlan = node.get("vlan") or {}
            if vlan.get("protocol") != x["id"] or e["portId"] not in vlan["ports"]:
                raise WireError(path, "未启用对应的交换端口协议")
            if meta and any(meta[k] != v for k, v in vlan["ports"][e["portId"]].items()):
                raise WireError(path, "调用与端口 VLAN 配置不符")
        else:
            flow = self.flows.get(e["traceId"]) or {}
            traffic = flow.get("traffic") or {}
            upper, key = None, traffic.get("protocol")
            while key in self.items and key != x["id"]:
                upper, key = key, self.items[key]["lower"]
            if (traffic.get("kind") != "extension" or key != x["id"]
                    or e["nodeId"] not in (flow["source"], flow["target"])):
                raise WireError(path, "扩展协议不属于本次端点业务")
            if meta and meta["upper"] != upper:
                raise WireError(path, "调用与实际的上层服务不符")
        if not self.capture:
            return
        spec = self._spec(version or x[role], path)
        types = {f.key: f.type for f in spec.fields}
        for side in ("inputs", "outputs"):
            if any(k not in types or not fits(types[k], v) for k, v in d[side]["values"].items()):
                raise WireError(path + "/" + side, "字段不在程序声明中或类型不符")
        if not e["parentSeq"]:
            return
        parent = self.events[e["parentSeq"] - 1]
        a = parent["data"]
        previous = None
        if parent["kind"] == "SEND":
            previous = (a.get("traffic") or {}).get("body", "").lower()
            fields = {f.key: f.initial for f in spec.fields}
            fields.update((a.get("traffic") or {}).get("values", {}))
            if (d["callback"] != "on_send" or x["id"] != (a.get("traffic") or {}).get("protocol")
                    or fields != d["inputs"]["values"]):
                raise WireError(path, "发起程序的字段与发包设置不符")
        elif parent["kind"] == "EXTENSION" and d["callback"] != "on_timer":
            if ((a["action"] == "down" and a["lower"] == x["id"] and d["role"] == "send")
                    or (a["action"] == "up" and x["lower"] == a["protocol"] and d["role"] == "receive")):
                previous = a["outputs"]["hex"]
        elif (parent["kind"] == "PROTOCOL" and a["protocol"] == d["lower"]
              and d["lower"] in ("udp", "ipv4") and a["role"] == "receive"
              and d["callback"] == "on_receive"):
            previous = (a.get("outputs") or {}).get("payload")
        if previous is not None and previous != d["inputs"]["hex"]:
            raise WireError(path + "/inputs/hex", "上游输出和接收输入的字节不符")

    def check(self, e):
        kind, d, trace = e["kind"], e["data"], e["traceId"]
        path = f"/payload/events/{e['seq'] - 1}/data"
        if kind == "RIP_RX":
            for i, row in enumerate(d["entries"]):
                self._validate_readings(row, f"{path}/entries/{i}")
        else:
            self._validate_readings(d, path)
        if kind == "EXTENSION":
            self._extension(e, path)
        if kind not in ("TX", "WIRE_DROP", "RX", "HANDOFF"):
            return
        flow = self.flows.get(trace) or {}
        fault = (flow.get("traffic") or {}).get("fault")
        if (kind == "TX" or d.get("phase") == "send") and fault and trace not in self.faults:
            args = fault, flow["source"], flow["target"], e["nodeId"]
            if (tcp_fault(*args, bytes.fromhex(d["frameHex"])) if kind == "TX" else
                    tcp_service_fault(*args, d["service"], bytes.fromhex(d.get("raw") or ""))):
                self.faults[trace] = e["seq"]
        if kind in ("RX", "WIRE_DROP") or d.get("phase") in ("receive", "drop"):
            reason = d.get("reason", "")
            marked = trace in self.faults and self.faults[trace] == e["parentSeq"]
            if ((reason in ("tcp_first_ack", "tcp_first_data") and not marked)
                    or (marked and reason not in ("injected", "link_changed_in_flight", "tcp_" + fault))):
                raise WireError(path, "TCP 故障与发包设置或实际帧不符")
