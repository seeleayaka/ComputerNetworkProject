"""Run A's loopback app for the lifetime of the browser test's input pipe."""
from pathlib import Path
import os
import sys
from threading import Thread
from time import sleep


def main():
    sys.path.insert(0, str(Path.cwd()))
    import uvicorn
    from netsim.service.app import HOST, PORT, create_app
    from netsim.wire import LIMITS

    if sys.argv[1:] == ["synthetic"]:
        app = create_app(delay=0.65)
    elif sys.argv[1:] == ["protocols"]:
        from netsim.runner.provider import local_provider
        app = create_app(trusted_local=True, provider=local_provider())
    else:
        raise SystemExit("Specify synthetic or protocols")

    port = int(os.environ.get("STUDIO_TEST_PORT") or PORT)
    server = uvicorn.Server(uvicorn.Config(
        app, host=HOST, port=port, proxy_headers=False, access_log=False,
        ws_max_size=LIMITS["maxInputBytes"], log_level="warning",
        timeout_graceful_shutdown=5, timeout_keep_alive=1,
    ))

    def watch_parent():
        # A blocking stdin read can hold a Windows handle needed at spawn.
        os.set_blocking(0, False)
        while True:
            try:
                if os.read(0, 1) in (b"q", b""):
                    break
            except BlockingIOError:
                pass
            except BrokenPipeError:
                break
            sleep(0.1)
        server.should_exit = True

    Thread(target=watch_parent, daemon=True).start()
    server.run()


if __name__ == "__main__":
    main()
