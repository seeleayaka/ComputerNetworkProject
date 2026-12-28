"""Single-user day-one fixture transport. Replace the fixture backend on D2."""
import asyncio
from dataclasses import dataclass, field
import secrets
from time import monotonic

from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

from netsim.hardware import CONTRACTS, catalog
from netsim.wire import LIMITS, WireError, loads_json, validate_message

HOST = "127.0.0.1"
PORT = 8792
AUTHORITY = f"{HOST}:{PORT}"
ORIGIN = "http://" + AUTHORITY
BUILD = "d1-synthetic"
EXAMPLES = CONTRACTS / "examples"


def sample(name):
    return loads_json((EXAMPLES / name).read_text(encoding="utf-8"))


def message(tag, key=None, **payload):
    result = {"v": 1, "type": tag, "runId": key, "payload": payload}
    validate_message(result)
    return result


def error(key, problem):
    return message("run.error", key, code=problem.code, message=problem.message,
                   path=problem.path, nodeId=problem.nodeId,
                   programId=None, line=None, column=None)


def example_response(project, key):
    # Only exact, reviewed inputs can get an illustrative success or script error.
    # A changed topology or source must never be mistaken for a computed run.
    for name, output in (("lan3.project.json", "run.completed.json"),
                         ("script.project.json", "script.error.json")):
        if project == sample(name):
            result = sample(output)
            result["runId"] = key
            validate_message(result)
            return result
    return error(key, WireError(None, "D1 仅回放 lan3 和脚本错误样例，不执行自定义工程"))


@dataclass
class LocalSession:
    tokens: dict[str, float] = field(default_factory=dict)
    active: str | None = None

    def issue(self):
        now = monotonic()
        self.tokens = {k: expiry for k, expiry in self.tokens.items() if expiry > now}
        if len(self.tokens) >= 32:
            self.tokens.pop(next(iter(self.tokens)))
        token = secrets.token_urlsafe(32)
        self.tokens[token] = now + 60
        return token

    def consume(self, token):
        return self.tokens.pop(token, 0) > monotonic()


async def receive(ws):
    raw = await ws.receive()
    if raw["type"] == "websocket.disconnect":
        raise WebSocketDisconnect(raw["code"])
    text = raw.get("text")
    if text is None or len(text.encode("utf-8")) > LIMITS["maxInputBytes"]:
        raise WireError(None, "要求有界文本帧")
    return loads_json(text)


async def playback(ws, state, wait):
    used = set()
    current = None
    pending = None
    try:
        while True:
            if current is None:
                obj = await receive(ws)
            else:
                # A short synthetic latency allows B to test cancellation. Keep
                # the receive alive only until a terminal event is committed.
                pending = asyncio.create_task(receive(ws))
                done, _ = await asyncio.wait({pending}, timeout=max(0, deadline - monotonic()))
                if not done:
                    await ws.send_json(result)
                    state.active = current = None
                    obj = await pending
                else:
                    obj = pending.result()
                pending = None
            tag, key = obj.get("type"), obj.get("runId")
            if tag not in ("run.start", "run.cancel") or not isinstance(key, str) or not 1 <= len(key) <= 128:
                raise WireError(None, "无效的请求")
            try:
                validate_message(obj)
            except WireError as problem:
                if tag != "run.start" or key in used:
                    raise
                used.add(key)
                await ws.send_json(error(key, problem))
                continue
            if tag == "run.cancel":
                if key == current:
                    await ws.send_json(message("run.cancelled", key, reason="user"))
                    state.active = current = None
                continue
            if key in used:
                # Never attach a second terminal message to an earlier run.
                raise WireError(None, "RUN_ID_REUSED")
            used.add(key)
            if state.active is not None:
                await ws.send_json(error(key, WireError(None, "已有活跃轮次", "BUSY")))
                continue
            state.active = current = key
            result = example_response(obj["payload"]["project"], key)
            await ws.send_json(message("run.accepted", key, warnings=["D1 合成样例，无源码执行"]))
            deadline = monotonic() + wait
    finally:
        if pending is not None and not pending.done():
            pending.cancel()
            await asyncio.gather(pending, return_exceptions=True)
        if current is not None:
            state.active = None


def create_app(*, delay=0.2):
    state = LocalSession()
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)

    @app.middleware("http")
    async def local_only(request: Request, call_next):
        origin = request.headers.get("origin")
        if (request.headers.get("host") != AUTHORITY or origin not in (None, ORIGIN)
                or request.headers.get("sec-fetch-site") == "cross-site"):
            return JSONResponse({"detail": "local requests only"}, 403)
        response = await call_next(request)
        response.headers["Cache-Control"] = "no-store"
        return response

    @app.get("/api/v1/health")
    async def health():
        return {"v": 1, "status": "busy" if state.active else "ready", "build": BUILD}

    @app.get("/api/v1/session")
    async def session():
        return {"token": state.issue()}

    @app.get("/api/v1/catalog")
    async def device_catalog():
        return catalog()

    @app.websocket("/api/v1/ws")
    async def socket(ws: WebSocket):
        if ws.headers.get("host") != AUTHORITY or ws.headers.get("origin") != ORIGIN:
            return await ws.close(code=1008)
        await ws.accept()
        try:
            hello = await asyncio.wait_for(receive(ws), timeout=5)
            validate_message(hello)
            if hello["type"] != "session.open" or not state.consume(hello["payload"]["token"]):
                return await ws.close(code=1008)
            await ws.send_json(message("session.ready", build=BUILD, limits=LIMITS))
            await playback(ws, state, delay)
        except WebSocketDisconnect:
            pass
        except (WireError, TimeoutError):
            await ws.close(code=1008)

    app.mount("/contracts/v1", StaticFiles(directory=CONTRACTS), name="contracts")
    studio = CONTRACTS.parents[1] / "studio" / "dist"
    if studio.is_dir():
        app.mount("/", StaticFiles(directory=studio, html=True), name="studio")
    else:
        app.add_api_route("/", health, methods=["GET"])
    return app
