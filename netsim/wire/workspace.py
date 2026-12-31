"""Non-executable v2 workspace envelopes around the single v1 execution model."""
from typing import Annotated, Literal

from pydantic import Field, FiniteFloat, SkipValidation, ValidationError

from .common import LIMITS, Id, Mac, Model, WireError, model_error
from .lab import LabPlan, NativeInput
from .message import Envelope, RunId
from .project import Action, DropOnce, Flow, Link, Medium, Mtu, Objective, Project, SceneDevice, Settings
from .result import Completed
from .runtime import Control

MAX_PLANS = 25  # One active schedule and up to 24 legacy scenes.
MAX_DRAFT = 2 * LIMITS["maxInputBytes"]
MAX_RECORD = MAX_DRAFT + LIMITS["maxResultBytes"] + 8192
Version2 = Annotated[int, Field(ge=2, le=2)]
Label = Annotated[str, Field(min_length=1, max_length=80, pattern=r"^[^\x00-\x1f\x7f]+$")]


class PhysicalPort(Model):
    id: Id
    medium: Medium
    mtu: Mtu
    mac: Mac | None


class PhysicalNode(Model):
    id: Id
    type: Literal["host", "router", "switch"]
    x: FiniteFloat
    y: FiniteFloat
    ports: list[PhysicalPort]


class TopologyFile(Model):
    format: Literal["netlab-topology"]
    version: Version2
    nodes: list[PhysicalNode] = Field(max_length=LIMITS["maxNodes"])
    links: list[Link] = Field(max_length=LIMITS["maxLinks"])


class LinkCommand(Action):
    kind: Literal["link"]


class FragmentCommand(DropOnce):
    kind: Literal["fragment"]


class TcpCommand(Model):
    kind: Literal["tcp"]
    flowId: Id
    fault: Literal["first_data", "first_ack"]


Command = Annotated[LinkCommand | FragmentCommand | TcpCommand | Control, Field(discriminator="kind")]


class Operations(Model):
    inputs: list[NativeInput] = Field(default_factory=list, max_length=LIMITS["maxPackets"])
    flows: list[Flow] = Field(default_factory=list, max_length=LIMITS["maxPackets"])
    actions: list[Action] = Field(default_factory=list, max_length=512)
    controls: list[Command] = Field(default_factory=list, max_length=512)


class Arrangement(Operations):
    id: Id
    name: Label
    # Legacy schedules can carry more link actions than one new temporary operation list.
    # Keep their original project, execution and result budgets when reopening them.
    actions: list[Action] = Field(default_factory=list)
    lab: LabPlan | None = None
    settings: Settings | None = None
    objective: Objective | None = None
    devices: dict[Id, SceneDevice] = Field(default_factory=dict)
    roles: dict[str, dict[str, Id | None]] = Field(default_factory=dict)
    versions: dict[Id, dict[Literal["send", "receive"], Id]] = Field(default_factory=dict)


class Snapshot(Model):
    format: Literal["netlab-snapshot"]
    version: Version2
    project: Project
    plans: list[Arrangement] = Field(default_factory=list, max_length=MAX_PLANS)


class Variation(Model):
    variable: str = Field(min_length=1, max_length=100)
    value: int


class Prepare(Model):
    snapshot: Snapshot
    planId: Id | None = None
    temporary: Operations = Field(default_factory=Operations)
    variation: Variation | None = None


class RecordFile(Model):
    format: Literal["netlab-record"]
    version: Version2
    name: Label
    note: str = Field(default="", max_length=1024)
    request: Prepare
    # The service calls validate_message once, including version, size and causal checks.
    message: SkipValidation[Envelope[Literal["run.completed"], RunId, Completed]]


def parse(model, raw):
    try:
        return model.model_validate(raw)
    except ValidationError as exc:
        raise model_error(exc) from None


def fields(body, required, optional=()):
    if not isinstance(body, dict) or not set(required) <= body.keys() <= set(required) | set(optional):
        raise WireError(None, "请求字段不完整或含未知字段")
