"""Read-only extraction of a real callback. No program is imported or evaluated."""
from copy import deepcopy
import json
from pathlib import Path
import sys

from netsim.hardware.observe import verify_project
from netsim.wire import WireError, validate_library, validate_message, validate_project
from netsim.wire.calls import recorded_calls
from netsim.wire.common import LIMITS, check_size
from netsim.wire.files import read_json, read_project


def _library(project, case, version):
    # A captured case is topology-free. Project only the chosen program and
    # prerequisites, translating a legacy slot without altering its source.
    protocol, role = case["protocol"], case["role"]
    roles = {role: version}
    current = project.get("protocols") or {}
    if protocol == "arp" and role == "responder":
        roles["initiator"] = current["roles"]["arp"]["initiator"]
    programs = []
    for item in [*current.get("programs", []), *project.get("programs", [])]:
        if item["id"] in roles.values():
            fields = {k: item[k] for k in ("id", "name", "source", "revision")}
            programs.append(dict(protocol=protocol, **fields))
    library = dict(format="python-lab-protocols", version=1, programs=programs, roles={protocol: roles})
    validate_library(library)
    return library


def _pair(data, project):
    if not isinstance(data, dict):
        raise WireError("/message", "回放消息必须是 JSON 对象")
    if data.get("format") == "python-lab-replay":
        if (project is not None or type(data.get("version")) is not int or data["version"] != 1
                or set(data) != {"format", "version", "project", "message"}):
            raise WireError(None, "回放包只接受随包的 v1 工程与结果")
        project, data = data["project"], data["message"]
    if project is None:
        raise WireError(None, "独立回放需提供原始工程，若另选了协议库也需一并提供")
    validate_project(project)
    validate_message(data)
    if data["type"] != "run.completed":
        raise WireError(None, "仅支持完整的 run.completed 回放")
    if data["payload"].get("sourceDigests") is None:
        raise WireError("/settings/captureInputs", "该回放无输入快照，请启用 captureInputs 后重新运行")
    verify_project(project, data["payload"])
    return project, data


def _rows(event):
    for i, (protocol, role, method, row, result) in enumerate(recorded_calls(event["kind"], event["data"])):
        if not row.get("inputs"):
            continue
        origin = {key: event[key] for key in ("seq", "tMs", "traceId", "nodeId", "portId")}
        origin["programId"] = row["programId"]
        if event["kind"] == "RIP_RX":
            origin["entry"] = i
        case = dict(protocol=protocol, role=role, callback=method, inputs=row["inputs"])
        yield origin, case, result


def extract(data, project=None, *, seq=None, entry=None, part="case"):
    """List replayable events or select one. RIP entry indices are zero-based."""
    project, message = _pair(data, project)
    events = message["payload"]["events"]
    if seq is None:
        if entry is not None or part != "case":
            raise WireError(None, "选择条目或导出内容时需要指定事件序号")
        return [dict(**origin, protocol=case["protocol"], role=case["role"], callback=case["callback"])
                for event in events for origin, case, _ in _rows(event)]
    if type(seq) is not int or not 1 <= seq <= len(events):
        raise WireError(None, "事件序号超出本轮回放")
    event = events[seq - 1]
    if event["kind"] == "RIP_RX":
        if type(entry) is not int or not 0 <= entry < len(event["data"]["entries"]):
            raise WireError(None, "请选择 RIP 条目，索引从 0 开始")
    elif entry is not None:
        raise WireError(None, "只有 RIP_RX 可以指定条目")
    for origin, case, result in _rows(event):
        if origin.get("entry") != entry:
            continue
        if part == "case":
            value = deepcopy(case)
        elif part == "result":
            value = deepcopy(result)
        elif part == "library":
            value = _library(project, case, origin["programId"])
        elif part == "experiment":
            from netsim.wire import validate_experiment
            value = dict(format="python-lab-experiment", version=1,
                         protocols=_library(project, case, origin["programId"]),
                         steps=[dict(id="call", case=deepcopy(case), expect=deepcopy(result))])
            validate_experiment(value)
        else:
            raise WireError(None, "不支持的导出类型")
        check_size(value, LIMITS["maxInputBytes"])
        return value
    raise WireError(None, "所选事件没有可复测的程序调用")


def configure(parser):
    parser.add_argument("replay", type=Path, help="工作台回放包或独立 run.completed 文件")
    parser.add_argument("--project", type=Path, help="独立回放所用的原工程")
    parser.add_argument("--library", type=Path, help="运行时另选的协议库")
    parser.add_argument("--seq", type=int, help="事件序号，省略时列出可用调用")
    parser.add_argument("--entry", type=int, help="RIP_RX 条目索引，从 0 开始")
    parser.add_argument("--part", choices=("case", "library", "result", "experiment"), default="case",
                        help="独立测试输入、原程序库、当时的输出或带原始对照的实验")
    parser.add_argument("--output", type=Path, help="写入新文件，省略时输出到终端")


def main(args):
    try:
        if args.library and not args.project:
            raise WireError(None, "指定独立协议库时请同时提供原始工程")
        project = read_project(args.project, args.library) if args.project else None
        value = extract(read_json(args.replay, result=True), project,
                        seq=args.seq, entry=args.entry, part=args.part)
        raw = (json.dumps(value, ensure_ascii=False, separators=(",", ":")) + "\n").encode()
        if args.output:
            with args.output.open("xb") as file:
                file.write(raw)
        else:
            sys.stdout.buffer.write(raw)
        return 0
    except WireError as exc:
        error = str(exc)
    except FileExistsError:
        error = "输出已存在，请指定新文件"
    except OSError:
        error = "无法读写本地文件"
    print(error, file=sys.stderr)
    return 2
