"""Load reviewed, local Python policies inside a disposable worker only.

Each binding has its own globals, class and instance. This is state separation,
not a security boundary: the code has all the permissions of the local user.
"""

from dataclasses import dataclass
from math import isfinite
import sys
from traceback import walk_tb
from types import ModuleType

from netsim.api import BadDecision, check_bridge, check_protocol, check_rip
from netsim.api.devices import _signature
from netsim.api.protocols import callbacks
from netsim.wire.common import MAX_SOURCE_BYTES
from netsim.wire.extensions import interface
from netsim.wire.library import effective_bindings
from netsim.wire.message import Failure


class WorkerError(Exception):
    """A complete v1 run.error payload, without the service-owned runId."""

    def __init__(self, code, message, *, path=None, nodeId=None, programId=None,
                 line=None, column=None):
        self.payload = Failure(
            code=code, message=message, path=path, nodeId=nodeId,
            programId=programId, line=line, column=column,
        ).model_dump(exclude_unset=True, by_alias=True)
        super().__init__(message)


@dataclass(frozen=True)
class _Source:
    index: int
    program_id: str
    node_id: str | None
    slot: str
    library: bool = False
    extension: int | None = None

    @property
    def path(self):
        prefix = "/protocols" if self.library else ""
        if self.extension is not None:
            prefix = f"/extensions/{self.extension}"
        return f"{prefix}/programs/{self.index}/source"

    def error(self, code, message, line=None, column=None):
        return WorkerError(
            code, message, path=self.path,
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


def readings(program):
    """Drain only this instance's most recent callback, independent of its decision."""
    module = sys.modules.get(type(program).__module__)
    values = getattr(module, "__netsim_readings__", None)
    if not values:
        return {}
    result = values.copy()
    values.clear()
    return result


def _instantiate(origin: _Source, text: str, specs=None, *, helpers=None, scope=None):
    if len(text.encode("utf-8")) > MAX_SOURCE_BYTES:
        raise origin.error("LIMIT", "源码超过 64 KiB")
    try:
        code = compile(text, f"<{origin.node_id}:{origin.slot}>", "exec", dont_inherit=True)
    except SyntaxError as exc:
        detail = "存在语法错误"
        if exc.msg == "expected ':'" and (exc.text or "").lstrip().startswith("if "):
            detail = "在 if 条件后缺少冒号"
        message = f"{origin.node_id or origin.program_id} 的 {origin.slot} 程序{detail}。"
        raise origin.error("PROGRAM_SYNTAX", message, exc.lineno, exc.offset) from None

    # Register a real module so decorators such as @dataclass can resolve
    # annotations. The interpreter is discarded at the end of this round.
    name = f"_netsim_policy_{origin.node_id}_{origin.slot.replace('.', '_')}_{origin.program_id}"
    if scope is not None:
        name += f"_scope_{scope}"
    module = ModuleType(name)
    module.__dict__["__netsim_source__"] = origin
    spec = interface(text, origin.path)
    channels = {row.key: row.type for row in spec.signals}
    samples = {}

    def observe(**items):
        for k, v in items.items():
            valid = ((channels.get(k) == "number" and type(v) in (float, int) and abs(v) <= 1e100 and isfinite(v))
                     or (channels.get(k) == "text" and type(v) is str and len(v.encode()) <= 1024))
            if not valid or k in samples:
                raise origin.error("BAD_DECISION", "读数未声明、重复或不符合 INTERFACE 类型")
        samples.update(items)

    module.__dict__.update(observe=observe, __netsim_readings__=samples)
    if helpers:
        module.__dict__.update(helpers)
    sys.modules[name] = module
    entry = "on_frame" if origin.slot == "bridge" else "on_entry"
    count = 5
    try:
        exec(code, module.__dict__)
        cls = module.__dict__.get("Program")
        if not isinstance(cls, type):
            raise origin.error("PROGRAM_RUNTIME", "请定义无参 Program 类")
        instance = cls()
        samples.clear()
        if not isinstance(instance, cls):
            raise origin.error("PROGRAM_RUNTIME", "Program 必须构造本类实例")
        for spec in specs or [{"callback": entry, "inputs": range(5)}]:
            entry, count = spec["callback"], len(spec["inputs"])
            if spec.get("optional") and not hasattr(instance, entry):
                continue
            _signature(getattr(instance, entry, None), f"Program.{entry}", count)
        return instance
    except WorkerError:
        raise
    except BaseException as exc:
        problem = program_failure(exc)
        if problem is None:
            problem = origin.error(
                "PROGRAM_RUNTIME", f"需要无参 Program 类和接受{count}个参数的同步 {entry} 方法"
            )
        raise problem from None


def load_programs(project: dict) -> dict:
    """Build only the bindings of a validated run, in stable device order."""
    versions = {item["id"]: (i, item) for i, item in enumerate(project.get("programs", []))}
    extra = (project.get("protocols") or {}).get("programs", [])
    library = {p["id"]: (i, p) for i, p in enumerate(extra)}
    result = {}
    for node in sorted(project["nodes"], key=lambda item: item["id"]):
        node_id = node["id"]
        result[node_id] = {}
        for slot, version in effective_bindings(project, node).items():
            index, program = (library if version in library else versions)[version]
            origin = _Source(index, version, node_id, slot, version in library)
            result[node_id][slot] = _instantiate(origin, program["source"])
    return result


class LocalPrograms:
    """One local instance per selected version, or per role for a legacy project."""

    def __init__(self, library, node_id=None, *, shared=False, scope=None):
        self.roles = library["roles"]
        self._versions = {p["id"]: (i, p["source"]) for i, p in enumerate(library["programs"])}
        self._node = node_id
        self._instances = {}
        self._shared = shared
        self._scope = scope
        self._checked = set()
        self.observations = {}

    def attach(self, bindings, versions):
        # A pre-bound RIP receiver can also implement the sender callback.
        if self._shared:
            for protocol, program in bindings.items():
                version = versions[protocol]
                if version in self._versions:
                    self._instances[protocol, version] = program

    def invoke(self, protocol, role, callback, *, validate=None, **inputs):
        self.observations = {}
        selected = self.roles.get(protocol, {})
        if role not in selected:
            return None
        version = selected[role]
        if version is None:
            if (protocol, role, callback) != ("arp", "responder", "on_request"):
                raise ValueError("仅支持关闭 ARP 应答")
            return dict(action="ignore", reason="实验已关闭 ARP 应答")
        key = protocol, version if self._shared else role
        index, text = self._versions[version]
        origin = _Source(index, version, self._node, f"{protocol}.{role}", True)
        if key not in self._instances:
            self._instances[key] = _instantiate(origin, text, callbacks(protocol, role), scope=self._scope)
            self._checked.add((protocol, role))
        program = self._instances[key]
        if (protocol, role) not in self._checked:
            for spec in callbacks(protocol, role):
                method = spec["callback"]
                if spec.get("optional") and not hasattr(program, method):
                    continue
                try:
                    _signature(getattr(program, method, None), method, len(spec["inputs"]))
                except TypeError:
                    raise origin.error("PROGRAM_RUNTIME", f"请核对 {method} 方法及同步参数") from None
            self._checked.add((protocol, role))
        if (protocol, role, callback) == ("arp", "initiator", "on_reply") and not hasattr(program, callback):
            return None
        try:
            result = check_protocol(program, protocol, role, callback, **inputs)
            self.observations = readings(program)
            # A device can check invariants which require its own clock, header
            # or receive buffer. Never expose that verifier to the user's code.
            if validate is not None:
                validate(result)
            return result
        except BadDecision:
            method = getattr(program, callback, None)
            line = getattr(getattr(method, "__code__", None), "co_firstlineno", None)
            raise origin.error("BAD_DECISION", f"{origin.slot} 的 {callback} 返回了非法动作或字段", line) from None
