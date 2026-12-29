"""Load reviewed, local Python policies inside a disposable worker only.

Each binding has its own globals, class and instance. This is state separation,
not a security boundary: the code has all the permissions of the local user.
"""

from dataclasses import dataclass
import sys
from traceback import walk_tb
from types import ModuleType

from netsim.api import BadDecision, check_bridge, check_rip
from netsim.api.devices import _signature
from netsim.wire.common import MAX_SOURCE_BYTES
from netsim.wire.message import Failure


class WorkerError(Exception):
    """A complete v1 run.error payload, without the service-owned runId."""

    def __init__(self, code, message, *, path=None, nodeId=None, programId=None,
                 line=None, column=None):
        self.payload = Failure(
            code=code, message=message, path=path, nodeId=nodeId,
            programId=programId, line=line, column=column,
        ).model_dump()
        super().__init__(message)


@dataclass(frozen=True)
class _Source:
    index: int
    program_id: str
    node_id: str
    slot: str

    def error(self, code, message, line=None, column=None):
        return WorkerError(
            code, message, path=f"/programs/{self.index}/source",
            nodeId=self.node_id, programId=self.program_id,
            line=line if line and line > 0 else None,
            column=column if column and column > 0 else None,
        )


def program_failure(exc: BaseException) -> WorkerError | None:
    """Find the innermost policy frame, without exporting a stack or source.

    A BadDecision is raised *after* the callback returned. In that case use
    the method held by the API validator and point to its definition.
    """
    origin = line = None
    context = ""
    for frame, number in walk_tb(exc.__traceback__):
        if frame.f_code in (check_bridge.__code__, check_rip.__code__):
            inputs = frame.f_locals
            context = f"（入口 {inputs['ingress']}，时间 {inputs['now_ms']} ms）"
            name = "on_frame" if frame.f_code is check_bridge.__code__ else "on_entry"
            method = getattr(inputs["program"], name)
            origin = getattr(method, "__globals__", {}).get("__netsim_source__")
            line = getattr(getattr(method, "__code__", None), "co_firstlineno", None)
        source = frame.f_globals.get("__netsim_source__")
        if isinstance(source, _Source):
            origin, line = source, number
    if not isinstance(origin, _Source):
        return None
    if isinstance(exc, BadDecision):
        # Only the API's own validation messages may be sent verbatim.
        return origin.error("BAD_DECISION", f"{origin.slot} 程序返回了非法决策{context}", line)
    if isinstance(exc, MemoryError):
        return origin.error("LIMIT", "程序内存不足", line)
    kind = type(exc).__name__ if type(exc).__module__ == "builtins" else "异常"
    return origin.error("PROGRAM_RUNTIME", f"{origin.slot} 程序运行出错（{kind}）{context}", line)


def _instantiate(origin: _Source, text: str):
    if len(text.encode("utf-8")) > MAX_SOURCE_BYTES:
        raise origin.error("LIMIT", "源码超过 64 KiB")
    try:
        code = compile(text, f"<{origin.node_id}:{origin.slot}>", "exec", dont_inherit=True)
    except SyntaxError as exc:
        detail = "存在语法错误"
        if exc.msg == "expected ':'" and (exc.text or "").lstrip().startswith("if "):
            detail = "在 if 条件后缺少冒号"
        message = f"{origin.node_id} 的 {origin.slot} 程序{detail}。"
        raise origin.error("PROGRAM_SYNTAX", message, exc.lineno, exc.offset) from None

    # Register a real module so decorators such as @dataclass can resolve
    # annotations. The interpreter is discarded at the end of this round.
    name = f"_netsim_policy_{origin.node_id}_{origin.slot}"
    module = ModuleType(name)
    module.__dict__["__netsim_source__"] = origin
    sys.modules[name] = module
    entry = "on_frame" if origin.slot == "bridge" else "on_entry"
    try:
        exec(code, module.__dict__)
        cls = module.__dict__.get("Program")
        if not isinstance(cls, type):
            raise origin.error("PROGRAM_RUNTIME", "请定义无参 Program 类")
        instance = cls()
        if not isinstance(instance, cls):
            raise origin.error("PROGRAM_RUNTIME", "Program 必须构造本类实例")
        _signature(getattr(instance, entry, None), f"Program.{entry}", 5)
        return instance
    except WorkerError:
        raise
    except BaseException as exc:
        problem = program_failure(exc)
        if problem is None:
            problem = origin.error(
                "PROGRAM_RUNTIME", f"需要无参 Program 类和接受五个参数的同步 {entry} 方法"
            )
        raise problem from None


def load_programs(project: dict) -> dict:
    """Build only the bindings of a validated run, in stable device order."""
    if (project.get("protocols") or {}).get("roles"):
        raise WorkerError("INVALID_PROJECT", "已读取协议库，当前运行时尚未接入角色", path="/protocols/roles")
    versions = {item["id"]: (i, item) for i, item in enumerate(project.get("programs", []))}
    result = {}
    for node in sorted(project["nodes"], key=lambda item: item["id"]):
        node_id = node["id"]
        result[node_id] = {}
        for slot, version in node.get("bindings", {}).items():
            index, program = versions[version]
            origin = _Source(index, version, node_id, slot)
            result[node_id][slot] = _instantiate(origin, program["source"])
    return result
