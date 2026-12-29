"""Rebuild the editable, self-contained JSON inputs from reviewed sources."""
import json
from pathlib import Path

OUT = Path(__file__).resolve().parent
ROOT = OUT.parent


def program(name, slot):
    return dict(id=name + "-v1", slot=slot, name=name, revision=1,
                source=(ROOT / "protocols" / (name + ".py")).read_text("utf8"))


def save(name, project):
    (OUT / (name + ".project.json")).write_text(
        json.dumps(project, ensure_ascii=False, indent=2) + "\n", encoding="utf8", newline="\n")


def standard_library():
    """Only protocol programs and roles. The library can be opened on an empty canvas."""
    library = dict(format="python-lab-protocols", version=1, programs=[], roles={})

    def add(name, protocol, roles, path=None, *, revision=1):
        key = "std-" + name + (f"-v{revision}" if revision > 1 else "")
        path = path or f"templates/{protocol}.py"
        source = (ROOT / "protocols" / path).read_text("utf-8")
        library["programs"].append(dict(id=key, protocol=protocol, name=name,
                                        revision=revision, source=source))
        selected = library["roles"].setdefault(protocol, {})
        selected.update({role: key for role in roles})

    add("arp", "arp", ("initiator", "responder"))
    add("bridge", "bridge", ("forward",), "bridge.py")
    add("rip-send", "rip", ("send",))
    add("rip-receive", "rip", ("receive",), "rip.py")
    for name in ("ethernet", "ppp", "udp", "icmp"):
        add(name, name, ("send", "receive"))
    add("ipv4", "ipv4", ("send", "forward", "receive"), revision=2)
    return library


def programmable():
    project = routed(True)
    project["settings"]["coldArp"] = True
    project["protocols"] = standard_library()
    del project["programs"]
    for node in project["nodes"]:
        del node["bindings"]
    common = dict(source="PC-A", target="PC-B", intervalMs=500, count=1)
    project["flows"] = [
        dict(common, id="normal", startMs=250, ipBytes=128, ttl=64, df=False),
        dict(common, id="ttl", startMs=2500, ipBytes=128, ttl=1, df=False),
        dict(common, id="split", startMs=7000, ipBytes=1500, ttl=64, df=False),
        dict(common, id="df", startMs=8500, ipBytes=1500, ttl=64, df=True),
        dict(common, id="restored", startMs=12000, ipBytes=128, ttl=64, df=False),
    ]
    return project


def traffic_project():
    """Mixed application flows use the same campus topology and protocol library."""
    project = programmable()

    def flow(name, when, size, traffic, *, ttl=64):
        return dict(id=name, source="PC-A", target="PC-B", startMs=when, intervalMs=500,
                    count=1, ipBytes=size, ttl=ttl, df=False, traffic=traffic)

    ping = dict(kind="echo", reply=True)
    udp = dict(kind="udp", srcPort=12001, dstPort=5300)
    body = b"NetLab\x00\x7d\x7e"
    project["flows"] = [
        flow("ping", 250, 128, ping.copy()),
        flow("binary", 1500, 28 + len(body), dict(udp, payload=body.hex())),
        flow("expired", 2500, 128, ping.copy(), ttl=1),
        flow("split", 7000, 1500, ping.copy()),
        flow("quiet", 8500, 128, dict(kind="echo", reply=False)),
        flow("generated", 12000, 128, udp),
    ]
    return project


def lan():
    project = json.loads((ROOT / "contracts/v1/examples/lan3.project.json").read_text("utf8"))
    project["programs"] = [program(name, "bridge") for name in ("bridge", "flood")]
    for strategy in ("bridge", "flood"):
        for node in project["nodes"]:
            if node["type"] == "switch":
                node["bindings"]["bridge"] = strategy + "-v1"
        save("lan3" if strategy == "bridge" else "lan3-flood", project)


def routed(campus=False):
    project = dict(format="python-lab", version=1, nodes=[], links=[], actions=[],
                   programs=[program("bridge", "bridge"), program("rip", "rip")],
                   settings=dict(periodMs=2000, coldArp=not campus, warmupMs=5200 if campus else 0),
                   flows=[dict(id="data", source="PC-A", target="PC-B", startMs=250,
                               intervalMs=500, count=30 if campus else 1,
                               ipBytes=1500, ttl=64, df=False)])
    nodes = {}

    def node(name, kind, x, y):
        binding = {"switch": {"bridge": "bridge-v1"}, "router": {"rip": "rip-v1"}, "host": {}}
        nodes[name] = dict(id=name, type=kind, x=x, y=y, ports=[], bindings=binding[kind].copy())
        project["nodes"].append(nodes[name])

    def port(device, pid, ip=None, gateway=None, ppp=False, mtu=1500):
        nodes[device]["ports"].append(dict(id=pid, medium="ppp" if ppp else "ethernet",
            ip=ip, bits=(30 if ppp else 24) if ip else None, mac=None, mtu=mtu, gateway=gateway))
        return dict(nodeId=device, portId=pid)

    def link(a, b, rate=1000, up=True):
        project["links"].append(dict(id=a["nodeId"] + "-" + b["nodeId"], a=a, b=b,
                                     rateKbps=rate, delayMs=50, up=up))

    node("R1", "router", 300 if campus else 500, 300)
    if campus:
        node("R2", "router", 380, 100)
        node("R3", "router", 620, 100)
        node("R4", "router", 700, 300)
        for pair in ("12", "23", "34", "14"):
            network = "10.0." + pair + "."
            pid = "ppp" + pair
            link(port("R" + pair[0], pid, network + "1", ppp=True, mtu=620 if pair == "23" else 1500),
                 port("R" + pair[1], pid, network + "2", ppp=True), 256, pair != "14")
        project["actions"] = [dict(tMs=t, up=up, linkId="R1-R4")
                              for t, up in [(-2700, True), (5000, False), (11000, True)]]
    for i, host in enumerate(("PC-A", "PC-B"), 1):
        net = f"192.168.{10*i}."
        sw = f"S{i}"
        router = "R4" if campus and i == 2 else "R1"
        node(host, "host", 60 if i == 1 else 940, 300)
        node(sw, "switch", 180 if i == 1 else 820, 300)
        link(port(host, "eth0", net + "10", net + "1"), port(sw, "p1"))
        link(port(sw, "p2"), port(router, f"lan{i}", net + "1"))
    return project


if __name__ == "__main__":
    lan()
    save("direct", routed())
    campus = routed(True)
    reject = program("rip", "rip")
    reject.update(id="reject-v1", name="拒绝备用通告")
    reject["source"] = reject["source"].replace(
        "        candidate =", """        if neighbor_ip == "10.0.12.2" and entry["prefix"] == "192.168.20.0/24":
            return decision("ignore", None, "实验拒绝备用通告")
        candidate =""")
    campus["programs"].append(reject)
    save("campus", campus)
    next(n for n in campus["nodes"] if n["id"] == "R1")["bindings"]["rip"] = reject["id"]
    save("campus-reject", campus)
    example = programmable()
    save("programmable", example)
    save("traffic", traffic_project())
    (OUT / "standard.library.json").write_text(
        json.dumps(example["protocols"], ensure_ascii=False, indent=2) + "\n",
        encoding="utf8", newline="\n")
