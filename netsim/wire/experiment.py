"""Portable experiments join declared callback outputs to later inputs."""
from typing import Literal

from pydantic import Field, JsonValue, ValidationError, model_validator

from netsim.api.protocols import callbacks

from .calls import verify_call
from .extensions import Observations
from .common import LIMITS, Id, Model, Version, WireError, check_size, model_error
from .library import ProtocolLibrary, ProtocolName, check_library

MAX_STEPS = 32
MAX_REFERENCES = 256


class RoleCase(Model):
    protocol: ProtocolName
    role: Id
    callback: Id
    inputs: dict[Id, JsonValue]


class Reference(Model):
    source: Id = Field(alias="$from")
    field: Id
    index: int | None = Field(default=None, ge=0, le=65_535)
    view: Literal["value", "byteLength", "ipv4Length", "ipv4Header", "ipv4Payload", "ipv4Piece"] = "value"


class Step(Model):
    id: Id
    case: RoleCase
    instance: Id | None = None
    expect: dict[Id, JsonValue] | None = None


class Experiment(Model):
    format: Literal["python-lab-experiment"]
    version: Version
    protocols: ProtocolLibrary
    steps: list[Step] = Field(min_length=1, max_length=MAX_STEPS)


class ChainRequest(Model):
    experiment: Experiment
    trusted: Literal[True]


class StepResult(Model):
    observations: Observations | None = None
    id: Id
    protocol: ProtocolName
    role: Id
    callback: Id
    programId: Id
    status: Literal["completed", "skipped", "blocked"]
    inputs: dict[Id, JsonValue] | None
    result: dict[Id, JsonValue] | None
    differences: list[Id] | None
    blockedBy: Id | None
    blockedField: Id | None

    @model_validator(mode="after")
    def check_status(self):
        spec = next((s for s in callbacks(self.protocol, self.role) if s["callback"] == self.callback), None)
        if not spec:
            raise ValueError("未知的组合回调")
        blocked = self.status == "blocked"
        if (blocked != (self.blockedBy is not None) or blocked != (self.blockedField is not None)
                or blocked != (self.inputs is None)
                or not blocked and set(spec["inputs"]) != self.inputs.keys()):
            raise ValueError("组合输入与阻塞信息不符")
        if self.status == "completed":
            if self.result is None or self.result.keys() != set(spec["outputs"]):
                raise ValueError("组合步骤的输出字段不完整")
            verify_call(self.protocol, self.role, self.callback, self.inputs, self.result)
        elif self.result is not None or self.differences is not None or self.observations is not None:
            raise ValueError("未执行的步骤没有结果和差异")
        if self.status == "skipped" and not spec.get("optional"):
            raise ValueError("仅可跳过可选回调")
        if self.differences is not None and (len(set(self.differences)) != len(self.differences)
                                             or not set(self.differences) <= set(spec["outputs"])):
            raise ValueError("差异字段与协议输出不符")
        return self


class ChainResult(Model):
    steps: list[StepResult] = Field(min_length=1, max_length=MAX_STEPS)

    @model_validator(mode="after")
    def check_order(self):
        done = {}
        for step in self.steps:
            if step.id in done:
                raise ValueError("组合步骤 ID 重复")
            if step.blockedBy is not None and (
                step.blockedBy not in done or step.blockedField not in done[step.blockedBy]
            ):
                raise ValueError("阻塞来源应是之前的步骤及其声明的输出")
            spec = next(h for h in callbacks(step.protocol, step.role) if h["callback"] == step.callback)
            done[step.id] = spec["outputs"]
        return self


def map_inputs(value, resolve, *, depth=0):
    """Only a map with $from is a reference. Never evaluate expressions or attributes."""
    if depth > 16:
        raise WireError(None, "组合输入嵌套超过 16 层", "LIMIT")
    if isinstance(value, list):
        return [map_inputs(item, resolve, depth=depth + 1) for item in value]
    if isinstance(value, dict):
        if "$from" in value:
            return resolve(Reference.model_validate(value))
        return {key: map_inputs(item, resolve, depth=depth + 1) for key, item in value.items()}
    return value


def check_experiment(experiment):
    check_library(experiment.protocols, prefix="/protocols")
    outputs = {}
    count = 0

    def check_reference(ref):
        nonlocal count
        count += 1
        if count > MAX_REFERENCES:
            raise WireError(None, "组合引用超过 256 处", "LIMIT")
        if ref.source not in outputs or ref.field not in outputs[ref.source]:
            raise WireError(None, "只能引用前序步骤声明的输出字段")
        if ref.index is not None and ref.field not in ("packets", "entries", "outputs"):
            raise WireError(None, "只能对列表输出指定索引")
        if ref.view != "value" and (ref.field not in ("raw", "payload", "packets")
                                    or ref.field == "packets" and ref.index is None):
            raise WireError(None, "字节视图只适用于报文字节串或单个数据报")

    for i, step in enumerate(experiment.steps):
        case, path = step.case, f"/steps/{i}"
        if step.id in outputs:
            raise WireError(path + "/id", "组合步骤 ID 重复")
        if not experiment.protocols.roles.get(case.protocol, {}).get(case.role):
            raise WireError(path + "/case/role", "请先选择并启用对应角色的程序")
        spec = next((s for s in callbacks(case.protocol, case.role) if s["callback"] == case.callback), None)
        if not spec or case.inputs.keys() != set(spec["inputs"]):
            raise WireError(path + "/case", "组合回调或输入字段与角色不符")
        if step.expect is not None and (not step.expect or not step.expect.keys() <= set(spec["outputs"])):
            raise WireError(path + "/expect", "对照字段必须是该回调的输出")
        for field, value in case.inputs.items():
            try:
                map_inputs(value, check_reference)
            except ValidationError:
                raise WireError(path + "/case/inputs/" + field, "请检查引用步骤、输出字段、索引和视图") from None
            except WireError as problem:
                raise WireError(path + "/case/inputs/" + field, problem.message, problem.code) from None
        outputs[step.id] = set(spec["outputs"])


def validate_experiment(data):
    check_size(data, LIMITS["maxInputBytes"])
    try:
        experiment = Experiment.model_validate(data)
    except ValidationError as exc:
        raise model_error(exc) from None
    check_experiment(experiment)
    return experiment
