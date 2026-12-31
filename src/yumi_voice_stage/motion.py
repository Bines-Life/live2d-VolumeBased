"""Headless equivalents of the browser's envelope.ts and motion.ts."""

import math
from collections.abc import Iterable
from math import sin

from .protocol import Emotion


def _clamp(value: float, upper: float = 1) -> float:
    return max(0.0, min(value, upper)) if math.isfinite(value) else 0.0


def rms_db(samples: Iterable[float]) -> float:
    """RMS in dBFS of normalized floating point samples, with a -100 dB floor."""
    energy = 0.0
    count = 0
    for count, sample in enumerate(samples, 1):
        value = float(sample)
        energy += value * value
    if not math.isfinite(energy) or energy <= 1e-10 * count:
        return -100.0
    return max(-100.0, min(0.0, 10 * math.log10(energy / count)))


def smooth_level(
    previous: float,
    db: float,
    elapsed_ms: float,
    *,
    gain: float = 0,
    threshold: float = -50,
    smoothing: float = 120,
) -> float:
    """Apply the stage's noise gate, 22 ms attack and adjustable release in ms."""
    floor = min(-11, max(-99, threshold))
    target = 0.0 if db <= -100 else _clamp((db + gain - floor) / (-10 - floor))
    tau = 22 if target > previous else max(1, smoothing)
    level = previous + (target - previous) * -math.expm1(-max(0, elapsed_ms) / tau)
    return level if math.isfinite(level) and level >= 0.001 else 0.0


class MotionDriver:
    """One stateful driver per avatar. Works without a browser, server or model."""

    def __init__(self) -> None:
        self._time = 0.0
        self._next_blink = 2.6
        self._voice = self._torso = self._attention = self._lean = 0.0
        self._happy = self._sad = self._surprised = 0.0

    def _blink(self) -> float:
        elapsed = self._time - self._next_blink
        if elapsed < 0:
            return 1
        if elapsed < 0.065:
            return 1 - elapsed / 0.065
        if elapsed < 0.105:
            return 0
        if elapsed < 0.23:
            return (elapsed - 0.105) / 0.125
        self._next_blink += 3.8 + 1.15 * sin(self._next_blink * 1.7)
        return 1

    def update(
        self,
        delta_seconds: float,
        volume: float,
        emotion: Emotion = "neutral",
        intensity: float = 1,
        listen: float = 0,
    ) -> dict[str, float]:
        """Return Cubism parameters before physics. Only volume opens the mouth."""
        dt = _clamp(delta_seconds, 0.25)
        level = _clamp(volume)
        scale = _clamp(intensity, 2)
        self._time += dt
        t = self._time

        # The face responds before the torso. Their difference produces a brief nod.
        heard = _clamp(listen) * (1 - _clamp(level * 2.5))
        self._voice += (level - self._voice) * (1 - math.exp(-dt / 0.09))
        self._torso += (level - self._torso) * (1 - math.exp(-dt / 0.32))
        self._attention += (heard - self._attention) * (1 - math.exp(-dt / 0.12))
        self._lean += (heard - self._lean) * (1 - math.exp(-dt / 0.36))
        voice, torso, attention, lean = self._voice, self._torso, self._attention, self._lean
        accent = max(0, voice - torso, attention - lean)

        blend = 1 - math.exp(-dt / 0.14)
        self._happy += ((emotion == "happy") - self._happy) * blend
        self._sad += ((emotion == "sad") - self._sad) * blend
        self._surprised += ((emotion == "surprised") - self._surprised) * blend
        happy, sad, surprised = self._happy, self._sad, self._surprised

        breath = sin(1.47 * t)
        sway = 0.65 * sin(1.04 * t) + 0.35 * sin(1.83 * t)
        turn = scale * (2.4 + 5 * voice) * sway
        tilt = scale * ((1.8 + 4 * voice) * sin(1.25 * t) + 3 * happy - 2 * sad + 6.5 * lean)
        nod = 1.2 * breath + 2.4 * voice * sin(4.1 * t) - 9 * accent + 1.6 * lean
        eyes = self._blink() * min(
            1.5, 1 + 0.45 * surprised - 0.17 * sad - 0.1 * happy + 0.1 * scale * attention
        )
        smile = 0.8 * happy
        brow = (
            0.18 * happy
            - 0.38 * sad
            + 0.55 * surprised
            + scale * max(0.2 * voice, 0.16 * attention)
        )

        return {
            "ParamMouthOpenY": level,
            "ParamJawOpen": 0.65 * level,
            "ParamMouthForm": 0.12 + 0.7 * happy - 1.1 * sad - 0.3 * surprised + 0.16 * voice,
            "ParamEyeOpenL": eyes,
            "ParamEyeOpenR": eyes,
            "ParamEyeSmileL": smile,
            "ParamEyeSmileR": smile,
            "ParamEyeBallX": 0.07 * sin(2.2 * t) - 0.015 * turn,
            "ParamEyeBallY": 0.04 * sin(1.9 * t) - 0.12 * sad + 0.19 * scale * attention,
            "ParamBrowYL": brow,
            "ParamBrowYR": brow,
            "ParamBrowFormL": brow,
            "ParamBrowFormR": brow,
            "ParamAngleX": turn,
            "ParamAngleY": scale * (nod + 3 * surprised - 4 * sad),
            "ParamAngleZ": tilt,
            "ParamBodyAngleX": scale * (0.75 + 2.6 * torso) * sin(1.04 * t - 0.35),
            "ParamBodyAngleY": scale * (0.55 * breath + 2.8 * torso - 1.4 * lean),
            "ParamBodyAngleZ": scale * (0.7 + 2.4 * torso) * sin(1.25 * t - 0.4),
            "ParamBreath": 0.5 + 0.45 * breath,
            "Paramdown1": scale * 0.3 * lean,
        }
