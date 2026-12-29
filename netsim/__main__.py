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


def _run(args) -> int:
    from netsim.service import app
    from netsim.wire.files import read_json
    from netsim.wire import WireError

    key = "cli-" + uuid4().hex
    try:
        if not args.trusted_local:
            raise WireError(None, "请先审核工程源码，再显式指定 --trusted-local", "UNTRUSTED")
        if args.output and (args.output.exists() or args.output.is_symlink()):
            raise FileExistsError
        project = read_json(args.project)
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

            usage = "用法为 run PROJECT --trusted-local [--stack protocols] [--output FILE]"
            _failure("cli-usage", WireError(None, usage))
            raise SystemExit(2)
        super().error(message)


def main():
    from netsim.hardware.__main__ import configure, inspect

    parser = _Parser(description="Python 网络实验平台", allow_abbrev=False)
    commands = parser.add_subparsers(dest="command", required=True)
    check = commands.add_parser("check", help="检查工程装配和时序，不执行源码。省略工程时自检 D1 样例")
    check.add_argument("project", type=Path, nargs="?", metavar="PROJECT")
    viewer = configure(commands.add_parser("inspect", help="只读查看设备及其历史状态", allow_abbrev=False))
    serve = commands.add_parser("serve", help="启动本机服务，默认仅回放样例", allow_abbrev=False)
    run = commands.add_parser("run", help="在独立进程中运行已审核的本机工程", allow_abbrev=False)
    run.add_argument("project", type=Path, metavar="PROJECT")
    run.add_argument("--output", type=Path, metavar="FILE", help="新建结果文件，默认输出到标准输出")
    for command in (serve, run):
        command.add_argument("--trusted-local", action="store_true",
                             help="允许执行可信本机工程的 Python 代码，工作进程不提供安全沙箱")
        command.add_argument("--stack", choices=("probe", "protocols"),
                             help="可信运行时默认使用同网段 probe。protocols 使用本机 C 组实现")
    args = parser.parse_args()
    if args.command == "inspect":
        return inspect(args, viewer)
    if args.command == "check":
        from netsim.core.plan import plan
        from netsim.hardware import catalog
        from netsim.service.app import example_response, sample
        from netsim.wire import WireError, validate_project
        from netsim.wire.files import read_json

        if args.project is not None:
            try:
                report = plan(read_json(args.project))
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
        from netsim.service.app import HOST, PORT, create_app
        from netsim.wire import LIMITS, WireError

        if args.stack and not args.trusted_local:
            parser.error("指定协议栈须显式传入 --trusted-local")
        try:
            server = create_app(trusted_local=args.trusted_local, **_provider_options(args))
        except WireError as exc:
            parser.error(exc.message)
        uvicorn.run(server, host=HOST, port=PORT, workers=1, proxy_headers=False,
                    ws_max_size=LIMITS["maxInputBytes"], access_log=False)
    else:
        return _run(args)
    return 0


if __name__ == "__main__":
    freeze_support()
    raise SystemExit(main())
