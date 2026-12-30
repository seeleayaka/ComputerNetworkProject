"""Data-only experiment plans. A study cannot import, address or run a program."""
from typing import Annotated, Literal, NotRequired, TypedDict

from pydantic import Field, ValidationError

from .common import ID_PATTERN, LIMITS, Id, Model, Version, WireError, check_size, model_error

MAX_ROWS = 12
MAX_RULES = 8
MAX_STUDY_BYTES = 16 * 1024

# Keep measurements and expected values exactly representable in the workbench.
type Threshold = Annotated[float, Field(ge=-1_000_000_000_000, le=1_000_000_000_000)]


class Sweep(Model):
    variable: str = Field(min_length=1, max_length=100)
    values: list[int] = Field(min_length=2, max_length=MAX_ROWS)


class Scope(TypedDict):
    metric: Id | Annotated[str, Field(pattern=rf"^reading\.{ID_PATTERN}\.{ID_PATTERN}$")]
    nodeId: NotRequired[Id]
    flowId: NotRequired[Id]
    ordinal: NotRequired[Annotated[int, Field(ge=1, le=LIMITS["maxPackets"])]]


class Observation(Scope):
    op: Literal["observe"]


class Criterion(Scope):
    op: Literal["==", "!=", "<", "<=", ">", ">="]
    expected: Threshold | Annotated[list[Threshold], Field(min_length=2, max_length=MAX_ROWS)]


class Study(Model):
    format: Literal["python-lab-study"]
    version: Version
    name: str = Field(min_length=1, max_length=80, pattern=r"^[^\x00-\x1f\x7f]+$")
    sweep: Sweep | None
    rules: list[Annotated[Observation | Criterion, Field(discriminator="op")]] = Field(
        min_length=1, max_length=MAX_RULES
    )


def validate_study(data: dict) -> Study:
    check_size(data, MAX_STUDY_BYTES)
    try:
        study = Study.model_validate(data)
    except ValidationError as exc:
        problem = model_error(exc)
        raise WireError("/study" + (problem.path or ""), "请检查对比设置。" + problem.message, problem.code) from None
    if not study.name.strip():
        raise WireError("/study/name", "请填写实验名称")
    sweep = study.sweep
    if sweep and len(set(sweep.values)) != len(sweep.values):
        raise WireError("/study/sweep/values", "对照值不能重复")
    for i, rule in enumerate(study.rules):
        path = f"/study/rules/{i}"
        expected = rule.get("expected")
        if isinstance(expected, list) and (not sweep or len(expected) != len(sweep.values)):
            raise WireError(path + "/expected", "分组期望值必须与对照值一一对应")
        if "ordinal" in rule and "flowId" not in rule:
            raise WireError(path + "/ordinal", "指定第几包前请先选择一条流")
    return study
