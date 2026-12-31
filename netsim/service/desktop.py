"""Interactive entry point for a packaged Windows workbench with no CLI args."""
import errno
import os
import socket
import sys

import uvicorn

from netsim.runner.provider import local_provider
from netsim.service.app import HOST, PORT, create_app, server_options
from netsim.wire import WireError


class _DesktopServer(uvicorn.Server):
    async def startup(self, sockets=None):
        # Only open our own listener. A busy port must never send the user to
        # another process, even if it responds successfully to a health check.
        await super().startup(sockets=sockets)
        if not self.started:
            return
        origin = f"http://{HOST}:{self.config.port}"
        print(f"工作台已启动  {origin}/\n请保留本窗口，按 Ctrl+C 停止服务。", flush=True)
        if sys.stdout.isatty():
            try:
                os.startfile(origin + "/")
            except OSError:
                print("未能自动打开浏览器，请复制上方地址访问。")


def launch() -> int:
    print("网络实验台 · 仅供本机使用\n"
          "启用实验后，Python 程序具有当前用户权限。请先审核协议包及实验源码。\n"
          "启动服务不会自动执行工程。请勿运行陌生程序或转发本机端口。")
    try:
        if input("确认信任本机协议包并启动工作台？输入 Y 确认，直接回车退出  ").strip().lower() != "y":
            return 0
        # Reserve the actual listener before computing host/origin checks.
        # An older build can keep running on the default port.
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
            try:
                listener.bind((HOST, PORT))
            except OSError as exc:
                if exc.errno not in (errno.EADDRINUSE, errno.EACCES):
                    raise
                listener.bind((HOST, 0))
                print(f"默认端口 {PORT} 不可用。已为本次启动选用空闲端口。")
            port = listener.getsockname()[1]
            app = create_app(trusted_local=True, provider=local_provider(), port=port)
            server = _DesktopServer(uvicorn.Config(app, **server_options(port=port)))
            server.run(sockets=[listener])
        return 0
    except (KeyboardInterrupt, EOFError):
        return 0
    except WireError as exc:
        print(exc.message)
    except (OSError, SystemExit):
        print("启动失败，请检查本机是否允许监听回环地址，以及解压目录是否完整。")
    if sys.stdin.isatty():
        try:
            input("按回车退出  ")
        except (KeyboardInterrupt, EOFError):
            pass
    return 1
