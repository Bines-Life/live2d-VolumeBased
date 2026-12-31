"""Synchronous API for both the packaged stage and the Vite bridge."""

from __future__ import annotations

import http.client
import json
import math
import time
import wave
from pathlib import Path
from typing import TYPE_CHECKING, Any, Unpack

from .protocol import (
    AUDIO_LIMIT,
    CONTROL_LIMIT,
    PCM_RATE,
    ControlCommand,
    DriveCommand,
    check_drive,
    resolve_port,
)

if TYPE_CHECKING:
    from websockets.sync.client import ClientConnection


class YumiError(RuntimeError):
    """The local stage is unavailable or rejected a request."""


class YumiClient:
    """Connect to a local stage. The default port is YUMI_PORT or 5173."""

    def __init__(self, port: int | None = None, *, timeout: float = 8) -> None:
        self.port = resolve_port(port)
        self.timeout = timeout

    def _request(
        self, endpoint: str, body: bytes | None = None, media_type: str = "application/json",
    ) -> dict[str, Any]:
        client = http.client.HTTPConnection("127.0.0.1", self.port, timeout=self.timeout)
        try:
            method = "GET" if body is None else "POST"
            client.request(method, "/api/" + endpoint, body, {"Content-Type": media_type})
            response = client.getresponse()
            if response.status not in (200, 202):
                detail = response.reason
                try:
                    result = json.load(response)
                    if isinstance(result, dict):
                        detail = result.get("error", detail)
                except ValueError:
                    pass
                raise YumiError(f"HTTP {response.status} {detail}")
            result = json.load(response)
            if not isinstance(result, dict):
                raise YumiError("舞台返回了无效的数据")
            return result
        except ValueError as exc:
            raise YumiError("舞台未返回 JSON，请检查服务版本") from exc
        except (OSError, http.client.HTTPException) as exc:
            raise YumiError(
                f"无法连接本机舞台 127.0.0.1:{self.port}，请检查舞台是否已启动"
            ) from exc
        finally:
            client.close()

    def drive(self, **fields: Unpack[DriveCommand]) -> None:
        """Update only the specified levels, expression or stop flag."""
        check_drive(fields)
        self._request("drive", json.dumps(fields).encode())

    def model(self) -> dict[str, Any]:
        """Read parameter ranges, part IDs, expressions and motions from the loaded model."""
        return self._request("model")

    def state(self) -> dict[str, Any]:
        """Read actual rendered parameters, camera transform and manual overrides."""
        return self._request("state")

    def control(self, /, **fields: Unpack[ControlCommand]) -> None:
        """Patch the live model. Pass None to release individual values or whole groups."""
        if not fields:
            raise ValueError("请发送非空控制对象")
        body = json.dumps(fields, ensure_ascii=False, allow_nan=False).encode()
        if len(body) > CONTROL_LIMIT:
            raise ValueError("控制对象不能超过 32 KiB")
        self._request("control", body)

    def _audio(self, channel: str, audio_bytes: bytes) -> None:
        if not isinstance(audio_bytes, bytes) or not 0 < len(audio_bytes) <= AUDIO_LIMIT:
            raise ValueError("请传入非空的完整音频文件字节，最大 16 MiB")
        self._request(channel, audio_bytes, "application/octet-stream")

    def listen(self, audio_bytes: bytes) -> None:
        """Analyze an input clip without playing it aloud."""
        self._audio("listen", audio_bytes)

    def speak(self, audio_bytes: bytes) -> None:
        """Play a complete audio file and drive lip sync."""
        self._audio("speak", audio_bytes)

    def audio_socket(self) -> ClientConnection:
        """Open a duplex connection for raw 16 kHz mono PCM16LE."""
        from websockets.sync.client import connect

        return connect(
            f"ws://127.0.0.1:{self.port}/api/audio", proxy=None, open_timeout=self.timeout
        )

    def stream_wav(self, path: str | Path) -> None:
        """Stream a PCM WAV at playback speed in 32 ms frames."""
        from websockets.exceptions import ConnectionClosed

        with wave.open(str(path), "rb") as source:
            if (source.getnchannels(), source.getframerate(), source.getsampwidth()) != (
                1,
                PCM_RATE,
                2,
            ):
                raise ValueError("流式播放需要 16 kHz 单声道 PCM16 WAV，其他文件请使用 speak")
            if not source.getnframes():
                raise ValueError("WAV 文件没有音频帧")
            with self.audio_socket() as socket:
                deadline = time.monotonic()
                while chunk := source.readframes(512):
                    try:
                        socket.send(chunk)
                    except ConnectionClosed as exc:
                        raise YumiError(socket.close_reason or "音频连接已断开") from exc
                    deadline += len(chunk) / (PCM_RATE * 2)
                    time.sleep(max(0.0, deadline - time.monotonic()))

            # A short file may finish before the first send observes the server's close.
            if socket.close_code != 1000:
                raise YumiError(socket.close_reason or "音频连接异常断开")

    def demo(self) -> None:
        """Simulate a silent conversation with level commands."""
        self.drive(emotion="neutral")
        try:
            for speaking in (False, True):
                if speaking:
                    self.drive(emotion="happy")
                for i in range(30):
                    strength = 0.2 + 0.7 * math.sin(i * 0.42) ** 2 if i % 10 < 8 else 0.0
                    level = round(strength, 3)
                    if speaking:
                        self.drive(volume=level)
                    else:
                        self.drive(listen=level)
                    time.sleep(0.08)
                if speaking:
                    self.drive(volume=0)
                else:
                    self.drive(listen=0)
                time.sleep(0.45)
        finally:
            self.drive(stop=True)


def drive(**fields: Unpack[DriveCommand]) -> None:
    YumiClient().drive(**fields)


def model() -> dict[str, Any]:
    return YumiClient().model()


def state() -> dict[str, Any]:
    return YumiClient().state()


def control(**fields: Unpack[ControlCommand]) -> None:
    YumiClient().control(**fields)


def listen(audio_bytes: bytes) -> None:
    YumiClient().listen(audio_bytes)


def speak(audio_bytes: bytes) -> None:
    YumiClient().speak(audio_bytes)


def audio_socket() -> ClientConnection:
    return YumiClient().audio_socket()


def stream_wav(path: str | Path) -> None:
    YumiClient().stream_wav(path)


def demo() -> None:
    YumiClient().demo()
