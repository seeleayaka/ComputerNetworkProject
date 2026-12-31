"""Single-user loopback service. Project execution requires explicit opt-in."""
import asyncio
from dataclasses import dataclass, field
import secrets
from time import monotonic
from urllib.parse import quote

from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.requests import ClientDisconnect

from netsim import study
from netsim.api import protocol_catalog
from netsim.core.plan import plan
from netsim.core.topology import assemble
from netsim.hardware import CONTRACTS, catalog
from netsim.runner.engine import BUILD as LIVE_BUILD, prepare
from netsim.runner.provider import StackProvider
from netsim.service import (calls, challenges, comparison, experiments, files, observations,
                            planning, reporting, scenarios, studies, versions)
from netsim.wire import LIMITS, WireError, loads_json, validate_message
from netsim.wire.common import check_size
from netsim.wire.study import MAX_STUDY_BYTES
from netsim.wire.workspace import MAX_DRAFT, MAX_RECORD

HOST = "127.0.0.1"
PORT = 8792
AUTHORITY = f"{HOST}:{PORT}"
ORIGIN = "http://" + AUTHORITY
BUILD = "d1-synthetic"
EXAMPLES = CONTRACTS / "examples"


def _port(value):
    if value is None:
        return PORT
    if type(value) is not int or not 1024 <= value <= 65535:
        raise WireError(None, "本机端口须为 1024 至 65535 的整数")
    return value


def server_options(*, port=None):
    return dict(host=HOST, port=_port(port), workers=1, proxy_headers=False,
                ws_max_size=LIMITS["maxInputBytes"], access_log=False)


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


async def run_project(project: dict, key: str, *, provider: StackProvider | None = None) -> dict:
    """Run an explicitly trusted project. Return exactly one v1 terminal message."""
    from netsim.runner.worker import WorkerError, execute

    try:
        if provider is None:
            prepare(project)
        result = await execute(project, simulator=provider)
        # The parent process already validated the complete worker payload in
        # _receive. Check only the additional, service-owned envelope here.
        if not isinstance(key, str) or not 1 <= len(key) <= 128:
            raise WireError(None, "无效的轮次标识")
        reply = dict(v=1, type="run.completed", runId=key, payload=result)
        await asyncio.to_thread(check_size, reply, LIMITS["maxResultBytes"])
        return reply
    except WorkerError as exc:
        return message("run.error", key, **exc.payload)
    except WireError as exc:
        return error(key, exc)
    except Exception:
        return error(key, WireError(None, "本轮计算未能完成", "INTERNAL"))


async def run_trial(payload, key, *, chain=False, extension=False):
    from netsim.runner.worker import WorkerError, execute_chain, execute_extension, execute_trial

    try:
        if extension:
            return message("extension.completed", key, **await execute_extension(payload))
        if chain:
            return message("protocol.chain.completed", key, **await execute_chain(payload))
        return message("protocol.completed", key, **await execute_trial(payload))
    except WorkerError as exc:
        return message("run.error", key, **exc.payload)
    except Exception:
        return error(key, WireError(None, "协议测试未能完成", "INTERNAL"))


async def _preview(project, key, wait):
    await asyncio.sleep(wait)
    return example_response(project, key)


async def _stop(task):
    if task is not None:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


async def playback(ws, state, wait, trusted_local, provider):
    used = set()
    current = computation = pending = None
    try:
        while True:
            if pending is None:
                pending = asyncio.create_task(receive(ws))
            if computation is not None:
                done, _ = await asyncio.wait({pending, computation}, return_when=asyncio.FIRST_COMPLETED)
                if computation in done:
                    await ws.send_json(computation.result())
                    state.active = current = computation = None
                    continue
            obj = await pending
            pending = None
            tag, key = obj.get("type"), obj.get("runId")
            if (tag not in ("run.start", "run.cancel", "protocol.test", "protocol.chain", "extension.test")
                    or not isinstance(key, str) or not 1 <= len(key) <= 128):
                raise WireError(None, "无效的请求")
            try:
                validate_message(obj)
            except WireError as problem:
                if tag not in ("run.start", "protocol.test", "protocol.chain", "extension.test") or key in used:
                    raise
                used.add(key)
                await ws.send_json(error(key, problem))
                continue
            if tag == "run.cancel":
                if key == current:
                    # Reap the child before advertising the service as idle.
                    await _stop(computation)
                    state.active = current = computation = None
                    await ws.send_json(message("run.cancelled", key, reason="user"))
                continue
            if key in used:
                raise WireError(None, "RUN_ID_REUSED")
            used.add(key)
            if state.active is not None:
                await ws.send_json(error(key, WireError(None, "已有活跃轮次", "BUSY")))
                continue
            if tag in ("protocol.test", "protocol.chain", "extension.test"):
                if not trusted_local:
                    await ws.send_json(error(key, WireError(None, "样例服务不执行协议程序", "UNTRUSTED")))
                    continue
                state.active = current = key
                await ws.send_json(message("run.accepted", key, warnings=[]))
                computation = asyncio.create_task(run_trial(obj["payload"], key, chain=tag == "protocol.chain",
                                                            extension=tag == "extension.test"))
                continue
            project = obj["payload"]["project"]
            warnings = ["D1 合成样例，无源码执行"]
            if trusted_local:
                try:
                    _, warnings = (prepare if provider is None else assemble)(project)
                except WireError as problem:
                    await ws.send_json(error(key, problem))
                    continue
            state.active = current = key
            await ws.send_json(message("run.accepted", key, warnings=warnings))
            action = (run_project(project, key, provider=provider) if trusted_local
                      else _preview(project, key, wait))
            computation = asyncio.create_task(action)
    finally:
        await _stop(pending)
        await _stop(computation)
        if current is not None:
            state.active = None


async def _reject_http(request: Request, status: int, detail: str):
    # On Windows, closing a socket while a short POST is still arriving can
    # reset it before the client sees the rejection. Discard only bounded,
    # already-announced bodies. Never parse them or invite a 100-continue.
    headers = request.headers
    length = headers.get("content-length", "")
    limit = LIMITS["maxInputBytes"]
    if (headers.get("connection", "").lower() == "close" and "expect" not in headers
            and "transfer-encoding" not in headers and len(length) <= len(str(limit))
            and length.isdecimal() and 0 < int(length) <= limit):
        try:
            async with asyncio.timeout(0.1):
                async for _ in request.stream():
                    pass
        except (TimeoutError, ClientDisconnect):
            pass
    return JSONResponse({"detail": detail}, status)


def create_app(*, delay=0.2, trusted_local=False, provider: StackProvider | None = None, port=None):
    if provider is not None and (not trusted_local or not isinstance(provider, StackProvider)):
        raise ValueError("仅可信本地模式可以指定已注册的协议包")
    build = provider.build if provider is not None else (LIVE_BUILD if trusted_local else BUILD)
    state = LocalSession()
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    # Every listener has one fixed authority. Never derive it from a request.
    authority = AUTHORITY if port is None else f"{HOST}:{_port(port)}"
    local_origin = "http://" + authority

    @app.middleware("http")
    async def local_only(request: Request, call_next):
        origin = request.headers.get("origin")
        if (request.headers.get("host") != authority or origin not in (None, local_origin)
                or request.headers.get("sec-fetch-site") == "cross-site"):
            return await _reject_http(request, 403, "local requests only")
        response = await call_next(request)
        response.headers["Cache-Control"] = "no-store"
        return response

    @app.get("/api/v1/health")
    async def health():
        return {"v": 1, "status": "busy" if state.active else "ready", "build": build}

    @app.get("/api/v1/session")
    async def session():
        return {"token": state.issue()}

    @app.get("/api/v1/catalog")
    async def device_catalog():
        return catalog()

    @app.get("/api/v1/protocols")
    async def protocols():
        return protocol_catalog()

    @app.get("/api/v1/protocols/standard")
    def standard_programs():
        library = scenarios.standard_library(scenarios.directory())
        if library is None:
            return JSONResponse({"detail": "未安装可读取的标准协议库"}, 404)
        return library

    @app.get("/api/v1/scenarios")
    def scenario_index():
        entries = [{"file": name, "url": "/api/v1/scenarios/" + quote(name)}
                   for name, _ in scenarios.projects(scenarios.directory())]
        return {"v": 1, "scenarios": entries}

    @app.get("/api/v1/scenarios/{name:path}")
    def scenario(name: str):
        for _, project in scenarios.projects(scenarios.directory(), selected=name):
            return project
        return JSONResponse({"detail": "场景不存在或未通过工程预检"}, 404)

    @app.get("/api/v1/experiments")
    def experiment_index():
        return {"v": 1, "experiments": [
            {"id": key, "name": title, "url": "/api/v1/experiments/" + key, "steps": len(item["steps"])}
            for key, title, item in experiments.presets()]}

    @app.get("/api/v1/experiments/{name}")
    def experiment(name: str):
        for _, _, item in experiments.presets(name):
            return item
        return JSONResponse({"detail": "实验不存在或尚未安装所需协议库"}, 404)

    @app.get("/api/v1/studies")
    def study_index():
        return [dict(id=key, name=item["name"], scenario=scene)
                for key, scene, item in studies.presets(scenarios.directory())]

    @app.get("/api/v1/studies/{key}")
    def study_preset(key: str):
        for _, _, item in studies.presets(scenarios.directory(), selected=key):
            return item
        return JSONResponse({"detail": "方案不存在或未通过场景预检"}, 404)

    @app.get("/api/v1/challenges")
    def challenge_index():
        return [entry for entry, _ in challenges.presets(scenarios.directory())]

    @app.get("/api/v1/challenges/{key}")
    def challenge(key: str):
        try:
            return challenges.load(scenarios.directory(), key)
        except WireError:
            return JSONResponse({"detail": "挑战不存在或资源未通过预检"}, 404)

    async def inspect_json(request, operation, limit):
        """Read-only requests never instantiate or import a submitted program."""
        media = request.headers.get("content-type", "").partition(";")[0].strip().lower()
        if media != "application/json" or request.headers.get("content-encoding", "identity") != "identity":
            return await _reject_http(request, 415, "请提交未压缩的 UTF-8 JSON 工程")
        try:
            body = bytearray()
            async for chunk in request.stream():
                if len(body) + len(chunk) > limit:
                    raise WireError(None, f"请求超过 {limit} 字节", "LIMIT")
                body.extend(chunk)
            try:
                payload = loads_json(body.decode("utf-8-sig"))
            except UnicodeDecodeError:
                raise WireError(None, "工程须使用 UTF-8") from None
            return JSONResponse(await asyncio.to_thread(operation, payload))
        except WireError as problem:
            return JSONResponse({"detail": dict(code=problem.code, path=problem.path,
                                                nodeId=problem.nodeId, message=problem.message)},
                                status_code=413 if problem.code == "LIMIT" else 422)

    @app.post("/api/v1/plan")
    async def project_plan(request: Request):
        return await inspect_json(request, plan, LIMITS["maxInputBytes"])

    app.add_api_route("/api/v2/catalog", planning.catalog, methods=["GET"])

    def register_readonly(path, operation, limit):
        async def inspect(request: Request):
            return await inspect_json(request, operation, limit)

        app.add_api_route("/api/v2/" + path, inspect, methods=["POST"], name=operation.__name__)

    register_readonly("prepare", planning.prepare, MAX_DRAFT)
    register_readonly("batch", planning.batch, MAX_DRAFT + 1024)
    register_readonly("files/topology", files.topology, MAX_DRAFT)
    register_readonly("files/open", files.open_file, MAX_RECORD + 1024)
    register_readonly("files/record", files.record, MAX_RECORD)
    register_readonly("plans/import", files.import_plan, MAX_DRAFT * 2 + 1024)
    register_readonly("observe", observations.observe, MAX_RECORD)
    register_readonly("calls", calls.calls, MAX_RECORD)
    register_readonly("report", reporting.report_data, MAX_RECORD)
    register_readonly("compare", comparison.compare, MAX_RECORD * 2 + 1024)
    register_readonly("versions/export", versions.export_version, MAX_DRAFT + 1024)
    register_readonly("versions/import", versions.import_version, MAX_DRAFT + LIMITS["maxInputBytes"] + 1024)
    register_readonly("versions/apply", versions.apply_versions, MAX_DRAFT + LIMITS["maxInputBytes"])

    # Planning and evaluation never dispatch work. Only a trusted run.start
    # on the existing single-session WebSocket can execute a derived project.
    study_limit = LIMITS["maxInputBytes"] + MAX_STUDY_BYTES + 1024

    @app.post("/api/v1/study/catalog")
    async def study_catalog(request: Request):
        return await inspect_json(request, study.catalog, LIMITS["maxInputBytes"] + 1024)

    @app.post("/api/v1/study/plan")
    async def study_plan(request: Request):
        return await inspect_json(request, study.plan, study_limit)

    @app.post("/api/v1/study/evaluate")
    async def study_evaluate(request: Request):
        return await inspect_json(request, study.evaluate, study_limit + LIMITS["maxResultBytes"])

    @app.post("/api/v1/challenges/{key}/check")
    async def check_repair(key: str, request: Request):
        def check(body):
            return challenges.check(scenarios.directory(), key, body)
        return await inspect_json(request, check, LIMITS["maxInputBytes"] + 1024)

    @app.post("/api/v1/extract")
    async def extract_call(request: Request):
        return await inspect_json(request, experiments.selection,
                                  LIMITS["maxInputBytes"] + LIMITS["maxResultBytes"] + 1024)

    @app.websocket("/api/v1/ws")
    async def socket(ws: WebSocket):
        if ws.headers.get("host") != authority or ws.headers.get("origin") != local_origin:
            return await ws.close(code=1008)
        await ws.accept()
        try:
            hello = await asyncio.wait_for(receive(ws), timeout=5)
            validate_message(hello)
            if hello["type"] != "session.open" or not state.consume(hello["payload"]["token"]):
                return await ws.close(code=1008)
            await ws.send_json(message("session.ready", build=build, limits=LIMITS))
            await playback(ws, state, delay, trusted_local, provider)
        except WebSocketDisconnect:
            pass
        except (WireError, TimeoutError):
            await ws.close(code=1008)

    app.mount("/contracts/v1", StaticFiles(directory=CONTRACTS), name="contracts")
    if (CONTRACTS.parent / "v2").is_dir():
        app.mount("/contracts/v2", StaticFiles(directory=CONTRACTS.parent / "v2"), name="workspace-contracts")
    studio = CONTRACTS.parents[1] / "studio" / "dist"
    if studio.is_dir():
        app.mount("/", StaticFiles(directory=studio, html=True), name="studio")
    else:
        app.add_api_route("/", health, methods=["GET"])
    return app
