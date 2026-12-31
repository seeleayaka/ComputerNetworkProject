"""A finite set of physical or traffic controls. No user-provided object paths."""
from copy import deepcopy
from dataclasses import dataclass

from netsim.wire import LIMITS, WireError
from netsim.wire.extensions import TYPES, interface
from netsim.wire.runtime import PARAMETERS


@dataclass(frozen=True)
class Variable:
    id: str
    label: str
    unit: str
    low: int
    high: int
    path: tuple
    initial: int | None = None

    def _owner(self, project, *, create=False):
        target = project
        for part in self.path[:-1]:
            if isinstance(target, dict) and part not in target:
                if not create:
                    return {}
                target[part] = {}
            target = target[part]
        return target

    def describe(self, project):
        current = self._owner(project).get(self.path[-1], self.initial)
        return dict(id=self.id, label=self.label, unit=self.unit, min=self.low, max=self.high,
                    current=int(current))

    def inherited(self, project):
        return self.path[-1] not in self._owner(project)

    def derive(self, project, value, index):
        if not self.low <= value <= self.high:
            raise WireError(f"/study/sweep/values/{index}",
                            f"第 {index + 1} 组的{self.label}范围为 {self.low} 至 {self.high} {self.unit}".strip())
        result = deepcopy(project)
        owner = self._owner(result, create=True)
        key = self.path[-1]
        owner[key] = bool(value) if type(owner.get(key)) is bool else value
        return result


def _inputs(project, i, flow, traffic):
    # Resolve the actual sending version. An imported study never supplies
    # attribute paths and cannot set an output, text field or program source.
    item = next(x for x in project["extensions"] if x["id"] == traffic["protocol"])
    source = next((n for n in project["nodes"] if n["id"] == flow["source"]), {})
    role = source.get("extensionRoles", {}).get(item["id"], {})
    version = role.get("send", item["send"])
    if version is None:
        return
    program = next(p for p in item["programs"] if p["id"] == version)
    fields = interface(program["source"]).fields
    for f in sorted(fields, key=lambda f: not f.unit and f.scale == 1):
        if f.access != "input" or f.type not in TYPES:
            continue
        label = f'{item["name"]} · {f.name} · 流 {flow["id"]}'
        if f.scale != 1:
            label += f"（原值 × {f.scale:g} {f.unit}）"
        yield Variable(f'flow.{flow["id"]}.input.{f.key}', label, f.unit if f.scale == 1 else "",
                       *TYPES[f.type], ("flows", i, "traffic", "values", f.key), f.initial)


def variables(project):
    # Resolve IDs on this particular baseline, so reordering nodes, ports, links
    # or flows does not change the meaning of a saved plan.
    lab = project.get("lab")
    native = lab["inputs"] if lab else []
    for i, node in enumerate(project["nodes"]):
        if node["type"] == "switch" or lab and "ipv4" not in lab["enabled"]:
            continue
        for j, port in enumerate(node["ports"]):
            key = node["id"] + "." + port["id"]
            yield Variable(f"port.{key}.mtu", f"{key} 出口 MTU", "B", 68, 1500,
                           ("nodes", i, "ports", j, "mtu"))
    for i, link in enumerate(project["links"]):
        key = link["id"]
        for field, label, unit, low, high in (
            ("delayMs", "传播时延", "ms", 0, 1000),
            ("rateKbps", "速率", "kbit/s", 1, 100_000),
            ("up", "初始连通（0 断开，1 接通）", "", 0, 1),
        ):
            yield Variable(f"link.{key}.{field}", f"链路 {key} {label}", unit, low, high,
                           ("links", i, field))
    total = sum(f["count"] for f in [*project["flows"], *native])
    for i, task in enumerate(native):
        key = task["id"]
        for field, label, low, high in (
            ("count", "次数", 1, LIMITS["maxPackets"] - total + task["count"]),
            ("startMs", "触发延时" if task.get("when") else "开始时刻", 0, lab["endMs"]),
            ("intervalMs", "输入间隔", 1, 90_000),
        ):
            yield Variable(f"input.{key}.{field}", f"输入 {key} {label}", "次" if field == "count" else "ms",
                           low, high, ("lab", "inputs", i, field))
    for i, action in enumerate(project["actions"] if lab else ()):
        label = "触发延时" if action.get("when") else "发生时刻"
        yield Variable(f"action.{i}.tMs", f'{action["linkId"]} · 动作 {i+1} {label}', "ms", 0, lab["endMs"],
                       ("actions", i, "tMs"))
    for i, flow in enumerate(project["flows"]):
        key = flow["id"]
        traffic = flow.get("traffic") or {}
        if traffic.get("kind") == "extension":
            yield from _inputs(project, i, flow, traffic)
        for field, label, unit, low, high in (
            ("ipBytes", "IP 总长", "B", 32, 1500),
            ("ttl", "初始 TTL", "", 1, 255),
            ("df", "禁止分片（0 允许，1 禁止）", "", 0, 1),
            ("count", "原报数", "个", 1, LIMITS["maxPackets"] - total + flow["count"]),
            ("startMs", "首发时刻", "ms", 0, 90_000),
            ("intervalMs", "发送间隔", "ms", 1, 90_000),
        ):
            # An explicit payload or name fixes the total length. Changing
            # either alongside the length would silently introduce a second variable.
            if field == "ipBytes" and (traffic.get("kind") in ("dns", "extension") or "payload" in traffic):
                continue
            yield Variable(f"flow.{key}.{field}", f"流 {key} {label}", unit, low, high,
                           ("flows", i, field))
        if traffic.get("kind") == "echo":
            yield Variable(f"flow.{key}.reply", f"流 {key} 回显应答（0 关闭，1 开启）", "", 0, 1,
                           ("flows", i, "traffic", "reply"))
    if lab and not {"rip", "arp"} & set(lab["enabled"]):
        return
    runtime = project.get("runtime")
    if lab and runtime is not None and runtime.get("addressing", "explicit") == "explicit":
        for node in project["nodes"]:
            for spec in PARAMETERS:
                protocol, key = spec["key"].split(".")
                if (spec["type"] != "integer" or node["type"] not in spec["devices"]
                        or protocol not in lab["enabled"]):
                    continue
                default = project["settings"]["periodMs"] if spec.get("inherit") else spec["default"]
                owner = node["id"]
                yield Variable(f"device.{owner}.{spec['key']}", f"{owner} · {spec['name']}", spec["unit"],
                               spec["min"], spec["max"], ("runtime", "devices", owner, protocol, key), default)
        if "rip" in lab["enabled"]:
            yield Variable("settings.periodMs", "RIP 默认通告周期", "ms", 1000, 4000, ("settings", "periodMs"))
        yield Variable("settings.warmupMs", "预热时长", "ms", 0, 10000, ("settings", "warmupMs"))
        return
    yield Variable("settings.periodMs", "RIP 通告周期", "ms", 1000, 4000, ("settings", "periodMs"))
    yield Variable("settings.warmupMs", "预热时长", "ms", 0, 10000, ("settings", "warmupMs"))
    yield Variable("settings.coldArp", "ARP 冷启动（0 预热，1 冷启动）", "", 0, 1, ("settings", "coldArp"))
