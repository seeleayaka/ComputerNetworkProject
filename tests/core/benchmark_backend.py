"""Opt-in local measurements of bounded, reviewed scenarios. Never load external files."""
import argparse
import asyncio
from hashlib import sha256
import json
from statistics import median
from time import perf_counter

from netsim.hardware.observe import verify_project
from netsim.runner.programs import load_programs
from netsim.runner.provider import StackProvider, local_provider
from netsim.service.app import run_project
from netsim.wire import WireError, validate_message, validate_project
from protocols import register_devices
from tests.core.lab_cases import cases
from tests.core.test_controls import FLUSH, udp
from tests.core.test_explicit import campus


def traffic(count, interval, start=250, *, duplex=False, end=1000):
    p = udp()
    forward = p["flows"][0]
    forward.update(count=count, intervalMs=interval, startMs=start,
                   traffic=dict(kind="udp", srcPort=7600, dstPort=8800, payload="61" * 100))
    if duplex:
        p["flows"].append(dict(forward, id="reverse", source="B", target="A",
                               traffic=dict(forward["traffic"], srcPort=8800, dstPort=7600)))
    p["lab"]["endMs"] = end
    return p


def workloads():
    yield "sparse", traffic(4, 5000, end=20000)
    yield "dense", traffic(60, 1)
    yield "duplex", traffic(30, 1, duplex=True)
    yield "wait", traffic(1, 1, start=89000, end=90000)
    p = traffic(60, 1)
    p["runtime"]["controls"] = [dict(FLUSH, when=dict(event="DROP", nth=i + 1000)) for i in range(500)]
    yield "conditions", p
    p = traffic(60, 1)
    p["settings"].update(captureInputs=False, captureBuiltins=False)
    yield "no-inputs", p
    samples = dict(cases())
    yield "burst", samples["38-burst"]
    yield "tcp", samples["34-tcp-retry"]
    yield "web", samples["36-web-session"]
    p = campus()
    p["lab"]["endMs"] = 30000
    p["settings"]["periodMs"] = 1000
    yield "rip", p
    p = campus()
    p["lab"]["endMs"] = 90000
    p["settings"]["periodMs"] = 1000
    yield "rip-long", p


def _encoded(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True).encode()


def measure(p, *, worker):
    start = perf_counter()
    if worker:
        message = asyncio.run(run_project(p, "bench", provider=local_provider()))
        if message["type"] != "run.completed":
            error = message["payload"]
            raise WireError(error.get("path"), error["message"], error["code"])
        result = message["payload"]
    else:
        validate_project(p)
        result = StackProvider("protocols-v1", register_devices)(p, load_programs(p))
        message = dict(v=1, type="run.completed", runId="bench", payload=result)
        validate_message(message)
    done = perf_counter()
    verify_project(p, result, require_digest=True)
    checked = perf_counter()
    return (dict(sent=result["metrics"]["sent"], delivered=result["metrics"]["delivered"],
                 events=len(result["events"]), bytes=len(_encoded(message)),
                 digest=sha256(_encoded(result["events"])).hexdigest()),
            (done - start) * 1000, (checked - done) * 1000)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--trusted-local", action="store_true", required=True)
    parser.add_argument("--repeat", type=int, default=3, choices=range(1, 11))
    parser.add_argument("--worker", action="store_true", help="Include fresh child process and service reply")
    parser.add_argument("--only", nargs="+", choices=[key for key, _ in workloads()])
    args = parser.parse_args()
    for name, p in workloads():
        if args.only and name not in args.only:
            continue
        try:
            rows = [measure(p, worker=args.worker) for _ in range(args.repeat)]
        except WireError as exc:
            if exc.code != "LIMIT":
                raise
            print(json.dumps(dict(name=name, code=exc.code, message=exc.message), ensure_ascii=False), flush=True)
            continue
        summary = rows[0][0]
        if any(row[0] != summary for row in rows):
            raise AssertionError(f"{name} 重算结果不一致")
        print(json.dumps(dict(name=name, **summary, runMs=round(median(r[1] for r in rows), 2),
                              pairMs=round(median(r[2] for r in rows), 2))), flush=True)


if __name__ == "__main__":
    main()
