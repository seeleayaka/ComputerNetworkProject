"""Explicit integration diagnostics for A. Run from the combined source root."""
from copy import deepcopy
import json
from pathlib import Path

from netsim.report import report
from netsim.runner.programs import load_programs
from netsim.runner.provider import StackProvider
from netsim.wire import WireError, validate_project
from protocols import register_devices


def project(name):
    return json.loads(Path("scenarios", name + ".project.json").read_text("utf-8"))


def replay(p):
    validate_project(p)
    provider = StackProvider("protocols-v1", register_devices)
    return dict(v=1, type="run.completed", runId="review",
                payload=provider(p, load_programs(p)))


def flight():
    p = project("lan3")
    p["actions"] = [dict(tMs=255, linkId="LB", up=False)]
    m = replay(p)
    events = m["payload"]["events"]
    change, = [e for e in events if e["kind"] == "LINK"]
    tx, = [e for e in events if e["kind"] == "TX" and e["tMs"] == 250]
    drop, = [e for e in events if e["kind"] == "WIRE_DROP"
             and e["data"]["frameId"] == tx["data"]["frameId"]]
    assert tx["data"]["linkId"] == "LB" and drop["data"]["reason"] == "link_changed_in_flight"
    for link in (None, "LB", "LA"):
        def cursor(seq):
            return report(m, project=p, seq=seq, link_id=link)["inFlightTxSeq"]

        before, after = cursor(change["seq"] - 1), cursor(change["seq"])
        assert tx["seq"] in before and tx["seq"] not in cursor(drop["seq"])
        print("LINK", link, "before", before, "after", after, "dropMs", drop["tMs"])
        if tx["seq"] in after:
            return False
    return True


def pairing():
    base = project("campus")
    altered = deepcopy(base)
    altered["settings"]["dropOnce"] = dict(flowId="data", ordinal=13, nodeId="R2",
                                            portId="ppp23", fragmentIndex=2)
    m = replay(altered)
    assert any(e["kind"] == "WIRE_DROP" and e["data"]["reason"] == "injected"
               for e in m["payload"]["events"])
    expected = report(m, project=altered)["metrics"]
    assert expected["packets"][12]["reason"] == "reassembly_timeout"
    try:
        mismatched = report(m, project=base)
    except WireError:
        return True
    print("dropOnce absent, accepted injected loss, delivered =", mismatched["metrics"]["delivered"])
    return False


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser(description="仅在已审核的本地 A+C 源码目录执行")
    parser.add_argument("--trusted-local", action="store_true", required=True)
    parser.parse_args()
    checks = {f.__name__: f() for f in (flight, pairing)}
    print(checks)
    raise SystemExit(0 if all(checks.values()) else 1)
