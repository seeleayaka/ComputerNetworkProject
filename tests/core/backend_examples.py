"""Export v2 reader examples from the same cases used by the backend tests."""
import argparse
import asyncio
import json
from pathlib import Path

from netsim.runner.provider import local_provider
from netsim.service import app, files, planning
from tests.core.test_controls import DIRECTION, FLUSH, PORT, PROTOCOL, udp, with_commands
from tests.core.test_explicit import campus, network
from tests.core.test_lab import lab
from tests.core.test_workspace import example


def requests():
    yield "first", example()
    yield "blocked", with_commands(network())
    yield "port", with_commands(dict(lab(), runtime=dict(addressing="explicit")), PORT)
    yield "direction", with_commands(dict(lab(), runtime=dict(addressing="explicit")), DIRECTION)
    yield "off", with_commands(udp(), PROTOCOL)
    yield "recovery", with_commands(udp(), PROTOCOL, dict(PROTOCOL, tMs=450, enabled=True))
    yield "timed", with_commands(udp(), dict(PROTOCOL, tMs=10, when=dict(event="DELIVER", nth=1)))
    yield "flush", with_commands(udp(), FLUSH)
    yield "rip", with_commands(campus())


def save(path, data):
    with path.open("x", encoding="utf-8", newline="\n") as stream:
        json.dump(data, stream, ensure_ascii=False, separators=(",", ":"))
        stream.write("\n")


async def export(out, *, trusted=False):
    out.mkdir(parents=True)
    for name, request in requests():
        project = planning.prepare(request)["project"]
        save(out / f"{name}.prepare.json", request)
        if not trusted:
            continue
        message = await app.run_project(project, name, provider=local_provider())
        if message["type"] != "run.completed":
            raise RuntimeError(f"{name} · {message['payload']['message']}")
        record = files.record(dict(name=name, request=request, message=message))
        if files.open_file(dict(file=record))["project"] != project:
            raise ValueError(f"{name} 重开后的输入不同")
        save(out / f"{name}.record.json", record)
        print(name, len(message["payload"]["events"]), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="向新目录导出前端联调用的 v2 请求。默认不执行。")
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--trusted-local", action="store_true", help="运行已审阅的仓库示例并导出实验记录")
    args = parser.parse_args()
    asyncio.run(export(args.out, trusted=args.trusted_local))
