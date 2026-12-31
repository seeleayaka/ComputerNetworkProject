"""Real service records shared by cross-runtime and executable checks."""
from copy import deepcopy
import json
from pathlib import Path

from netsim.wire import validate_message
from tests.core.test_extensions import project, trunk
from tests.core.test_lab import lab, frame, mac, run, network, sample, envelope


def cases():
    p = lab()
    yield "01-learning", p
    p = lab()
    p["lab"]["inputs"] += [frame("broken", 500, "A", "B"), frame("restored", 800, "B", "A")]
    p["actions"] = [dict(linkId="LB", tMs=150, up=False,
                         when=dict(event="learn", nodeId="S1", mac=mac("B"), nth=1)),
                    dict(linkId="LB", tMs=700, up=True)]
    yield "02-trigger", p
    p = lab()
    p["lab"]["enabled"].append("line")
    for item in p["lab"]["inputs"]:
        item["startMs"] = 100
    yield "03-concurrent", p
    for i, levels in enumerate((None, "00ac", "33ff")):
        p = lab()
        b = dict(kind="bits", payload="00ac")
        if levels:
            b.update(levels=levels)
        p["lab"].update(layer="physical", enabled=["line"], goal="line",
                        inputs=[dict(p["lab"]["inputs"][0], body=b)])
        yield f"0{4+i}-line", p
    p = lab()
    p["lab"]["inputs"] = []
    p["actions"] = [dict(tMs=1, linkId="LA", up=False)]
    yield "07-idle", p
    yield "08-ipv4", network()
    yield "09-adjacent", network(False)
    p = sample("campus.project.json")
    p["settings"].update(captureInputs=True, captureBuiltins=True, coldArp=True, warmupMs=0)
    p["flows"], p["actions"] = [], [dict(linkId="L14", tMs=4000, up=False)]
    p["lab"] = dict(layer="network", goal="rip", enabled=["rip", "ipv4", "ppp"], inputs=[], endMs=9000)
    yield "10-rip", p
    for i, enabled in enumerate((["udp"], ["dns"], ["dns", "udp"], ["dns", "udp", "ipv4"], ["ipv4"])):
        p = network()
        t = enabled[0]
        p["lab"].update(layer=dict(udp="transport", dns="application", ipv4="network")[t], goal=t, enabled=enabled)
        f = p["flows"][0]
        if t == "dns":
            f.update(traffic=dict(kind="dns", name="lab.test", answerIp="192.0.2.7"), ipBytes=54)
        if t == "udp":
            f.update(traffic=dict(kind="udp", srcPort=5001, dstPort=6001), ipBytes=200)
        yield f"{11+i}-{t}-handoff", p
    for i, enabled in enumerate((["tcp"], ["http"], ["http", "tcp"], ["temperature"],
                                 ["temperature", "udp"], ["mail"], ["water"])):
        key = enabled[0]
        p = project(key, *(["tcp"] if key in ("http", "mail") else []))
        p["flows"][0]["traffic"]["dstPort"] = {"mail": 25, "http": 80}.get(key, 6200)
        p["lab"] = dict(layer="transport" if key == "tcp" else "application",
                        enabled=enabled, goal=key, inputs=[], endMs=3000)
        yield f"{16+i}-{key}", p

    p = network()
    p["flows"][0].update(ipBytes=21, traffic=dict(kind="ipv4", protocol=254, payload="5a"))
    yield "23-short-ip", p
    p = network()
    p["lab"].update(layer="transport", goal="udp", enabled=["udp"])
    p["flows"][0].update(ipBytes=29, traffic=dict(kind="udp", srcPort=1111, dstPort=8080, payload="a5"))
    yield "24-short-udp", p
    p = network()
    p["settings"].update(coldArp=True, warmupMs=0)
    p["flows"] = []
    entry = dict(id="resolve", nodeId="PC-A", portId="eth0", startMs=100, count=1, intervalMs=100,
                 body=dict(kind="arp", targetIp="192.168.10.1"))
    p["lab"].update(goal="arp", enabled=["bridge", "ethernet", "arp"], inputs=[entry])
    yield "25-arp", p
    p = sample("campus.project.json")
    p["settings"].update(captureInputs=True, captureBuiltins=True, coldArp=True, warmupMs=0)
    p["flows"], p["actions"] = [], []
    entry = dict(id="escaped", nodeId="R1", portId="ppp12", startMs=10, count=1, intervalMs=100,
                 body=dict(kind="ppp", payload="007e7dff"))
    p["lab"] = dict(layer="link", goal="ppp", enabled=["ppp"], inputs=[entry], endMs=1000)
    yield "26-ppp", p

    from netsim.hardware import CONTRACTS
    p = network()
    p["protocols"] = json.loads((CONTRACTS / "protocols/echo.library.json").read_bytes())
    p["flows"][0].update(ipBytes=37, traffic=dict(kind="echo", reply=True))
    p["lab"].update(goal="icmp")
    yield "27-echo", p

    for i, vlan in enumerate((10, 20)):
        p = trunk()
        p["nodes"][-1]["vlan"]["ports"]["user"]["vlans"] = [vlan]
        p["flows"] = []
        item = dict(id="vlan-test", nodeId="East", portId="eth", startMs=20, count=1, intervalMs=50,
                    body=dict(kind="ethernet", dst=mac("B"), etherType=0x88B5, payload="aa" * 46))
        p["lab"] = dict(layer="link", goal="vlan", enabled=["ethernet", "bridge", "vlan"],
                        inputs=[item], endMs=1000)
        yield f"{28+i}-vlan-{vlan}", p


    yield from topics()


def topics():
    """Independent settings for ingress, comparison, observation and response chaining."""
    for i, transparent in enumerate((True, False)):
        p = network()
        p["nodes"][2]["ports"][1]["mtu"] = 620
        if transparent:
            p["lab"]["enabled"] = ["ipv4"]
        p["settings"]["dropOnce"] = dict(flowId="A-to-B", ordinal=1, nodeId="R1", portId="lan20", fragmentIndex=2)
        yield f"{30+i}-ipv4-loss", p

    p = lab()
    p["settings"].update(captureInputs=False, captureBuiltins=False)
    p["lab"]["inputs"] = p["lab"]["inputs"][:1]
    p["lab"]["inputs"][0]["body"].update(etherType=9, payload="aaaa0300000088b5ff")
    yield "32-802-3", p

    for i, (fault, lower) in enumerate((("first_data", []), ("first_ack", ["ipv4"]),
                                       ("first_data", ["ipv4", "ethernet", "arp", "line"]))):
        p = project("tcp", fault=fault, body="616263")
        p["flows"][0]["traffic"]["dstPort"] = 8080
        p["lab"] = dict(layer="transport", goal="tcp", enabled=["tcp", *lower], inputs=[], endMs=4000)
        yield f"{33+i}-tcp-retry", p

    p = project("http", "tcp")
    p["lab"] = dict(layer="application", goal="http",
                    enabled=["http", "tcp", "ipv4", "ethernet", "arp", "line", "dns", "udp"],
                    inputs=[], endMs=5000)
    page = p["flows"][0]
    lookup = dict(page, id="lookup", ipBytes=54,
                  traffic=dict(kind="dns", name="lab.test", answerIp=p["nodes"][1]["ports"][0]["ip"]))
    page.update(id="page", startMs=30, when=dict(event="reply", flowId="lookup", nth=1))
    page["traffic"].update(dstPort=80, values=dict(path="/index.html", host="lab.test"))
    image = deepcopy(page)
    image.update(id="image", when=dict(event="reply", flowId="page", nth=1))
    image["traffic"].update(srcPort=40101, values=dict(path="/topology.svg", host="lab.test"))
    p["flows"] = [lookup, page, image]
    yield "36-web-session", p

    p = project("mail", "tcp")
    p["lab"] = dict(layer="application", goal="mail", enabled=["mail", "tcp", "ipv4", "ethernet", "arp"],
                    inputs=[], endMs=5000)
    send = p["flows"][0]
    send["traffic"].update(dstPort=25, values=dict(content="模拟收发实验"))
    read = deepcopy(send)
    read.update(id="read", startMs=100, when=dict(event="reply", flowId=send["id"], nth=1))
    read["traffic"].update(dstPort=110, srcPort=40101, values={})
    p["flows"].append(read)
    yield "37-mailbox", p

    p = network()
    p["flows"][0].update(count=4, intervalMs=1)
    p["nodes"][2]["ports"][1]["mtu"] = 620
    yield "38-burst", p


def outputs():
    for name, p in cases():
        validate_message(envelope(p))
        m = dict(v=1, type="run.completed", runId="run-" + name, payload=run(p))
        yield name, dict(format="python-lab-replay", version=1, project=p, message=m)


if __name__ == "__main__":
    import sys
    folder = Path(sys.argv[1])
    folder.mkdir(exist_ok=True, parents=True)
    for name, record in outputs():
        for kind, obj in (("project", record["project"]), ("replay", record)):
            (folder / f"{name}.{kind}.json").write_text(
                json.dumps(obj, ensure_ascii=False, indent=2), encoding="utf-8")
        print(name, len(record["message"]["payload"]["events"]))
