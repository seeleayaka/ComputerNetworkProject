"""Check route convergence and isolation with both global and legacy programs."""
from collections import defaultdict
from itertools import groupby

import pytest

pytest.importorskip("netsim.runner")

from tests.protocols.recheck import wire_history
from tests.protocols.test_roles import events, hooks, load, run, standard_library


def test_three_outages_with_and_without_the_global_receiver():
    project = load("campus-reject")
    project["protocols"] = standard_library()
    project["flows"][0].update(ipBytes=128, intervalMs=1000)
    outages = [(5000, 8000), (11000, 16000), (19500, 24000)]
    project["actions"] = [a for a in project["actions"] if a["tMs"] < 0]
    for down, up in outages:
        project["actions"].extend([dict(linkId="R1-R4", tMs=down, up=False),
                                   dict(linkId="R1-R4", tMs=up, up=True)])

    def check(result, accepts_backup):
        assert [e["data"]["epoch"] for e in events(result, "LINK")] == list(range(2, 8))
        changes = [e["data"]["after"] for e in events(result, "ROUTE")
                   if e["nodeId"] == "R1" and e["data"]["prefix"] == "192.168.20.0/24"]
        metrics = [m for m, _ in groupby(row["metric"] for row in changes)]
        assert metrics == [2] + ([16, 4, 2] if accepts_backup else [16, 2]) * len(outages)
        packets = result["metrics"]["packets"]
        for down, up in outages:
            during = [p for p in packets if down <= p["sentMs"] < up]
            delivered = [p for p in during if p["status"] == "delivered"]
            assert bool(delivered) == accepts_backup
            assert all(p["path"][2:6] == ["R1", "R2", "R3", "R4"] for p in delivered)
            assert all(p["reason"] == "no_route" for p in during if p["status"] == "lost")
            after = next(p for p in packets if p["sentMs"] > up)
            assert after["status"] == "delivered" and after["path"][2:4] == ["R1", "R4"]
        assert result["metrics"]["delivered"] == (28 if accepts_backup else 18)

    standard = run(project)
    check(standard, True)
    roles = project["protocols"]["roles"]["rip"]
    selected = roles.pop("receive")
    rejected = run(project)
    check(rejected, False)
    assert {(e["nodeId"], row["programId"]) for e in events(rejected, "RIP_RX")
            for row in e["data"]["entries"]} == {
        ("R1", "reject-v1"), ("R2", "rip-v1"), ("R3", "rip-v1"), ("R4", "rip-v1")}
    roles["receive"] = selected
    assert run(project) == standard


def test_same_stateful_source_keeps_separate_counts_per_router_role_and_run():
    project = load("programmable")
    project["flows"] = project["flows"][:1]
    original = run(project)
    library = project["protocols"]
    roles = library["roles"]["rip"]
    source = {p["id"]: p["source"] for p in library["programs"]}
    # Both roles share one version, and deliberately use a class variable.
    counted = (source[roles["send"]] + "\nSender = Program\n" + source[roles["receive"]] + """
Receiver = Program
class Program(Sender, Receiver):
    count = 0

    def number(self, result, now_ms):
        if now_ms >= 0:
            type(self).count += 1
            result["reason"] = str(self.count)
        return result

    def on_advertise(self, *args):
        return self.number(super().on_advertise(*args), args[-1])

    def on_entry(self, *args):
        return self.number(super().on_entry(*args), args[-1])
""")
    library["programs"].append(dict(protocol="rip", name="计次", id="counter", revision=2, source=counted))
    roles.update(send="counter", receive="counter")
    result = run(project)
    assert wire_history(result) == wire_history(original)
    counts = defaultdict(list)
    for e in hooks(result, "rip", "send"):
        counts[e["nodeId"], "send"].append(int(e["data"]["reason"]))
    for e in events(result, "RIP_RX"):
        counts[e["nodeId"], "receive"].extend(int(item["reason"]) for item in e["data"]["entries"])
    assert set(counts) == {(f"R{i}", role) for i in range(1, 5) for role in ("send", "receive")}
    for seq in counts.values():
        assert len(seq) >= 2 and seq == list(range(1, len(seq) + 1))
    assert run(project) == result
