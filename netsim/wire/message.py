"""V1 WebSocket envelopes. Session and run lifecycle belong to the service."""

import re
from typing import Annotated, Literal

from pydantic import Field, JsonValue, PositiveInt, TypeAdapter, ValidationError, field_validator, model_validator

from netsim.api.protocols import callbacks
from .common import LIMITS, Id, Model, Text, Version, WireError, check_size, model_error
from .experiment import ChainRequest, ChainResult, RoleCase, check_experiment
from .library import ProtocolLibrary, ProtocolName, check_library
from .project import Project, check_project, check_version
from .result import Completed, Playback, check_completed, check_prefix
from .release import check_builtin, check_eligibility, check_release
from .events import ExtensionCall, ExtensionIO, ServiceSite, VlanSite
from .extensions import Extension, Values, Number, check_definitions, fits, Observations


class Open(Model):
    token: Text = Field(repr=False)


class Limits(Model):
    maxNodes: PositiveInt
    maxLinks: PositiveInt
    maxPackets: PositiveInt
    maxTasks: PositiveInt
    maxEvents: PositiveInt
    maxInputBytes: PositiveInt
    maxResultBytes: PositiveInt
    timeoutMs: PositiveInt


class Ready(Model):
    build: Text
    limits: Limits


class Start(Model):
    project: Project
    trusted: Literal[True]


class ExtensionTest(Model):
    extensions: list[Extension] = Field(min_length=1, max_length=32)
    protocol: Id
    values: Values
    body: str = Field(pattern=r"^(?:[0-9a-fA-F]{2})*$", max_length=2920)
    srcPort: Number
    dstPort: Number
    trusted: Literal[True]


class TrialReference(Model):
    step: int = Field(ge=0, lt=16)
    command: int = Field(ge=0, lt=16)


class TrialInput(ExtensionIO):
    programId: Id
    callback: Literal["on_send", "on_receive", "on_timer"]
    meta: VlanSite | ServiceSite
    timerKey: Id | None = None
    take: TrialReference | None = None


class ExtensionScript(Model):
    extensions: list[Extension] = Field(min_length=1, max_length=32)
    protocol: Id
    calls: list[TrialInput] = Field(min_length=1, max_length=16)
    trusted: Literal[True]

    def check(self, item):
        available = {p.id for p in item.programs}
        role_fields = {}
        for i, step in enumerate(self.calls):
            path = f"/calls/{i}"
            timer = step.callback == "on_timer"
            if step.programId not in available:
                raise WireError(path + "/programId", "请选择本协议的版本")
            if (timer != (step.timerKey is not None) or timer and (step.hex or step.take)
                    or not timer and step.callback != "on_" + step.meta.role
                    or step.callback != "on_send" and step.values):
                raise WireError(path, "回调、输入、方向或定时器不匹配")
            if (item.lower == "bridge") != isinstance(step.meta, VlanSite) or (
                    isinstance(step.meta, ServiceSite) and step.meta.lower != item.lower):
                raise WireError(path + "/meta", "上下文与协议下层不匹配")
            if step.take and (step.hex or step.take.step >= i):
                raise WireError(path + "/take", "引用前序动作时请留空原始字节")
            if step.programId not in role_fields:
                role_fields[step.programId] = {f.key: f.type for f in item.fields_for(step.programId)}
            fields = role_fields[step.programId]
            if any(k not in fields or not fits(fields[k], v) for k, v in step.values.items()):
                raise WireError(path + "/values", "试验字段与协议不符")


class TrialStep(Model):
    tMs: int = Field(ge=0, le=120_000)
    nodeId: Id
    inputIndex: int | None = Field(default=None, ge=0, lt=16)
    data: ExtensionCall

    @model_validator(mode="after")
    def isolated(self):
        if self.inputIndex is None and self.nodeId not in ("Sender", "Receiver"):
            raise ValueError("两端试验缺少发送方或接收方")
        if self.data.callSeq is not None:
            raise ValueError("独测不可引用整网事件")
        return self


class ExtensionResult(Model):
    steps: list[TrialStep] = Field(min_length=1, max_length=256)


class RoleTest(Model):
    protocols: ProtocolLibrary
    case: RoleCase
    trusted: Literal[True]


class RoleResult(Model):
    observations: Observations | None = None
    protocol: ProtocolName
    role: Id
    callback: Id
    programId: Id | None
    result: dict[Id, JsonValue] | None


def check_trial(test: RoleTest):
    check_library(test.protocols, prefix="/protocols")
    case = test.case
    if case.role not in test.protocols.roles.get(case.protocol, {}):
        raise WireError("/protocols/roles", "请先选择要测试的角色程序")
    spec = next((s for s in callbacks(case.protocol, case.role) if s["callback"] == case.callback), None)
    if spec is None or set(spec["inputs"]) != case.inputs.keys():
        raise WireError("/protocols/roles", "测试入口或输入字段与角色不符")


class Accepted(Model):
    warnings: list[str]


class Cancelled(Model):
    reason: Text


ProjectPath = Annotated[
    str, Field(pattern=r"^/(format|version|nodes|links|programs|protocols|extensions|flows|actions|settings|steps|calls|lab|scenes|instruments|runtime)(/[A-Za-z0-9_-]+)*$")
]


class FaultSite(Model):
    tMs: int = Field(ge=-10_000, le=120_000)
    protocol: Id
    role: Id | None
    callback: Id | None
    portId: Id | None
    traceId: Annotated[str, Field(pattern=r"^[a-zA-Z0-9_-]{1,128}$")] | None
    evidence: Literal["prefix", "warmup", "size", "unavailable"]


class Failure(Model):
    code: Literal[
        "VERSION", "INVALID_PROJECT", "UNTRUSTED", "BUSY", "RUN_ID_REUSED",
        "PROGRAM_SYNTAX", "PROGRAM_RUNTIME", "BAD_DECISION", "LIMIT", "TIMEOUT", "INTERNAL",
    ]
    message: str = Field(min_length=1, max_length=512, pattern=r"^[^\x00-\x1f]*$")
    path: ProjectPath | None
    nodeId: Id | None
    programId: Id | None
    line: PositiveInt | None
    column: PositiveInt | None
    context: FaultSite | None = None
    partial: Playback | None = None

    @model_validator(mode="after")
    def checked_prefix(self):
        if not self.context:
            if self.partial:
                raise ValueError("中断证据缺少出错现场")
            return self
        if (self.code not in ("PROGRAM_RUNTIME", "PROGRAM_SYNTAX", "BAD_DECISION")
                or not self.nodeId or not self.programId
                or (self.context.evidence == "prefix") != (self.partial is not None)
                or (self.context.evidence == "warmup") != (self.context.tMs < 0)):
            raise ValueError("程序异常与中断现场不一致")
        if self.partial:
            node = self.partial.initial.nodes.get(self.nodeId)
            if (not node or self.context.tMs != self.partial.endMs
                    or self.context.portId and self.context.portId not in node.ports
                    or self.partial.sourceDigests is not None and self.programId not in self.partial.sourceDigests):
                raise ValueError("中断时刻、版本、设备或端口不符")
            check_prefix(self.partial)
        return self

    @field_validator("message")
    @classmethod
    def no_diagnostics(cls, value):
        if re.search(r"(?i)traceback|[a-z]:[\\/]|\\\\|/[^/\s]+/", value):
            raise ValueError("错误消息不得包含路径或堆栈")
        return value


class Envelope[Kind, Key, Payload](Model):
    v: Version
    type: Kind
    runId: Key
    payload: Payload


type RunId = Annotated[str, Field(min_length=1, max_length=128)]

Message = Annotated[
    Envelope[Literal["session.open"], None, Open]
    | Envelope[Literal["session.ready"], None, Ready]
    | Envelope[Literal["run.start"], RunId, Start]
    | Envelope[Literal["protocol.test"], RunId, RoleTest]
    | Envelope[Literal["protocol.completed"], RunId, RoleResult]
    | Envelope[Literal["protocol.chain"], RunId, ChainRequest]
    | Envelope[Literal["protocol.chain.completed"], RunId, ChainResult]
    | Envelope[Literal["extension.test"], RunId, ExtensionTest | ExtensionScript]
    | Envelope[Literal["extension.completed"], RunId, ExtensionResult]
    | Envelope[Literal["run.accepted"], RunId, Accepted]
    | Envelope[Literal["run.cancel"], RunId, Model]
    | Envelope[Literal["run.completed"], RunId, Completed]
    | Envelope[Literal["run.cancelled"], RunId, Cancelled]
    | Envelope[Literal["run.error"], RunId, Failure],
    Field(discriminator="type"),
]
MESSAGE = TypeAdapter(Message)


def validate_message(data: dict) -> Message:
    if not isinstance(data, dict):
        raise WireError(None, "消息必须是对象")
    kind = data.get("type")
    starts = ("run.start", "protocol.test", "protocol.chain", "extension.test")
    limit = "maxInputBytes" if kind in (*starts, "session.open", "run.cancel") else "maxResultBytes"
    check_size(data, LIMITS[limit])
    if type(data.get("v")) is not int or data["v"] != 1:
        raise WireError(None, "消息版本不兼容", "VERSION")
    payload = data.get("payload")
    if kind in starts and isinstance(payload, dict):
        # Literal[True] alone would also match the integer 1 in Python.
        if payload.get("trusted") is not True:
            raise WireError(None, "请先确认信任本轮程序", "UNTRUSTED")
        if kind == "run.start":
            check_version(payload.get("project"))
    try:
        message = MESSAGE.validate_python(data)
    except ValidationError as exc:
        raise model_error(exc, message=True) from None
    if message.type == "run.start":
        check_project(message.payload.project, for_run=True)
        check_eligibility(message.payload.project)
    elif message.type == "protocol.test":
        check_trial(message.payload)
        check_builtin(message.payload.protocols.programs, "/protocols/programs")
    elif message.type == "extension.test":
        test = message.payload
        items = check_definitions(test.extensions)
        check_release(test.extensions)
        if test.protocol not in items:
            raise WireError("/extensions", "请选择要试验的协议")
        if isinstance(test, ExtensionScript):
            test.check(items[test.protocol])
        else:
            fields = {f.key: f.type for f in items[test.protocol].fields_for()}
            if any(k not in fields or not fits(fields[k], v) for k, v in test.values.items()):
                raise WireError("/extensions", "试验字段与协议不符")
    elif message.type == "protocol.chain":
        check_experiment(message.payload.experiment)
        check_builtin(message.payload.experiment.protocols.programs, "/protocols/programs")
    elif message.type == "run.completed":
        check_completed(message.payload)
    return message
