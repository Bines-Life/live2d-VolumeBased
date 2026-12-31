import json
import math
import shutil
import subprocess
from pathlib import Path

import pytest

from yumi_voice_stage import MotionDriver, rms_db, smooth_level


def test_rms_and_envelope():
    assert rms_db(iter([1, 0, -1, 0])) == pytest.approx(-3.0103, abs=1e-4)
    assert rms_db([0.1, -0.1]) == pytest.approx(-20)
    for samples in ([], [0, 0], [math.nan], [math.inf]):
        assert rms_db(samples) == -100
    assert smooth_level(0, -35, 1000, threshold=-40, gain=10) == pytest.approx(0.5)
    assert smooth_level(0, -100, 1000, threshold=-80, gain=30) == 0
    peak = smooth_level(0, -8, 44)
    assert peak == pytest.approx(1 - math.exp(-2))
    assert smooth_level(peak, -100, 120) == pytest.approx(peak / math.e)
    assert smooth_level(peak, -100, 120, speech=True) < peak / 10
    assert smooth_level(peak, -100, 1000) == 0


def test_listening_never_opens_mouth():
    actor = MotionDriver()
    frame = actor.update(0.12, 0, listen=1)
    idle = MotionDriver().update(0.12, 0)
    assert frame["ParamEyeBallY"] > idle["ParamEyeBallY"]
    assert frame["ParamAngleY"] < idle["ParamAngleY"]
    assert frame["ParamJawOpen"] == frame["ParamMouthOpenY"] == 0
    assert actor.update(0.2, 0.6, "happy", listen=1)["ParamJawOpen"] == pytest.approx(0.39)
    assert MotionDriver().update(0.2, 0.6, "happy", listen=1) == MotionDriver().update(
        0.2, 0.6, "happy"
    )


def test_frame_rate_and_blink():
    def simulate(fps):
        actor = MotionDriver()
        return [actor.update(1 / fps, 0.2, "happy", listen=0.8) for _ in range(4 * fps)]

    frames = simulate(60)
    assert min(frame["ParamEyeOpenL"] for frame in frames) == 0
    assert frames[-1] == pytest.approx(simulate(30)[-1])
    assert frames[-1] == pytest.approx(simulate(120)[-1])
    assert len(frames[-1]) == 21
    frame = MotionDriver().update(math.nan, math.inf, intensity=math.nan)
    assert all(map(math.isfinite, frame.values()))


def _browser_frames(script: str):
    root = Path(__file__).resolve().parents[1]
    node = shutil.which("node")
    if not node or not (root / "src/motion.ts").is_file():
        pytest.skip("Requires a source checkout and Node.js")
    version = subprocess.check_output([node, "-v"], text=True).strip()
    if tuple(map(int, version[1:].split(".")[:2])) < (22, 12):
        pytest.skip("Requires Node.js >=22.12")
    output = subprocess.check_output(
        [node, "--experimental-strip-types", "--input-type=module", "-e", script],
        cwd=root,
        text=True,
    )
    return map(json.loads, output.splitlines())


def test_motion_matches_browser():
    """Compare the two implementations through several expression changes and blinks."""
    script = """
        import { MotionDriver } from './src/motion.ts'
        import { smoothLevel, rmsDb } from './src/envelope.ts'
        const driver = new MotionDriver()
        const settings = { gain: 0, smoothing: 120, threshold: -50 }
        let level = 0
        for (let i = 0; i < 450; i++) {
            const samples = [0, (i % 40 < 20 ? 0 : 1) * (i % 17) / 64]
            level = smoothLevel(level, rmsDb(samples), 20, settings)
            const args = [0.02, level, ['neutral', 'happy', 'sad', 'surprised'][i % 4],
                          (i % 10) / 5, (i % 11) / 10]
            console.log(JSON.stringify([samples, args, driver.update(...args)]))
        }
    """
    actor = MotionDriver()
    level = 0.0
    for samples, args, params in _browser_frames(script):
        level = smooth_level(level, rms_db(samples), 20)
        assert level == pytest.approx(args[1], abs=1e-10)
        assert actor.update(*args) == pytest.approx(params, abs=1e-10)


def test_interrupted_conversation_matches_browser():
    """Run through idle, a listener's interruption and sustained expressions with uneven frames."""
    script = """
        import { MotionDriver } from './src/motion.ts'
        import { smoothLevel } from './src/envelope.ts'
        const actor = new MotionDriver()
        const settings = { gain: 0, smoothing: 120, threshold: -50 }
        let level = 0
        for (let i = 0; i < 1300; i++) {
            const ms = [8, 17, 9, 33, 20, 16][i % 6]
            const n = i % 470
            const listen = n >= 140 && n < 225 || n >= 410 && n < 465 ? 0.75 : 0
            const db = n >= 264 && n < 423 && n % 37 < 20 ? -14 - n % 21 : -100
            level = smoothLevel(level, db, ms, settings, true)
            const emotion = ['neutral', 'happy', 'sad', 'surprised'][Math.floor(i / 111) % 4]
            const params = actor.update(ms / 1000, level, emotion, 1.6, listen)
            console.log(JSON.stringify([ms, db, level, emotion, listen, params]))
        }
    """
    actor = MotionDriver()
    level = 0.0
    for ms, db, expected, emotion, listen, params in _browser_frames(script):
        level = smooth_level(level, db, ms, speech=True)
        assert level == pytest.approx(expected, abs=1e-10)
        assert actor.update(ms / 1000, level, emotion, 1.6, listen) == pytest.approx(params, abs=1e-10)
