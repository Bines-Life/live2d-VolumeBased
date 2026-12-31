"""Yumi Studio — local voice-driven Live2D."""

from .client import (
    YumiClient,
    YumiError,
    audio_socket,
    control,
    demo,
    drive,
    listen,
    model,
    speak,
    state,
    stream_wav,
)
from .motion import MotionDriver, rms_db, smooth_level
from .protocol import ControlCommand, DriveCommand, Emotion, Motion, Transform

__version__ = "0.1.0"

__all__ = [
    "ControlCommand",
    "DriveCommand",
    "Emotion",
    "Motion",
    "MotionDriver",
    "Transform",
    "YumiClient",
    "YumiError",
    "__version__",
    "audio_socket",
    "control",
    "demo",
    "drive",
    "listen",
    "model",
    "rms_db",
    "smooth_level",
    "speak",
    "state",
    "stream_wav",
]
