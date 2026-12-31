"""One fresh spawn interpreter per locally trusted run.

The caller checks the explicit trust flag and owns the WebSocket lifecycle.
Only bounded UTF-8 JSON crosses the data channel. Never unpickle a response
from an interpreter that has executed a project.
"""

import asyncio
from contextlib import redirect_stderr, redirect_stdout
import json
import multiprocessing
import os
from struct import Struct

from netsim.core.topology import assemble
from netsim.wire import LIMITS, WireError, loads_json
from netsim.wire.experiment import ChainResult
from netsim.wire.message import ExtensionResult, Failure, RoleResult, validate_message
from netsim.wire.result import Completed, check_completed
from .programs import WorkerError, load_programs, program_failure

__all__ = ["WorkerError", "execute", "execute_trial", "execute_chain"]

# A single producer writes bytes, then their length. The parent reads only
# after a clean exit. This avoids waiting for EOF on a Windows pipe whose
# sender handle may not yet have been claimed by a cancelled spawn child.
_SIZE = Struct("!I")


def _encode(data: dict, limit: int) -> bytes:
    raw = json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")
    if len(raw) > limit:
        if limit == LIMITS["maxResultBytes"]:
            raise WorkerError("LIMIT", "结果超过大小限制 16 MiB，请缩短窗口、减少报文或调整采集")
        raise WorkerError("LIMIT", f"消息超过 {limit} 字节")
    return raw


def _wire_error(exc: WireError) -> WorkerError:
    return WorkerError(exc.code, exc.message, path=exc.path, nodeId=exc.nodeId)


def _failure(exc: BaseException) -> WorkerError:
    if isinstance(exc, WorkerError):
        return exc
    policy = program_failure(exc)
    if policy is not None:
        return policy
    if isinstance(exc, WireError):
        return _wire_error(exc)
    if isinstance(exc, MemoryError):
        return WorkerError("LIMIT", "工作进程内存不足")
    return WorkerError("INTERNAL", "仿真未能完成")


def _failed_reply(exc, mode, project, simulator):
    problem = _failure(exc).payload
    if mode == "run.start" and project is not None and problem.get("programId"):
        from .diagnostics import omit_prefix, retain
        retain(problem, exc, project, getattr(simulator, "build", None))
        if "partial" in problem:
            # Reserve space for a service-owned run ID and its envelope.
            try:
                return _encode({"error": problem}, LIMITS["maxResultBytes"] - 2048)
            except WorkerError:
                omit_prefix(problem, "size")
    return _encode({"error": problem}, LIMITS["maxResultBytes"])


def _work(outbox, inbox, simulator, mode):
    """Spawn target. The optional simulator is a caller-supplied test function."""
    with open(os.devnull, "w", encoding="utf-8") as sink, \
            redirect_stdout(sink), redirect_stderr(sink):
        project = None
        try:
            project = loads_json(bytes(inbox).decode("utf-8"))
            if mode == "extension.test":
                from .extensions import trial
                result = trial(project)
            elif mode == "protocol.chain":
                from .chain import chain
                result = chain(project)
            elif mode == "protocol.test":
                from .roles import trial
                result = trial(project)
            else:
                bindings = load_programs(project)
                if simulator is None:
                    from .engine import simulate as simulator
                result = simulator(project, bindings)
                if len(result["events"]) > LIMITS["maxEvents"]:
                    raise WorkerError("LIMIT", "事件数量超过上限")
            raw = _encode({"completed": result}, LIMITS["maxResultBytes"])
        except BaseException as exc:
            raw = _failed_reply(exc, mode, project, simulator)
        memoryview(outbox).cast("B")[_SIZE.size:_SIZE.size + len(raw)] = raw
        _SIZE.pack_into(outbox, 0, len(raw))


def _receive(outbox, mode) -> dict:
    size, = _SIZE.unpack_from(outbox)
    if size > min(len(outbox) - _SIZE.size, LIMITS["maxResultBytes"]):
        raise WorkerError("LIMIT", "工作进程返回的消息超过上限")
    raw = bytes(memoryview(outbox)[_SIZE.size:_SIZE.size + size])
    reply = loads_json(raw.decode("utf-8"))
    if reply.keys() == {"error"}:
        problem = reply["error"]
        try:
            Failure.model_validate(problem)
        except ValueError:
            if not isinstance(problem, dict) or not problem.get("partial") or not isinstance(problem.get("context"), dict):
                raise
            from .diagnostics import omit_prefix
            omit_prefix(problem, "unavailable")
            Failure.model_validate(problem)
        error = WorkerError(problem["code"], problem["message"])
        error.payload = problem
        raise error
    if reply.keys() != {"completed"}:
        raise WorkerError("INTERNAL", "工作进程返回了未知消息")
    result = reply["completed"]
    if mode == "extension.test":
        ExtensionResult.model_validate(result)
    elif mode == "protocol.chain":
        ChainResult.model_validate(result)
    elif mode == "protocol.test":
        RoleResult.model_validate(result)
    else:
        check_completed(Completed.model_validate(result))
    return result


async def execute(project: dict, *, timeout_ms: int = LIMITS["timeoutMs"], simulator=None) -> dict:
    return await _execute(project, timeout_ms, simulator, "run.start")


async def execute_trial(payload: dict, *, timeout_ms: int = LIMITS["timeoutMs"]) -> dict:
    """Use the same time, input, output and cancellation limits for a protocol test."""
    return await _execute(payload, timeout_ms, None, "protocol.test")


async def execute_extension(payload: dict, *, timeout_ms: int = LIMITS["timeoutMs"]) -> dict:
    return await _execute(payload, timeout_ms, None, "extension.test")


async def execute_chain(payload: dict, *, timeout_ms: int = LIMITS["timeoutMs"]) -> dict:
    return await _execute(payload, timeout_ms, None, "protocol.chain")


async def _execute(project, timeout_ms, simulator, mode):
    """Return run.completed data or raise WorkerError with run.error data.

    Cancelling this task stops and reaps the child before CancelledError
    propagates. No socket, session state or request-derived callable is passed.
    """
    deadline = asyncio.get_running_loop().time() + min(timeout_ms, LIMITS["timeoutMs"]) / 1000
    try:
        if mode in ("protocol.test", "protocol.chain", "extension.test"):
            validate_message(dict(v=1, type=mode, runId="test", payload=project))
        else:
            assemble(project)
            from netsim.wire.project import Project
            from netsim.wire.release import check_eligibility
            check_eligibility(Project.model_validate(project))
        request = _encode(project, LIMITS["maxInputBytes"])
    except WireError as exc:
        raise _wire_error(exc) from None

    ctx = multiprocessing.get_context("spawn")
    # On Windows start() writes spawn arguments synchronously. Passing the
    # project itself can fill that bootstrap pipe until the child imports us,
    # stalling cancellation and the entire local service in the meantime.
    inbox = ctx.RawArray("B", len(request))
    memoryview(inbox).cast("B")[:] = request
    outbox = ctx.RawArray("B", _SIZE.size + LIMITS["maxResultBytes"])
    process = ctx.Process(target=_work, args=(outbox, inbox, simulator, mode), name="netsim-run")
    try:
        process.start()
        async with asyncio.timeout_at(deadline):
            while process.is_alive():
                await asyncio.sleep(0.01)
            if process.exitcode != 0:
                raise WorkerError("INTERNAL", "工作进程异常退出")
            return await asyncio.to_thread(_receive, outbox, mode)
    except WorkerError:
        raise
    except TimeoutError:
        raise WorkerError("TIMEOUT", "本轮计算超过墙钟时限") from None
    except Exception:
        raise WorkerError("INTERNAL", "工作进程异常退出或结果无效") from None
    finally:
        if process.pid is not None:
            if process.is_alive():
                process.kill()
            process.join()
        process.close()
