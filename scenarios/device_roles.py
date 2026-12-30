"""Small, editable device-role lessons. Generate the fault pairs in a new directory."""
import argparse
import json
from pathlib import Path

from scenarios.build import ROOT, standard_library


def _library(*ids):
    library = standard_library()
    library["roles"] = {}
    library["programs"] = [p for p in library["programs"] if p["id"] in ids]
    return library


def _lan():
    project = json.loads((ROOT / "contracts/v1/examples/lan3.project.json").read_bytes())
    project["settings"].update(coldArp=True, warmupMs=0, captureInputs=True, captureBuiltins=True)
    project.pop("programs", None)
    for node in project["nodes"]:
        node.pop("bindings", None)
    return project


def builtin_pair():
    project = _lan()
    project["nodes"] = [n for n in project["nodes"] if n["id"] in ("A", "B")]
    project["links"] = [dict(id="wire", a=dict(nodeId="A", portId="eth0"),
                             b=dict(nodeId="B", portId="eth0"), rateKbps=1000, delayMs=50, up=True)]
    project["flows"] = [dict(id="data", source="A", target="B", startMs=0,
                             intervalMs=500, count=1, ipBytes=128, ttl=64, df=False)]
    return project


def mixed_lan(*, disable=False):
    project = _lan()
    library = _library("std-bridge", "std-udp")
    base = next(p for p in library["programs"] if p["protocol"] == "udp")
    source = base["source"].replace("class Program:", "class UDP:") + '''

class Program(UDP):
    def __init__(self):
        self.accepted = 0

    def on_decode(self, src_ip, dst_ip, raw, now_ms):
        result = super().on_decode(src_ip, dst_ip, raw, now_ms)
        if result["action"] == "accept":
            self.accepted += 1
            result["reason"] = f"本机已接收 {self.accepted} 报"
        return result
'''
    library["programs"].append(dict(base, id="count-udp-v2", revision=2,
                                     name="UDP 接收计数", source=source))
    project["protocols"] = library
    nodes = {n["id"]: n for n in project["nodes"]}
    nodes["S1"]["protocolRoles"] = dict(bridge=dict(forward="std-bridge"))
    nodes["B"]["protocolRoles"] = dict(udp=dict(receive=None if disable else "std-udp"))
    nodes["C"]["protocolRoles"] = dict(udp=dict(receive="count-udp-v2"))
    project["flows"] = [
        dict(id="to-" + target, source="A", target=target, startMs=start, intervalMs=1000,
             count=2, ipBytes=128, ttl=64, df=False)
        for target, start in [("B", 0), ("C", 500)]
    ]
    return project


def rip_pair(*, disable=False):
    """Two connected LANs supply direct routes. Neither PC generates any traffic."""
    nodes, links = [], []

    def connect(left, a, right, b, rate=1000):
        links.append(dict(id=left + "-" + right, a=dict(nodeId=left, portId=a),
                          b=dict(nodeId=right, portId=b), rateKbps=rate, delayMs=50, up=True))

    for i, x, hx in [(1, 300, 90), (2, 580, 790)]:
        host, router = f"H{i}", f"R{i}"
        net = f"192.168.{i * 10}."
        lan = dict(id="lan", medium="ethernet", mtu=1500, mac=None, ip=net + "1", bits=24, gateway=None)
        wan = dict(id="wan", medium="ppp", mtu=1500, mac=None, ip=f"10.0.12.{i}", bits=30, gateway=None)
        rip = dict(receive="std-rip-receive")
        if i == 1:
            rip["send"] = "std-rip-send"
        elif disable:
            rip["receive"] = None
        nodes.append(dict(id=router, type="router", x=x, y=220, ports=[lan, wan],
                          protocolRoles=dict(rip=rip)))
        nodes.append(dict(id=host, type="host", x=hx, y=220,
                          ports=[dict(lan, id="eth0", ip=net + "10", gateway=lan["ip"])]))
        connect(host, "eth0", router, "lan")
    connect("R1", "wan", "R2", "wan", 256)
    return dict(format="python-lab", version=1, nodes=nodes, links=links, flows=[], actions=[],
                settings=dict(periodMs=2000, coldArp=True, warmupMs=0,
                              captureInputs=True, captureBuiltins=True),
                protocols=_library("std-rip-send", "std-rip-receive"))


def dns_project():
    """A 54-byte query fits both ways. Its 70-byte positive answer needs two pieces."""
    project = rip_pair()
    router = next(n for n in project["nodes"] if n["id"] == "R2")
    next(p for p in router["ports"] if p["id"] == "wan")["mtu"] = 68
    project["flows"] = [
        dict(id=key, source="H1", target="H2", startMs=start, intervalMs=500, count=1,
             ipBytes=46 + len(name), ttl=64, df=False,
             traffic=dict(kind="dns", name=name, answerIp=address))
        for key, start, name, address in [("lookup", 250, "lab.test", "192.0.2.7"),
                                         ("absent", 1250, "absent.test", None)]
    ]
    return project


def examples():
    return {"roles-builtin": builtin_pair(), "roles-lan": mixed_lan(),
            "roles-lan-off": mixed_lan(disable=True), "roles-rip": rip_pair(),
            "roles-rip-off": rip_pair(disable=True), "roles-dns": dns_project()}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="在新目录生成逐设备协议正常组和单变量故障组")
    parser.add_argument("directory", type=Path)
    out = parser.parse_args().directory
    out.mkdir()
    for name, project in examples().items():
        (out / f"{name}.project.json").write_text(
            json.dumps(project, ensure_ascii=False, indent=2) + "\n", encoding="utf8", newline="\n")
