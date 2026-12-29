"""Inspect device capabilities or replay its local state without executing code."""
import argparse
import json
from pathlib import Path
import sys

from . import catalog, describe_node


def configure(parser):
    parser.add_argument("item", nargs="?", help="host/switch/router/link，或工程内的设备 ID")
    parser.add_argument("--project", type=Path, help="读取工程中的设备和连线")
    parser.add_argument("--library", type=Path, help="在本次查看中使用独立协议库")
    parser.add_argument("--replay", type=Path, help="读取同一工程的 run.completed 文件")
    parser.add_argument("--seq", type=int, help="查看这一事件结束后的状态，0 为初态，默认最后一条事件")
    return parser


def inspect(args, parser):
    if args.library and not args.project:
        parser.error("--library 需要同一工程的 --project")
    if args.replay and not args.project:
        parser.error("--replay 需要同一工程的 --project")
    if args.seq is not None and not args.replay:
        parser.error("--seq 需要 --replay")
    try:
        if args.project:
            from netsim.wire import validate_project
            from netsim.wire.files import read_json, read_project

            if not args.item:
                parser.error("请在 --project 前给出设备 ID")
            project = read_project(args.project, args.library)
            if args.replay:
                from .observe import inspect_node

                output = inspect_node(project, args.item, read_json(args.replay, result=True), seq=args.seq)
            else:
                validate_project(project, for_run=False)
                output = describe_node(project, args.item)
        else:
            profiles = catalog()
            if not args.item:
                output = profiles
            elif args.item == "link":
                output = profiles["link"]
            else:
                output = profiles["devices"][args.item]
    except KeyError:
        parser.error("找不到该设备或组件")
    except (OSError, ValueError, TypeError, AttributeError) as exc:
        parser.error(getattr(exc, "message", "无法读取设备、工程或回放"))
    sys.stdout.buffer.write((json.dumps(output, indent=2, ensure_ascii=False) + "\n").encode("utf-8"))
    return 0


def main():
    parser = configure(argparse.ArgumentParser(description="只读查看设备", allow_abbrev=False))
    return inspect(parser.parse_args(), parser)


if __name__ == "__main__":
    raise SystemExit(main())
