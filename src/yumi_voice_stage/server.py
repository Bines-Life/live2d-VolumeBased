"""Local-only HTTP and WebSocket bridge, compatible with server/bridge.ts."""

import asyncio
import hashlib
import json
import os
import tempfile
import urllib.request
from collections.abc import Awaitable, Callable
from pathlib import Path

from aiohttp import WSMsgType, web

from . import __version__
from .protocol import (
    AUDIO_LIMIT,
    COMMAND_LIMIT,
    CONTROL_LIMIT,
    FILE_PREFIX,
    PCM_BACKLOG_LIMIT,
    PCM_FRAME_LIMIT,
    PCM_PREFIX,
    REPLY_LIMIT,
    check_drive,
    resolve_port,
)

_MODEL_FILES = (
    "yumi.model3.json",
    "yumi.moc3",
    "yumi.physics3.json",
    "yumi.cdi3.json",
    "yumi.8192/texture_00.png",
)


def _error(status: int, detail: str) -> web.Response:
    response = web.json_response({"error": detail}, status=status)
    # End rejected upgrade handshakes immediately, including any unread body.
    response.force_close()
    return response


@web.middleware
async def _local_only(
    request: web.Request, handler: Callable[[web.Request], Awaitable[web.StreamResponse]]
) -> web.StreamResponse:
    transport = request.transport
    if not transport or request.remote not in ("127.0.0.1", "::1", "::ffff:127.0.0.1"):
        return _error(403, "只接受本机请求")
    port = transport.get_extra_info("sockname")[1]
    suffix = "" if port == 80 else f":{port}"
    hosts = [name + suffix for name in ("127.0.0.1", "localhost", "[::1]")]
    origins = request.headers.getall("Origin", [])
    if request.headers.get("Host") not in hosts or len(request.headers.getall("Host", [])) != 1:
        return _error(403, "无效的本机地址")
    if origins and (origins != [f"http://{request.host}"] or request.path == "/api/audio"):
        return _error(403, "只接受本机同源请求")
    if request.path == "/api/receiver" and not origins:
        return _error(403, "接收页面必须同源")
    return await handler(request)


class _Bridge:
    def __init__(self) -> None:
        self.clients: dict[str, tuple[web.WebSocketResponse, asyncio.Transport]] = {}
        self.sequence = 0
        self.pending: dict[int, tuple[web.WebSocketResponse, asyncio.Future[web.Response]]] = {}

    async def model_request(self, request: web.Request) -> web.Response:
        """Query the enabled renderer so a model-specific patch can be validated atomically."""
        op = request.match_info["op"]
        method = "POST" if op == "control" else "GET"
        if request.method != method:
            return _error(405, "请使用 " + method)
        receiver = self.clients.get("receiver")
        if not receiver or receiver[0].closed:
            return _error(409, "请先在页面开启 AI 接收")
        self.sequence += 1
        rpc = self.sequence
        message: dict[str, object] = {"rpc": rpc, "op": op}
        if op == "control":
            if request.content_type.lower() != "application/json":
                return _error(415, "请发送 JSON 指令")
            if (request.content_length or 0) > CONTROL_LIMIT:
                return _error(413, "请求过大")
            body = bytearray()
            async for chunk in request.content.iter_chunked(CONTROL_LIMIT):
                if len(body) + len(chunk) > CONTROL_LIMIT:
                    return _error(413, "请求过大")
                body.extend(chunk)
            try:
                patch = json.loads(body.decode("utf-8"))
                if not isinstance(patch, dict) or not patch:
                    return _error(400, "请发送非空控制对象")
                message["input"] = patch
            except (ValueError, RecursionError):
                return _error(400, "无效的 JSON 指令")
        socket, transport = receiver
        if self.clients.get("receiver") is not receiver or socket.closed:
            return _error(409, "接收端已断开")
        if len(self.pending) >= 32 or transport.get_write_buffer_size() > AUDIO_LIMIT:
            return _error(429, "接收端繁忙")
        reply: asyncio.Future[web.Response] = asyncio.get_running_loop().create_future()
        self.pending[rpc] = (socket, reply)
        try:
            async with asyncio.timeout(3):
                await socket.send_str(json.dumps(message, allow_nan=False))
                return await reply
        except (ValueError, RecursionError):
            return _error(400, "无效的 JSON 指令")
        except TimeoutError:
            return _error(504, "舞台响应超时")
        except ConnectionError:
            return _error(409, "接收端已断开")
        finally:
            self.pending.pop(rpc, None)

    def _receive_reply(self, socket: web.WebSocketResponse, text: str) -> bool:
        try:
            message = json.loads(text)
        except (ValueError, RecursionError):
            return False
        if not isinstance(message, dict) or type(message.get("rpc")) is not int:
            return False
        pending = self.pending.get(message["rpc"])
        if not pending or pending[0] is not socket or pending[1].done():
            return True  # Late reply after a timeout or disconnect.
        if isinstance(message.get("error"), str):
            response = _error(400, message["error"])
        elif isinstance(message.get("result"), dict):
            response = web.json_response(message["result"], headers={"Cache-Control": "no-store"})
        else:
            return False
        pending[1].set_result(response)
        return True

    def _cancel_pending(self, socket: web.WebSocketResponse) -> None:
        for receiver, future in self.pending.values():
            if receiver is socket and not future.done():
                future.set_result(_error(409, "接收端已断开"))

    async def deliver(self, request: web.Request) -> web.Response:
        if request.method != "POST":
            return _error(405, "请使用 POST")
        channel = request.match_info["channel"]
        audio = channel in FILE_PREFIX
        mime = request.content_type.lower()
        if audio and not (mime.startswith("audio/") or mime == "application/octet-stream"):
            return _error(415, "请发送二进制音频")
        if not audio and mime != "application/json":
            return _error(415, "请发送 JSON 指令")
        receiver = self.clients.get("receiver")
        if not receiver or receiver[0].closed:
            return _error(409, "请先在页面开启 AI 接收")

        limit = AUDIO_LIMIT if audio else COMMAND_LIMIT
        if (request.content_length or 0) > limit:
            return _error(413, "请求过大")
        body = bytearray()
        async for chunk in request.content.iter_chunked(65536):
            if len(body) + len(chunk) > limit:
                return _error(413, "请求过大")
            body.extend(chunk)
        if not body:
            return _error(400, "内容为空")
        if not audio:
            try:
                text = body.decode("utf-8")
                check_drive(json.loads(text))
            except ValueError:
                return _error(400, "指令无效")

        socket, transport = receiver
        if self.clients.get("receiver") is not receiver or socket.closed:
            return _error(409, "接收端已断开")
        if transport.get_write_buffer_size() > AUDIO_LIMIT:
            return _error(429, "接收端繁忙")
        try:
            if audio:
                await socket.send_bytes(FILE_PREFIX[channel] + body)
            else:
                await socket.send_str(text)
        except ConnectionError:
            return _error(409, "接收端已断开")
        return web.json_response({"ok": True}, status=202)

    async def connect(self, request: web.Request) -> web.WebSocketResponse:
        role = request.match_info["role"]
        target = "receiver" if role == "audio" else "audio"
        # aiohttp uses an exclusive upper bound for uncompressed messages.
        limit = REPLY_LIMIT if role == "receiver" else PCM_FRAME_LIMIT
        socket = web.WebSocketResponse(max_msg_size=limit + 1, compress=False)
        transport = request.transport
        assert transport is not None
        await socket.prepare(request)
        old = self.clients.get(role)
        client = (socket, transport)
        self.clients[role] = client
        try:
            if old:
                self._cancel_pending(old[0])
                await old[0].close()
            async for message in socket:
                if self.clients.get(role) is not client or message.type == WSMsgType.ERROR:
                    break
                frame = message.data
                if (
                    message.type == WSMsgType.TEXT
                    and role == "receiver"
                    and self._receive_reply(socket, frame)
                ):
                    continue
                if message.type == WSMsgType.BINARY and len(frame) > PCM_FRAME_LIMIT:
                    await socket.close(code=1009, message="音频帧过大".encode())
                    break
                if (
                    message.type != WSMsgType.BINARY
                    or not 2 <= len(frame) <= PCM_FRAME_LIMIT
                    or len(frame) % 2
                ):
                    await socket.close(code=1003, message="请发送有效的 PCM16LE 二进制帧".encode())
                    break
                peer = self.clients.get(target)
                if not peer or peer[0].closed:
                    if role == "audio":
                        await socket.close(code=1008, message="请先在页面开启 AI 接收".encode())
                        break
                    continue
                if peer[1].get_write_buffer_size() + len(frame) > PCM_BACKLOG_LIMIT:
                    await self.clients["audio"][0].close(
                        code=1013, message="音频积压超过两秒".encode()
                    )
                    continue
                try:
                    await peer[0].send_bytes(PCM_PREFIX + frame if role == "audio" else frame)
                except ConnectionError:
                    if role == "audio":
                        await socket.close(code=1008, message="接收端已断开".encode())
                        break
        finally:
            self._cancel_pending(socket)
            if self.clients.get(role) is client:
                del self.clients[role]
        return socket

    async def shutdown(self, app: web.Application) -> None:
        for socket, _ in list(self.clients.values()):
            await socket.close(code=1001)


def _file(path: Path) -> Callable[[web.Request], Awaitable[web.FileResponse]]:
    if not path.is_file():
        raise FileNotFoundError(f"缺少舞台文件 {path}")

    async def serve_file(request: web.Request) -> web.FileResponse:
        return web.FileResponse(path)

    return serve_file


_CORE = "live2dcubismcore.min.js"
_CORE_SHA256 = "25ae938cb4fe282ce189b357bcc97e603d1e1f7ec78bf04150d401c23cdc792f"


def _core_path(assets: Path) -> Path:
    if (assets / _CORE).is_file():
        return assets / _CORE
    cache = Path.home() / ".cache" / "yumi-voice-stage" / _CORE
    if cache.is_file() and hashlib.sha256(cache.read_bytes()).hexdigest() == _CORE_SHA256:
        return cache
    request = urllib.request.Request(
        "https://cubism.live2d.com/sdk-web/core/05/" + _CORE,
        headers={"User-Agent": f"Yumi-Studio/{__version__}"},
    )
    print("正在从 Live2D 官方获取 Cubism Core…")
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            data = response.read(2**20)
        if hashlib.sha256(data).hexdigest() != _CORE_SHA256:
            raise OSError("官方文件校验失败")
        cache.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=cache.parent, delete=False) as file:
            tmp = Path(file.name)
            file.write(data)
        try:
            os.replace(tmp, cache)
        finally:
            tmp.unlink(missing_ok=True)
    except OSError as exc:
        raise OSError(f"无法准备 Cubism Core，请检查网络或将官方文件放到 {cache}。{exc}") from exc
    return cache


def create_app(assets: Path | None = None, *, web_dir: Path | None = None) -> web.Application:
    """Serve only runtime files, never the whole user-supplied directory."""
    site = web_dir or Path(__file__).with_name("web")
    assets = assets or site
    if not (site / "index.html").is_file():
        raise FileNotFoundError(
            "缺少舞台页面。请运行 npm run build:python 后重新安装，或指定 --web-dir"
        )
    app = web.Application(middlewares=[_local_only])
    bridge = _Bridge()
    app.router.add_route("*", "/api/{channel:drive|listen|speak}", bridge.deliver)
    app.router.add_route("*", "/api/{op:control|model|state}", bridge.model_request)
    app.router.add_get("/api/{role:receiver|audio}", bridge.connect)
    app.on_shutdown.append(bridge.shutdown)

    app.router.add_get("/", _file(site / "index.html"))
    for name in ("index.html", "faces.svg", "yumi.svg", "pcm-processor.js"):
        app.router.add_get("/" + name, _file(site / name))
    app.router.add_static("/assets", site / "assets")
    for name in _MODEL_FILES:
        path = "models/yumi/" + name
        app.router.add_get("/" + path, _file(assets / path))
    actions = "models/yumi/yumi.actions.json"
    if (assets / actions).is_file():
        app.router.add_get("/" + actions, _file(assets / actions))
    app.router.add_get("/" + _CORE, _file(_core_path(assets)))
    return app


def serve(assets: Path | None = None, *, port: int | None = None, web_dir: Path | None = None) -> None:
    """Run the stage on loopback until interrupted."""
    web.run_app(create_app(assets, web_dir=web_dir), host="127.0.0.1", port=resolve_port(port))
