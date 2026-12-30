"""Offline checks, local fixture server and opt-in execution of trusted projects."""
import argparse
import asyncio
import json
from multiprocessing import freeze_support
from pathlib import Path
import sys
from uuid import uuid4


def _json_line(envelope: dict) -> bytes:
    text = json.dumps(envelope, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
    return (text + "\n").encode("utf-8")


def _failure(key, problem) -> int:
    from netsim.service.app import error

    sys.stderr.buffer.write(_json_line(error(key, problem)))
    return 1


def _provider_options(args):
    if args.stack == "protocols":
        from netsim.runner.provider import local_provider

        return {"provider": local_provider()}
    return {}


def _read_results(args) -> int:
    from netsim.report import compare, packet_csv, report
    from netsim.wire import WireError
    from netsim.wire.files import read_json, read_project

    try:
        first = read_json(args.result, result=True)
        if args.command == "compare":
            delta = compare(first, read_json(args.other, result=True))
            sys.stdout.buffer.write(_json_line(delta))
            return 0 if delta["equal"] else 1
        project = read_project(args.project, args.library) if args.project else None
        summary = report(first, project=project, seq=args.seq, link_id=args.link, route=args.route)
        if args.csv:
            data = packet_csv(summary)
            with args.csv.open("xb") as output:
                output.write(data)
        sys.stdout.buffer.write(_json_line(summary))
        return 0
    except WireError as exc:
        problem = dict(code=exc.code, path=exc.path, message=exc.message)
    except FileExistsError:
        problem = dict(code="OUTPUT_EXISTS", path=None, message="CSV 已存在，请使用新文件名")
    except OSError:
        problem = dict(code="IO", path=None, message="无法写入文件或标准输出")
    sys.stderr.buffer.write(_json_line(problem))
    return 2


def _experiment(args) -> int:
    from netsim.service.app import run_trial
    from netsim.wire import WireError, validate_experiment
    from netsim.wire.files import read_json

    key = "experiment-" + uuid4().hex
    try:
        if args.output and (args.output.exists() or args.output.is_symlink()):
            raise FileExistsError
        value = read_json(args.file)
        if args.library:
            value["protocols"] = read_json(args.library)
        checked = validate_experiment(value)
        if args.check:
            result = dict(valid=True, steps=[s.id for s in checked.steps])
        else:
            result = asyncio.run(run_trial(dict(experiment=value, trusted=args.trusted_local), key, chain=True))
            if result["type"] == "run.error":
                sys.stderr.buffer.write(_json_line(result))
                return 1
        if args.output:
            with args.output.open("xb") as target:
                target.write(_json_line(result))
        else:
            sys.stdout.buffer.write(_json_line(result))
        return 0
    except WireError as problem:
        return _failure(key, problem)
    except FileExistsError:
        return _failure(key, WireError(None, "输出文件已存在，请选择新文件"))
    except OSError:
        return _failure(key, WireError(None, "无法写入实验结果"))


def _run(args) -> int:
    from netsim.service import app
    from netsim.wire.files import read_project
    from netsim.wire import WireError

    key = "cli-" + uuid4().hex
    try:
        if not args.trusted_local:
            raise WireError(None, "请先审核工程源码，再显式指定 --trusted-local", "UNTRUSTED")
        if args.output and (args.output.exists() or args.output.is_symlink()):
            raise FileExistsError
        project = read_project(args.project, args.library)
        envelope = asyncio.run(app.run_project(project, key, **_provider_options(args)))
        data = _json_line(envelope)
        if envelope["type"] == "run.error":
            sys.stderr.buffer.write(data)
            return 1
        if args.output:
            # Exclusive creation also covers a file appearing during simulation.
            with args.output.open("xb") as output:
                output.write(data)
        else:
            sys.stdout.buffer.write(data)
        return 0
    except WireError as problem:
        return _failure(key, problem)
    except FileExistsError:
        return _failure(key, WireError(None, "输出文件已存在，请选择新文件"))
    except OSError:
        return _failure(key, WireError(None, "无法写入结果文件或输出流"))
    except Exception:
        return _failure(key, WireError(None, "工程运行失败", "INTERNAL"))


class _Parser(argparse.ArgumentParser):
    def error(self, message):
        # argparse's diagnostic can contain a raw path supplied on the command line.
        if sys.argv[1:2] == ["run"]:
            from netsim.wire import WireError

            usage = "用法为 run PROJECT --trusted-local [--library FILE] [--stack protocols] [--output FILE]"
            _failure("cli-usage", WireError(None, usage))
            raise SystemExit(2)
        super().error(message)


def main():
    from netsim.hardware.__main__ import configure, inspect

    if len(sys.argv) == 1 and getattr(sys, "frozen", False):
        from netsim.hardware import CONTRACTS

        if (CONTRACTS.parents[1] / "studio/dist/index.html").is_file():
            from netsim.service.desktop import launch

            return launch()

    parser = _Parser(description="Python 网络实验平台", allow_abbrev=False)
    commands = parser.add_subparsers(dest="command", required=True)
    check = commands.add_parser("check", help="检查工程装配和时序，不执行源码。省略工程时自检 D1 样例")
    check.add_argument("project", type=Path, nargs="?", metavar="PROJECT")
    viewer = configure(commands.add_parser("inspect", help="只读查看设备及其历史状态", allow_abbrev=False))
    report = commands.add_parser("report", help="从回放复核逐包指标和故障时序", allow_abbrev=False)
    report.add_argument("result", type=Path, metavar="RESULT")
    report.add_argument("--project", type=Path, help="与本轮工程核对端口、连线、动作和流量")
    report.add_argument("--seq", type=int, help="只汇总指定事件及以前的观测，0 为初始状态")
    report.add_argument("--csv", type=Path, help="新建 UTF-8 逐包 CSV 文件")
    report.add_argument("--link", help="按指定链路每次实际通断变化分组")
    report.add_argument("--route", nargs=2, metavar=("NODE", "PREFIX"), help="关注指定节点的路由前缀")
    compare = commands.add_parser("compare", help="对比两轮回放，忽略 runId", allow_abbrev=False)
    compare.add_argument("result", type=Path, metavar="FIRST")
    compare.add_argument("other", type=Path, metavar="SECOND")
    serve = commands.add_parser("serve", help="启动本机服务，默认仅回放样例", allow_abbrev=False)
    serve.add_argument("--port", type=int, help="本机端口 1024–65535，默认 8792")
    run = commands.add_parser("run", help="在独立进程中运行已审核的本机工程", allow_abbrev=False)
    run.add_argument("project", type=Path, metavar="PROJECT")
    run.add_argument("--output", type=Path, metavar="FILE", help="新建结果文件，默认输出到标准输出")
    for command in (check, report, run):
        command.add_argument("--library", type=Path, metavar="FILE", help="本次使用的独立协议库，不修改原工程")
    from netsim.protocol_cli import configure as configure_library
    configure_library(commands.add_parser("protocol", help="查看协议目录，组装或验证独立协议库", allow_abbrev=False))
    from netsim.extract import configure as configure_extract
    configure_extract(commands.add_parser("extract", help="从整网回放提取真实的协议调用", allow_abbrev=False))
    experiment = commands.add_parser("experiment", help="检查或运行不需要拓扑的测试步骤", allow_abbrev=False)
    experiment.add_argument("file", type=Path, help="实验 JSON")
    experiment.add_argument("--library", type=Path, help="本轮使用的独立协议库")
    experiment.add_argument("--output", type=Path, help="将结果写入新文件")
    mode = experiment.add_mutually_exclusive_group(required=True)
    mode.add_argument("--check", action="store_true", help="校验步骤和引用，不执行 Python")
    mode.add_argument("--trusted-local", action="store_true", help="在独立进程运行已审核的本地实验")
    for command in (serve, run):
        command.add_argument("--trusted-local", action="store_true",
                             help="允许执行可信本机工程的 Python 代码，工作进程不提供安全沙箱")
        command.add_argument("--stack", choices=("probe", "protocols"),
                             help="可信运行时默认使用同网段 probe。protocols 使用本机 C 组实现")
    args = parser.parse_args()
    if args.command == "experiment":
        return _experiment(args)
    if args.command == "extract":
        from netsim.extract import main as extract
        return extract(args)
    if args.command == "protocol":
        from netsim.protocol_cli import main as protocol
        return protocol(args)
    if args.command in ("check", "report") and args.library and not args.project:
        parser.error("使用 --library 时需要指定工程")
    if args.command in ("report", "compare"):
        return _read_results(args)
    if args.command == "inspect":
        return inspect(args, viewer)
    if args.command == "check":
        from netsim.core.plan import plan
        from netsim.hardware import catalog
        from netsim.service.app import example_response, sample
        from netsim.wire import WireError, validate_project
        from netsim.wire.files import read_project

        if args.project is not None:
            try:
                report = plan(read_project(args.project, args.library))
            except WireError as exc:
                return _failure("cli-check", exc)
            sys.stdout.buffer.write(_json_line(report))
            return 0

        blank = sample("blank.project.json")
        validate_project(blank, for_run=False)
        lan3 = sample("lan3.project.json")
        validate_project(lan3)
        response = example_response(lan3, "smoke")
        if response["type"] != "run.completed":
            raise SystemExit("invalid fixture")
        print("D1 synthetic | devices:", ", ".join(catalog()["devices"]),
              "| events:", len(response["payload"]["events"]))
    elif args.command == "serve":
        import uvicorn
        from netsim.service.app import create_app, server_options
        from netsim.wire import WireError

        if args.stack and not args.trusted_local:
            parser.error("指定协议栈须显式传入 --trusted-local")
        try:
            options = server_options(port=args.port)
            server = create_app(trusted_local=args.trusted_local, port=args.port, **_provider_options(args))
        except WireError as exc:
            parser.error(exc.message)
        uvicorn.run(server, **options)
    else:
        return _run(args)
    return 0


if __name__ == "__main__":
    freeze_support()
    raise SystemExit(main())
