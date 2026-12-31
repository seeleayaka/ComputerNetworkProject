"""Release-owned interfaces. Reading an old project and running it are distinct operations."""
from functools import lru_cache
from pathlib import Path

from netsim.api import protocol_catalog

from .common import WireError, loads_json
from .extensions import ACTION_FIELDS, EXTENSION_CALLBACKS, TYPES, Extension, Interface, Reading, interface
from .lab import CATALOG
from .library import PROGRAM_ROLES

# Public built-in callbacks are fixed by the role catalog. Optional diagnostics
# must also be published, even though their values are supplied by Python.
AMOUNT = Reading(key="amount", name="用户字节", unit="B")
EXTENSIONS = ("temperature", "water", "tcp", "http", "mail", "vlan")


@lru_cache
def reference(protocol):
    if protocol not in EXTENSIONS:
        return None
    base = Path(__file__).resolve().parents[2] / "protocols" / "extensions"
    try:
        item = loads_json((base / (protocol + ".json")).read_text("utf-8"))
        for program in item["programs"]:
            program["source"] = (base / (program["id"] + ".py")).read_text("utf-8")
    except OSError:
        raise WireError("/extensions", "本机缺少已发布的协议目录，请检查安装包") from None
    return Extension.model_validate(item)


def check_release(items):
    for i, item in enumerate(items):
        path = f"/extensions/{i}"
        installed = reference(item.id)
        if not installed:
            raise WireError(path + "/id", "该协议未收录到本版目录，仅可查看工程与回放")
        for key in ("layer", "lower", "number", "openEvent", "name"):
            if getattr(item, key) != getattr(installed, key):
                raise WireError(path + "/" + key, "协议名称、层次、端口号和服务由发布版固定")
        expected = interface(installed.programs[0].source)
        for j, program in enumerate(item.programs):
            location = f"{path}/programs/{j}/source"
            if interface(program.source, location) != expected:
                raise WireError(location, "可重写处理逻辑，公开字段、读数和端口须符合已发布接口")


def check_builtin(programs, prefix):
    for i, program in enumerate(programs):
        key = getattr(program, "protocol", None) or program.slot
        path = f"{prefix}/{i}/source"
        spec = interface(program.source, path)
        if (key not in CATALOG or spec.fields or spec.ports
                or spec.signals and spec != Interface(signals=[AMOUNT])):
            raise WireError(path, "只能使用该协议公开的参数和已登记的读数")


def published_interfaces():
    """Expose fixed signatures and literal declarations, even before a network exists."""
    builtin = protocol_catalog()["protocols"]
    extensions = {}
    for protocol in EXTENSIONS:
        try:
            item = reference(protocol)
        except WireError as error:
            # A core-only build can still inspect the platform contracts.
            extensions[protocol] = dict(available=False, reason=error.message)
            continue
        spec = interface(item.programs[0].source)
        extensions[protocol] = dict(available=True, layer=item.layer, lower=item.lower, number=item.number,
                                    openEvent=item.openEvent, **spec.model_dump())
    return dict(builtin=builtin, optionalSignals=[AMOUNT.model_dump()], extensions=extensions,
                programRoles=[dict(protocol=p, role=r) for p, r in sorted(PROGRAM_ROLES)],
                callbacks=list(EXTENSION_CALLBACKS), actions=ACTION_FIELDS,
                ranges={key: dict(min=lo, max=hi) for key, (lo, hi) in TYPES.items()}, maxTextBytes=1024)


def check_eligibility(project):
    check_release(project.extensions)
    check_builtin(project.programs, "/programs")
    if project.protocols:
        check_builtin(project.protocols.programs, "/protocols/programs")
