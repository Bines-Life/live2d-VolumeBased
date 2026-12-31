import asyncio
import hashlib
import http.client
import io
import json
import threading
import wave
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from aiohttp.test_utils import TestServer
from websockets.exceptions import ConnectionClosed, InvalidStatus
from websockets.sync.client import connect

from yumi_voice_stage import YumiClient, YumiError, drive, listen, speak
from yumi_voice_stage.cli import main
from yumi_voice_stage.server import _core_path, create_app


def test_core_download_is_verified_and_reused(tmp_path, monkeypatch):
    assets = tmp_path / "assets"
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.setattr("yumi_voice_stage.server._CORE_SHA256", hashlib.sha256(b"ok").hexdigest())
    responses = iter([b"invalid", b"ok"])
    monkeypatch.setattr("urllib.request.urlopen", lambda *a, **kw: io.BytesIO(next(responses)))
    with pytest.raises(OSError, match="校验失败"):
        _core_path(assets)
    cached = _core_path(assets)
    assert cached.read_bytes() == b"ok"
    assert _core_path(assets) == cached
    assets.mkdir()
    (assets / cached.name).write_bytes(b"offline")
    assert _core_path(assets).read_bytes() == b"offline"


@pytest.fixture
def stage(tmp_path, monkeypatch):
    # Only the bridge and file routing are under test. No licensed model is needed.
    site = tmp_path / "site"
    (site / "assets").mkdir(parents=True)
    for name in ("index.html", "faces.svg", "yumi.svg", "pcm-processor.js", "assets/main.js"):
        (site / name).write_text(name)
    model = tmp_path / "models/yumi"
    (model / "yumi.8192").mkdir(parents=True)
    for name in (
        "yumi.model3.json",
        "yumi.moc3",
        "yumi.physics3.json",
        "yumi.cdi3.json",
        "yumi.8192/texture_00.png",
        "private.json",
    ):
        (model / name).write_text(name)
    (tmp_path / "live2dcubismcore.min.js").touch()

    loop = asyncio.new_event_loop()
    thread = threading.Thread(target=loop.run_forever, daemon=True)
    thread.start()
    server = TestServer(create_app(tmp_path, web_dir=site))
    try:
        asyncio.run_coroutine_threadsafe(server.start_server(), loop).result(5)
        monkeypatch.setenv("YUMI_PORT", str(server.port))
        yield server.port
    finally:
        asyncio.run_coroutine_threadsafe(server.close(), loop).result(5)
        loop.call_soon_threadsafe(loop.stop)
        thread.join()
        loop.close()


def receiver(port):
    return connect(
        f"ws://127.0.0.1:{port}/api/receiver", origin=f"http://127.0.0.1:{port}", proxy=None
    )


def request(port, path, body=None, **headers):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=3)
    try:
        conn.request("POST" if body is not None else "GET", path, body, headers)
        result = conn.getresponse()
        return result.status, result.read()
    finally:
        conn.close()


def test_files_and_origin_policy(stage):
    assert request(stage, "/") == (200, b"index.html")
    assert request(stage, "/assets/main.js") == (200, b"assets/main.js")
    assert request(stage, "/models/yumi/yumi.moc3") == (200, b"yumi.moc3")
    assert request(stage, "/models/yumi/private.json")[0] == 404
    assert request(stage, "/api/drive", "{}", Host="example.org")[0] == 403
    assert request(stage, "/api/drive", "{}", Origin="https://example.org")[0] == 403
    for role, origin in [
        ("receiver", None),
        ("receiver", "https://example.org"),
        ("audio", f"http://127.0.0.1:{stage}"),
    ]:
        with pytest.raises(InvalidStatus) as error:
            connect(f"ws://127.0.0.1:{stage}/api/{role}", origin=origin, proxy=None)
        assert error.value.response.status_code == 403
    with pytest.raises(YumiError, match="409"):
        drive(volume=0.5)


def test_model_rpc_and_control_api(stage):
    client = YumiClient(port=stage)
    assert request(stage, "/api/state")[0] == 409
    assert request(stage, "/api/model", Origin="https://example.org")[0] == 403
    assert request(stage, "/api/control")[0] == 405
    with receiver(stage) as browser, ThreadPoolExecutor(max_workers=3) as pool:
        headers = {"Content-Type": "application/json"}
        assert request(stage, "/api/control", "x" * 32769, **headers)[0] == 413
        for bad in ["{}", "[]", '{"speed":Infinity}', "null"]:
            assert request(stage, "/api/control", bad, **headers)[0] == 400
        with pytest.raises(ValueError):
            client.control(parameters={"ParamAngleX": float("nan")})
        model = pool.submit(client.model)
        command = pool.submit(
            client.control,
            transform={"scale": 0.9, "flipX": True},
            motion={"name": "wave", "loop": True},
            expressions={"短发1": True},
            parameters={"ParamAngleX": None},
        )
        messages = [json.loads(browser.recv(timeout=2)) for _ in range(2)]
        by_op = {item["op"]: item for item in messages}
        assert by_op["control"]["input"]["expressions"] == {"短发1": True}
        assert by_op["control"]["input"]["parameters"] == {"ParamAngleX": None}
        result = {"parameters": {"data": "x" * 24000}}
        browser.send(json.dumps({"rpc": by_op["control"]["rpc"], "result": {"ok": True}}))
        browser.send(json.dumps({"rpc": by_op["model"]["rpc"], "result": result}))
        assert model.result(2) == result
        assert command.result(2) is None
        bad_command = pool.submit(client.control, parts={"missing": 1})
        browser.send(json.dumps({"rpc": json.loads(browser.recv(timeout=2))["rpc"], "error": "无此部件"}))
        with pytest.raises(YumiError, match="无此部件"):
            bad_command.result(2)
        snapshot = pool.submit(client.state)
        assert json.loads(browser.recv(timeout=2))["op"] == "state"
        browser.close()
        with pytest.raises(YumiError, match="409"):
            snapshot.result(2)


def test_commands_and_complete_files(stage, monkeypatch):
    with receiver(stage) as first, receiver(stage) as browser:
        with pytest.raises(ConnectionClosed):
            first.recv(timeout=2)
        drive(volume=0.4, listen=0, emotion="happy")
        assert json.loads(browser.recv(timeout=2)) == {
            "volume": 0.4,
            "listen": 0,
            "emotion": "happy",
        }
        speak(b"abc")
        listen(b"def")
        assert browser.recv(timeout=2) == b"\x00abc"
        assert browser.recv(timeout=2) == b"\x01def"
        assert main(["drive", "--listen", "0", "--volume", "1"]) == 0
        assert json.loads(browser.recv(timeout=2)) == {"listen": 0, "volume": 1}
        monkeypatch.setenv("YUMI_PORT", "bad")
        assert main(["stop", "--port", str(stage)]) == 0
        assert json.loads(browser.recv(timeout=2)) == {"stop": True}
        assert main(["stop"]) == 1


def test_rejects_bad_requests(stage):
    with receiver(stage):
        for fields in (
            {},
            {"listen": True},
            {"volume": -1},
            {"emotion": "angry"},
            {"stop": 1},
            {"volume": 0.2, "url": "file"},
        ):
            with pytest.raises(ValueError):
                drive(**fields)
            assert (
                request(
                    stage, "/api/drive", json.dumps(fields), **{"Content-Type": "application/json"}
                )[0]
                == 400
            )
        assert (
            request(stage, "/api/drive", "x" * 1025, **{"Content-Type": "application/json"})[0]
            == 413
        )
        assert request(stage, "/api/speak", "text", **{"Content-Type": "text/plain"})[0] == 415
        assert main(["drive", "--volume", "nan"]) == 1
        with pytest.raises(ValueError):
            speak(b"")


def test_duplex_pcm_and_replacement(stage):
    client = YumiClient()
    with client.audio_socket() as audio:
        audio.send(b"00")
        with pytest.raises(ConnectionClosed) as error:
            audio.recv(timeout=2)
        assert error.value.rcvd.code == 1008
    with receiver(stage) as browser, client.audio_socket() as first, client.audio_socket() as audio:
        with pytest.raises(ConnectionClosed):
            first.recv(timeout=2)
        frame = b"01" * 8192
        audio.send(frame)
        assert browser.recv(timeout=2) == b"\x02" + frame
        browser.send(b"12")
        assert audio.recv(timeout=2) == b"12"
        for data, code in [("text", 1003), (b"", 1003), (b"abc", 1003), (frame + b"00", 1009)]:
            with client.audio_socket() as peer:
                peer.send(data)
                with pytest.raises(ConnectionClosed) as error:
                    peer.recv(timeout=2)
                assert error.value.rcvd.code == code


def test_stream_wav(stage, tmp_path: Path):
    path = tmp_path / "test.wav"
    with receiver(stage) as browser:
        for rate in (8000, 16000):
            with wave.open(str(path), "wb") as out:
                out.setparams((1, 2, rate, 0, "NONE", ""))
                out.writeframes(b"01" * 513)
            assert main(["stream", str(path)]) == (0 if rate == 16000 else 1)
        assert browser.recv(timeout=2) == b"\x02" + b"01" * 512
        assert browser.recv(timeout=2) == b"\x0201"
    with pytest.raises(YumiError, match="开启 AI 接收"):
        YumiClient().stream_wav(path)
