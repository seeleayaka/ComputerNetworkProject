"""One-fault exercises derived from reviewed scenarios. Never execute a submission."""
from copy import deepcopy
from pathlib import Path
import re
from typing import Annotated, Literal

from pydantic import Field, ValidationError

from netsim import study
from netsim.wire import WireError, validate_project
from netsim.wire.calls import input_digest
from netsim.wire.common import Id, IPv4, Model, Version
from netsim.wire.files import read_json


class _Answer(Model):
    field: Literal["answerIp"]
    flowId: Id
    value: IPv4 | None


class _Interface(Model):
    field: Literal["bits", "mtu"]
    nodeId: Id
    portId: Id
    value: int


_LEVELS = ("入门", "进阶", "挑战")
_SLUG = r"[A-Za-z][A-Za-z0-9_-]{0,63}"


class _Challenge(Model):
    format: Literal["python-lab-challenge"]
    version: Version
    name: str = Field(min_length=1, max_length=80)
    level: Literal["入门", "进阶", "挑战"]
    summary: str = Field(min_length=1, max_length=480)
    hints: list[Annotated[str, Field(min_length=1, max_length=320)]] = Field(min_length=3, max_length=3)
    studyId: str = Field(pattern="^" + _SLUG + "$")
    fault: Annotated[_Answer | _Interface, Field(discriminator="field")]


def _target(project, fault):
    if isinstance(fault, _Answer):
        for flow in project["flows"]:
            if flow["id"] == fault.flowId and (flow.get("traffic") or {}).get("kind") == "dns":
                return flow["traffic"]
    else:
        for node in project["nodes"]:
            if node["id"] == fault.nodeId:
                return next((p for p in node["ports"] if p["id"] == fault.portId), None)
    return None


def _read(root, key):
    if not isinstance(key, str) or not re.fullmatch(_SLUG, key):
        raise WireError(None, "没有此挑战")
    for folder in (root, root / "challenges", root / "studies"):
        if not folder.is_dir() or folder.is_symlink() or folder.is_junction():
            raise WireError(None, "挑战资源不可用")
    path = root / "challenges" / f"{key}.challenge.json"
    if path.is_symlink():
        raise WireError(None, "挑战资源不可用")
    raw = read_json(path)
    try:
        card = _Challenge.model_validate(raw)
    except ValidationError:
        raise WireError(None, "挑战文件格式错误") from None
    scene = root / f"{card.studyId}.project.json"
    rules = root / "studies" / f"{card.studyId}.study.json"
    if scene.is_symlink() or rules.is_symlink():
        raise WireError(None, "挑战配套文件不可用")
    original, preset = read_json(scene), read_json(rules)
    study.plan(dict(project=original, study=preset))
    broken = deepcopy(original)
    owner = _target(broken, card.fault)
    field = card.fault.field
    if owner is None or owner[field] == card.fault.value:
        raise WireError(None, "故障必须更改一个已有配置")
    owner[field] = card.fault.value
    study.plan(dict(project=broken, study=preset))
    return raw, card, original, broken, preset


def _summary(key, card):
    return dict(id=key, name=card.name, level=card.level, summary=card.summary, studyId=card.studyId)


def presets(root: Path):
    folder = root / "challenges"
    if any(not d.is_dir() or d.is_symlink() or d.is_junction() for d in (root, folder)):
        return
    found = []
    for path in sorted(folder.glob("*.challenge.json")):
        key = path.name.removesuffix(".challenge.json")
        try:
            raw, card, *_ = _read(root, key)
        except WireError:
            continue
        found.append((_summary(key, card), raw))
    yield from sorted(found, key=lambda row: _LEVELS.index(row[0]["level"]))


def load(root: Path, key: str):
    _, card, _, broken, preset = _read(root, key)
    return dict(_summary(key, card), hints=card.hints, project=broken, study=preset)


def check(root: Path, key: str, body):
    """Validate the editable field separately from the measured outcome.

    A correct configuration alone is not a pass. The caller must run the
    returned canonical plan against this exact submission as well.
    """
    if not isinstance(body, dict) or set(body) != {"project"}:
        raise WireError(None, "只提交当前工程，判据取自本机挑战")
    candidate = body["project"]
    validate_project(candidate)
    _, card, original, _, preset = _read(root, key)
    restored = deepcopy(candidate)
    target = _target(restored, card.fault)
    field = card.fault.field
    if target is not None:
        expected = _target(original, card.fault)[field]
        repaired = target[field] == expected
        target[field] = expected
        if input_digest(restored) == input_digest(original):
            note = ("配置与目标相符，仍需所有组实测通过" if repaired
                    else "目标配置尚未恢复。可运行完整方案，查看没有通过的判据与事件")
            return dict(eligible=True, repaired=repaired, note=note, study=preset)
    return dict(eligible=False, repaired=False, study=preset,
                note="其他仿真输入也已改变。请恢复无关改动，或重新打开挑战，只修改题目要求的一处配置")
