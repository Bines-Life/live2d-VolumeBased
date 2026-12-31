"""Yumi Studio — local voice-driven Live2D."""

from .client import YumiClient, YumiError, audio_socket, demo, drive, listen, speak, stream_wav
from .motion import MotionDriver, rms_db, smooth_level
from .protocol import DriveCommand, Emotion

__version__ = "0.1.0"

__all__ = [
    "DriveCommand",
    "Emotion",
    "MotionDriver",
    "YumiClient",
    "YumiError",
    "__version__",
    "audio_socket",
    "demo",
    "drive",
    "listen",
    "rms_db",
    "smooth_level",
    "speak",
    "stream_wav",
]
