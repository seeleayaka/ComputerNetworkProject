"""Interactive entry point for a packaged Windows workbench with no CLI args."""
import os
import sys

import uvicorn

from netsim.runner.provider import local_provider
from netsim.service.app import ORIGIN, PORT, create_app, server_options
from netsim.wire import WireError


class _DesktopServer(uvicorn.Server):
    async def startup(self, sockets=None):
        # Only open our own listener. A busy port must never send the user to
        # another process, even if it responds successfully to a health check.
        await super().startup(sockets=sockets)
        if not self.started:
            return
        print(f"工作台已启动  {ORIGIN}/\n请保留本窗口，按 Ctrl+C 停止服务。", flush=True)
        if sys.stdout.isatty():
            try:
                os.startfile(ORIGIN + "/")
            except OSError:
                print("未能自动打开浏览器，请复制上方地址访问。")


def launch() -> int:
    print("网络实验台 · 仅供本机使用\n"
          "启用实验后，Python 程序具有当前用户权限。请先审核协议包及实验源码。\n"
          "启动服务不会自动执行工程。请勿运行陌生程序或转发本机端口。")
    try:
        if input("确认信任本机协议包并启动工作台？输入 Y 确认，直接回车退出  ").strip().lower() != "y":
            return 0
        app = create_app(trusted_local=True, provider=local_provider())
        server = _DesktopServer(uvicorn.Config(app, **server_options()))
        server.run()
        return 0
    except (KeyboardInterrupt, EOFError):
        return 0
    except WireError as exc:
        print(exc.message)
    except (OSError, SystemExit):
        print(f"启动失败，请检查端口 {PORT} 是否已被占用，以及解压目录是否完整。")
        print("如需保留已打开的工作台，可在本目录的 PowerShell 中选用另一个空闲端口。\n"
              "例如运行 .\\NetworkLab.exe serve --trusted-local --stack protocols --port 8793\n"
              "启动成功后手动打开 http://127.0.0.1:8793/")
    if sys.stdin.isatty():
        try:
            input("按回车退出  ")
        except (KeyboardInterrupt, EOFError):
            pass
    return 1
