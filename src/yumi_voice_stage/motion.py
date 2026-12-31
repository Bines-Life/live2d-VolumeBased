"""Headless equivalents of the browser's envelope.ts and motion.ts."""

import json
import math
from collections.abc import Iterable
from importlib.resources import files

from .protocol import Emotion


def _clamp(value: float, upper: float = 1, lower: float = 0) -> float:
    return max(lower, min(value, upper)) if math.isfinite(value) else 0.0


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
    speech: bool = False,
) -> float:
    """Apply the gate and envelope. Use speech=True for TTS lip articulation."""
    floor = min(-11, max(-99, threshold))
    target = 0.0 if db <= -100 else _clamp((db + gain - floor) / (-10 - floor))
    if speech:
        target *= 0.35 + 0.65 * min(1, (target / 0.75) ** 2)
    tau = 22 if target > previous else max(1, smoothing * (0.35 if speech else 1))
    level = previous + (target - previous) * -math.expm1(-max(0, elapsed_ms) / tau)
    return level if math.isfinite(level) and level >= 0.001 else 0.0


_HZ = 120
_POSES: dict[str, list[dict[str, float]]] = json.loads(
    (files(__package__) / "poses.json").read_text(encoding="utf-8")
)
_BLINK_INTERVALS = (432, 357, 548, 390, 476)


def _ease(t: float) -> float:
    x = _clamp(t)
    return x * x * (3 - 2 * x)


def _pulse(t: float, rise: float, fall: float, hold: float = 0) -> float:
    return _ease(t / rise) - _ease((t - rise - hold) / fall)


def _follow(current: float, target: float, seconds: float) -> float:
    return current + (target - current) * (1 - math.exp(-1 / (_HZ * seconds)))


class _Axis:
    """Two stages preserve ease-in as well as ease-out when interrupted."""

    def __init__(self) -> None:
        self._target = self.value = 0.0

    def move(self, to: float, seconds: float) -> None:
        self._target = _follow(self._target, to, seconds)
        self.value = _follow(self.value, self._target, seconds)


class _Turn:
    """Reject brief noise and preserve a turn across syllable gaps."""

    def __init__(self) -> None:
        self._onset = self._remaining = 0

    def active(self, level: float, onset_ticks: int, hold_ticks: int) -> bool:
        self._onset = self._onset + 1 if level >= 0.08 else 0
        if self._onset >= onset_ticks or (self._remaining > 0 and level >= 0.04):
            self._remaining = hold_ticks
        elif self._remaining > 0:
            self._remaining = min(self._remaining, hold_ticks) - 1
        return self._remaining > 0


class MotionDriver:
    """One stateful driver per avatar. Works without a browser, server or model."""

    def __init__(self) -> None:
        self._fraction = 0.0
        self._tick = 0
        self._speaking, self._listening = _Turn(), _Turn()
        self._mode = "idle"
        self._index = self._mode_at = self._pose_at = 0
        self._side = {"idle": 1, "listen": -1, "think": 1, "speak": -1}
        self._gaze_x, self._gaze_y = _Axis(), _Axis()
        self._turn, self._pitch, self._tilt = _Axis(), _Axis(), _Axis()
        self._body_x = self._body_z = 0.0
        self._voice = self._torso = self._lean = 0.0
        self._nod_at = self._beat_at = -_HZ
        self._beat_ready = True
        self._beat_strength = 0.0
        self._beat_index = 0
        self._blink_at = -_HZ * 2
        self._next_blink = _HZ * 2.6
        self._blink_index = 0
        self._emotion: Emotion = "neutral"
        self._expression_at = {"neutral": -_HZ, "happy": -_HZ, "sad": -_HZ, "surprised": -_HZ}
        self._happy = self._sad = self._surprised = 0.0

    def _age(self, start: int) -> float:
        return (self._tick - start) / _HZ

    def _select_pose(self, mode: str, index: int) -> None:
        change = mode != self._mode
        if mode == "think":
            self._side["think"] = self._side["listen"]
        elif mode == "listen" and self._mode == "think":
            self._side["listen"] = self._side["think"]
        elif index == 0 and (change or mode == "idle"):
            self._side[mode] *= -1

        returning = mode == "idle" and change and self._age(self._mode_at) > 0.6
        if self._age(self._blink_at) > 1.4 and (mode == "think" or returning):
            self._next_blink = self._tick
        if change:
            self._mode_at = self._tick
        if mode == "listen" and self._age(self._nod_at) > 0.85:
            self._nod_at = self._tick
        self._pose_at = self._tick
        self._mode, self._index = mode, index

    def _step(self, level: float, listen: float, emotion: Emotion) -> None:
        self._tick += 1
        speaking = self._speaking.active(level, 4, 18 if listen >= 0.08 else 84)
        listening = self._listening.active(0 if speaking else listen, 8, 32)
        expired = self._age(self._pose_at) >= _POSES[self._mode][self._index]["hold"]
        thinking = (self._mode == "listen" and self._age(self._mode_at) > 0.6) or (
            self._mode == "think" and not expired
        )
        mode = "speak" if speaking else "listen" if listening else "think" if thinking else "idle"

        # A sustained note has only one attack. New stress requires a dip and a rest.
        self._voice = _follow(self._voice, level, 0.045)
        self._torso = _follow(self._torso, level, 0.32)
        attack = self._voice - self._torso
        if attack < 0.045:
            self._beat_ready = True
        beat = (
            speaking
            and self._age(self._beat_at) >= 0.68
            and self._age(self._nod_at) >= 0.38
            and (self._mode != "speak" or (self._beat_ready and attack > 0.15 and level > self._voice))
        )
        if beat:
            self._beat_ready = False
            self._beat_at = self._tick
            self._beat_index += 1
            self._beat_strength = 0.3 + 0.7 * level
        elif self._age(self._beat_at) < 0.1:
            self._beat_strength = max(self._beat_strength, 0.3 + 0.7 * level)

        if mode != self._mode:
            self._select_pose(mode, 0)
        elif expired and (mode == "idle" or beat or (mode == "listen" and listen > 0.25)):
            self._select_pose(mode, (self._index + 1) % len(_POSES[mode]))

        pose = _POSES[mode][self._index]
        side = self._side[mode]
        self._lean = _follow(self._lean, 0.48 + 0.52 * listen if listening and not speaking else 0, 0.29)
        self._gaze_x.move(side * pose["lookX"], 0.017)
        self._gaze_y.move(pose["lookY"], 0.021)
        self._turn.move(side * pose["turn"], 0.077)
        self._pitch.move(pose["pitch"], 0.095)
        self._tilt.move(side * pose["tilt"], 0.104)
        self._body_x = _follow(self._body_x, self._turn.value, 0.17)
        self._body_z = _follow(self._body_z, self._tilt.value, 0.21)

        if emotion != self._emotion:
            self._emotion = emotion
            if emotion in self._expression_at and self._age(self._expression_at[emotion]) >= 1:
                self._expression_at[emotion] = self._tick
        self._happy = _follow(self._happy, float(emotion == "happy"), 0.14)
        self._sad = _follow(self._sad, float(emotion == "sad"), 0.14)
        self._surprised = _follow(self._surprised, float(emotion == "surprised"), 0.095)

        if self._tick >= self._next_blink:
            self._blink_at = self._tick
            self._next_blink += _BLINK_INTERVALS[self._blink_index % len(_BLINK_INTERVALS)]
            self._blink_index += 1

    def update(
        self,
        delta_seconds: float,
        volume: float,
        emotion: Emotion = "neutral",
        intensity: float = 1,
        listen: float = 0,
    ) -> dict[str, float]:
        """Return 21 pre-physics Cubism parameters. Only volume opens the mouth."""
        level = _clamp(volume)
        scale = _clamp(intensity, 2)
        self._fraction += _clamp(delta_seconds, 0.25) * _HZ
        count = math.floor(self._fraction + 1e-9)
        self._fraction -= count
        for _ in range(count):
            self._step(level, _clamp(listen), emotion)

        happy, sad, surprised = self._happy, self._sad, self._surprised
        voice, torso, lean = self._voice, self._torso, self._lean
        breath = math.sin(1.47 * self._tick / _HZ)
        blink_age = self._age(self._blink_at)
        blink = _pulse(blink_age, 0.065, 0.135, 0.035)
        if self._blink_index % 4 == 0:
            blink += 0.8 * _pulse(blink_age - 0.3, 0.05, 0.115)
        delight = happy * _pulse(self._age(self._expression_at["happy"]) - 0.055, 0.14, 0.28, 0.11)
        recoil = surprised * _pulse(self._age(self._expression_at["surprised"]), 0.16, 0.42)
        droop = sad * _pulse(self._age(self._expression_at["sad"]), 0.36, 0.6)

        nod_age = self._age(self._nod_at)
        nod = _pulse(nod_age, 0.19, 0.25) - 0.22 * _pulse(nod_age - 0.37, 0.17, 0.25)
        beat_age = self._age(self._beat_at)
        beat = self._beat_strength * (
            _pulse(beat_age, 0.165, 0.22) - 0.24 * _pulse(beat_age - 0.29, 0.17, 0.22)
        )
        stress = -0.65 * beat if self._beat_index % 3 == 2 else beat
        beat_side = 1 if self._beat_index % 2 else -1
        emphasis = _clamp(voice - torso)
        turn = self._turn.value + 2.8 * beat_side * beat - 3.5 * delight
        tilt = self._tilt.value + 3 * beat_side * beat + 4 * happy + 7 * delight - 5 * sad
        pitch = (
            self._pitch.value + 0.8 * breath - 11 * nod - 7.5 * stress - 3.8 * emphasis
            - 6 * sad - 5 * droop + 4 * surprised + 10 * recoil - 5 * delight
        )
        eyes = (1 - blink) * (1 - delight) * _clamp(
            1 + 0.34 * surprised + 0.24 * recoil - 0.22 * sad - 0.1 * happy
            + scale * (0.09 * lean - 0.34 * nod - 0.12 * stress), 1.5
        )
        smile = _clamp(0.88 * happy + 0.34 * delight + 0.14 * voice)
        brow = (
            0.18 * happy - 0.35 * sad + 0.51 * surprised + 0.34 * recoil
            + scale * (0.17 * lean + 0.13 * voice + 0.28 * beat + 0.24 * emphasis)
        )
        asymmetry = scale * (0.14 * self._side["listen"] * lean + 0.09 * beat_side * beat)
        # Yumi's physics clamps the lower half of Paramdown1 to zero.
        bend = scale * (0.36 * lean + 0.14 * droop)

        return {
            "ParamMouthOpenY": level,
            "ParamJawOpen": 0.65 * level,
            "ParamMouthForm": _clamp(
                0.12 + 0.7 * happy - 1.1 * sad - 0.42 * surprised
                + 0.16 * voice + 0.21 * emphasis - 0.16 * recoil, 1, -1
            ),
            "ParamEyeOpenL": eyes,
            "ParamEyeOpenR": eyes,
            "ParamEyeSmileL": smile,
            "ParamEyeSmileR": smile,
            "ParamEyeBallX": _clamp(scale * (self._gaze_x.value - 0.015 * turn), 1, -1),
            "ParamEyeBallY": _clamp(scale * self._gaze_y.value - 0.26 * sad + 0.09 * recoil, 1, -1),
            "ParamBrowYL": _clamp(brow + asymmetry, 1, -1),
            "ParamBrowYR": _clamp(brow - asymmetry, 1, -1),
            "ParamBrowFormL": _clamp(brow - 0.48 * sad + 0.25 * delight, 1, -1),
            "ParamBrowFormR": _clamp(brow - 0.48 * sad + 0.25 * delight, 1, -1),
            "ParamAngleX": _clamp(scale * turn, 30, -30),
            "ParamAngleY": _clamp(scale * pitch, 30, -30),
            "ParamAngleZ": _clamp(scale * tilt, 30, -30),
            "ParamBodyAngleX": _clamp(scale * 0.36 * self._body_x, 10, -10),
            "ParamBodyAngleY": _clamp(scale * (
                0.55 * breath + 2.8 * torso - 1.6 * lean
                + 2.6 * recoil - 1.9 * droop - 1.3 * delight
            ), 10, -10),
            "ParamBodyAngleZ": _clamp(scale * (0.33 * self._body_z + 1.4 * happy - 1.5 * sad), 10, -10),
            "ParamBreath": 0.5 + 0.45 * breath,
            "Paramdown1": _clamp(0.5 * _ease(bend / 0.09) + 0.56 * bend),
        }
