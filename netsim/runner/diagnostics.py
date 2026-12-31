"""Retain a checked prefix only when a local protocol failed during simulation."""
from traceback import walk_tb

from netsim.api import check_bridge, check_rip

from .context import Context
from .engine import simulate, with_inputs
from .extensions import Programs


def retain(problem, exc, project, build):
    """Read runner-owned frames only. Never serialize exceptions or Python locals."""
    if (problem["code"] not in ("PROGRAM_RUNTIME", "BAD_DECISION", "PROGRAM_SYNTAX")
            or not problem.get("programId") or not problem.get("nodeId") or not project.get("runtime")
            or project["runtime"].get("addressing", "explicit") != "explicit"):
        return
    engine = trace = port = protocol = role = callback = None
    for frame, _ in walk_tb(exc.__traceback__):
        code = frame.f_code
        if code is simulate.__code__:
            engine = frame.f_locals.get("engine")
            build = build or frame.f_locals["build"]
        elif code is Context._call.__code__:
            trace = frame.f_locals["trace"].key
            port = frame.f_locals["port_id"]
        elif code is Context._decide.__code__ or code is Programs.invoke.__code__:
            args = frame.f_locals
            protocol, role, callback = args["protocol"], args["role"], args["callback"]
            port = args["port"] if code is Context._decide.__code__ else args["meta"]["port_id"]
        elif code is check_bridge.__code__:
            protocol, role, callback = "bridge", "forward", "on_frame"
            port = frame.f_locals["ingress"]
        elif code is check_rip.__code__:
            protocol, role, callback = "rip", "receive", "on_entry"
            port = frame.f_locals["ingress"]
    if engine is None or protocol is None:
        return
    now = engine.clock.now_ms
    problem["context"] = dict(tMs=now, protocol=protocol, role=role, callback=callback,
                              portId=port, traceId=trace, evidence="warmup" if now < 0 else "prefix")
    if now >= 0:
        replay = engine.replay
        # Do not finish pending sends, manufacture losses or fire outstanding timers.
        problem["partial"] = with_inputs(project, dict(initial=replay.initial, events=replay.events,
                                                       endMs=now, build=build, warnings=[]))


def omit_prefix(problem, reason):
    if problem.pop("partial", None) is not None:
        problem["context"]["evidence"] = reason
