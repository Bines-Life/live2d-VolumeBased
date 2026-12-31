"""Wire format shared by the Python client and the local stage."""

import os
from typing import Literal, NotRequired, TypedDict, get_args

Emotion = Literal["neutral", "happy", "sad", "surprised"]
EMOTIONS = get_args(Emotion)
AUDIO_LIMIT = 16 * 1024 * 1024
COMMAND_LIMIT = 1024
CONTROL_LIMIT = 32 * 1024
REPLY_LIMIT = 128 * 1024
FILE_PREFIX = {"speak": b"\x00", "listen": b"\x01"}
PCM_PREFIX = b"\x02"
PCM_RATE = 16_000
PCM_FRAME_LIMIT = 16 * 1024
PCM_BACKLOG_LIMIT = 2 * PCM_RATE * 2


class DriveCommand(TypedDict, total=False):
    volume: float
    listen: float
    emotion: Emotion
    stop: Literal[True]


class Transform(TypedDict, total=False):
    x: float
    y: float
    rotation: float
    scale: float
    opacity: float
    flipX: bool
    flipY: bool


class Motion(TypedDict):
    name: str
    loop: NotRequired[bool]
    speed: NotRequired[float]


class ControlCommand(TypedDict, total=False):
    transform: Transform | None
    expressions: dict[str, float | bool | None] | None
    parameters: dict[str, float | None] | None
    parts: dict[str, float | None] | None
    motion: str | Motion | None
    transitionMs: float
    reset: Literal[True]
    emotion: Emotion
    intensity: float
    listen: float
    volume: float


def check_drive(fields: object) -> None:
    if not isinstance(fields, dict) or not fields:
        raise ValueError("请指定 volume、listen、emotion 或 stop")
    for name, value in fields.items():
        if name in ("volume", "listen") and type(value) in (int, float) and 0 <= value <= 1:
            continue
        if name == "emotion" and value in EMOTIONS:
            continue
        if name == "stop" and value is True:
            continue
        raise ValueError(f"无效的动作指令字段 {name}")


def resolve_port(port: int | None) -> int:
    if port is None:
        try:
            port = int(os.environ.get("YUMI_PORT", "5173"))
        except ValueError as exc:
            raise ValueError("YUMI_PORT 必须是整数") from exc
    if type(port) is not int or not 1 <= port <= 65535:
        raise ValueError("端口必须在 1 到 65535 之间")
    return port
