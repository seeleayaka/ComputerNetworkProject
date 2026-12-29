"""Edit library data from explicit local inputs, without importing user files."""
import asyncio
import json
from pathlib import Path
import sys
from uuid import uuid4

from netsim.api import protocol_catalog
from netsim.wire import WireError, validate_library
from netsim.wire.common import MAX_SOURCE_BYTES
from netsim.wire.files import read_json


def configure(parser):
    parser.add_argument("--library", type=Path, help="独立协议库，未指定时从空库开始")
    parser.add_argument("--source", action="append", nargs=3, metavar=("角色", "新版本ID", "源文件"),
                        help="如 arp.initiator ask-v1 ask.py，允许多次添加")
    parser.add_argument("--no-arp-reply", action="store_true", help="关闭 ARP 应答")
    parser.add_argument("--test", type=Path, metavar="CASE", help="在无设备的独立子进程中测试一次回调")
    parser.add_argument("--trusted-local", action="store_true", help="仅为明确审阅的测试开启本地 Python 执行")
    parser.add_argument("--output", type=Path, help="新建库文件，默认写到标准输出")


def _compose(args):
    if args.library:
        library = read_json(args.library)
        validate_library(library)
    else:
        library = dict(format="python-lab-protocols", version=1, programs=[], roles={})
    catalog = protocol_catalog()["protocols"]
    selected = set()
    for label, version, filename in args.source or ():
        protocol, _, role = label.partition(".")
        if role not in catalog.get(protocol, {}) or label in selected:
            raise WireError(None, "协议角色不存在或重复指定")
        selected.add(label)
        path = Path(filename)
        if not path.is_file():
            raise WireError(None, "需要可读的 Python 文件")
        with path.open("rb") as stream:
            raw = stream.read(MAX_SOURCE_BYTES + 1)
        if len(raw) > MAX_SOURCE_BYTES:
            raise WireError(None, "源码超过 64 KiB", "LIMIT")
        source = raw.decode("utf-8-sig").replace("\r\n", "\n")
        roles = library["roles"].setdefault(protocol, {})
        previous = next((p for p in library["programs"] if p["id"] == roles.get(role)), None)
        revision = previous["revision"] + 1 if previous else 1
        item = dict(id=version, protocol=protocol, source=source, name=version, revision=revision)
        existing = next((p for p in library["programs"] if p["id"] == version), None)
        if existing is None:
            library["programs"].append(item)
        elif existing["source"] != source or existing["protocol"] != protocol:
            raise WireError(None, "程序 ID 已有其他源码，请分配新版本 ID")
        roles[role] = version
    if args.no_arp_reply:
        if "arp.responder" in selected:
            raise WireError(None, "不能同时指定和关闭应答程序")
        library["roles"].setdefault("arp", {})["responder"] = None
    validate_library(library)
    return library


def main(args):
    try:
        if args.test and not args.trusted_local:
            raise WireError(None, "测试前请审阅协议源码并显式指定 --trusted-local", "UNTRUSTED")
        if args.output and (args.output.exists() or args.output.is_symlink()):
            raise FileExistsError
        data = (_compose(args) if args.source or args.library or args.no_arp_reply or args.test
                else protocol_catalog())
        if args.test:
            from netsim.service.app import run_trial
            payload = dict(protocols=data, case=read_json(args.test), trusted=True)
            data = asyncio.run(run_trial(payload, "test-" + uuid4().hex))
            if data["type"] == "run.error":
                sys.stderr.buffer.write((json.dumps(data, ensure_ascii=False) + "\n").encode())
                return 1
        raw = (json.dumps(data, ensure_ascii=False, indent=2) + "\n").encode()
        if args.output:
            with args.output.open("xb") as target:
                target.write(raw)
        else:
            sys.stdout.buffer.write(raw)
        return 0
    except WireError as exc:
        message = f"{exc.path or ''} {exc.message}"
    except FileExistsError:
        message = "输出已存在，请指定新文件"
    except (OSError, UnicodeError):
        message = "无法读写本地 UTF-8 文件"
    print(message, file=sys.stderr)
    return 2
