"""把本机语音助手的输入和输出接到 Yumi。默认演示无需安装 Python 依赖。"""

import argparse
import http.client
import json
import math
import os
import time
import wave
from pathlib import Path


PORT = int(os.getenv("YUMI_PORT", "5173"))


def _post(endpoint, body, media_type):
    client = http.client.HTTPConnection("127.0.0.1", PORT, timeout=8)
    try:
        client.request("POST", "/api/" + endpoint, body, {"Content-Type": media_type})
        response = client.getresponse()
        result = json.load(response)
        if response.status != 202:
            raise RuntimeError(result["error"])
    finally:
        client.close()


def drive(**fields):
    """只传变化的字段即可，例如 drive(emotion="happy")。"""
    _post("drive", json.dumps(fields), "application/json")


def listen(audio_bytes):
    """AI 已经收到的完整音频，静默播放以分析音量。"""
    _post("listen", audio_bytes, "application/octet-stream")


def speak(audio_bytes):
    """直接传入 TTS 生成的 WAV、MP3 等文件字节。"""
    _post("speak", audio_bytes, "application/octet-stream")


def audio_socket():
    """在同一连接上用 recv() 取输入，用 send(bytes) 推送合成语音。"""
    from websockets.sync.client import connect

    return connect(f"ws://127.0.0.1:{PORT}/api/audio", proxy=None)


def stream_wav(path):
    with wave.open(str(path), "rb") as source:
        if (source.getnchannels(), source.getframerate(), source.getsampwidth()) != (1, 16000, 2):
            raise ValueError("流式示例需要 16 kHz 单声道 PCM16 WAV，其他文件请直接作为参数传入。")
        with audio_socket() as socket:
            deadline = time.monotonic()
            while chunk := source.readframes(512):
                socket.send(chunk)
                deadline += len(chunk) / 32000
                time.sleep(max(0.0, deadline - time.monotonic()))


def demo():
    """模拟一轮听和说，不采集声音，也不调用模型。"""
    try:
        for field, mood in [("listen", "neutral"), ("volume", "happy")]:
            drive(emotion=mood)
            for i in range(30):
                strength = (0.2 + 0.7 * math.sin(i * 0.42) ** 2) if i % 10 < 8 else 0.0
                drive(**{field: round(strength, 3)})
                time.sleep(0.08)
            drive(**{field: 0})
            time.sleep(0.45)
    finally:
        drive(stop=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="在页面开启 AI 接收后运行。留空可演示音量控制。")
    group = parser.add_mutually_exclusive_group()
    group.add_argument("speech", nargs="?", type=Path, help="播放 AI 合成的音频文件")
    group.add_argument("--stream", type=Path, help="逐帧推送 WAV（16 kHz 单声道 PCM16）")
    group.add_argument("--listen", type=Path, help="模拟 AI 听到的音频")
    args = parser.parse_args()
    try:
        if args.stream:
            stream_wav(args.stream)
        elif args.listen:
            listen(args.listen.read_bytes())
        elif args.speech:
            speak(args.speech.read_bytes())
        else:
            demo()
    except (OSError, ValueError, RuntimeError) as error:
        parser.exit(1, f"{error}\n请确认本机舞台已启动并开启 AI 接收。\n")
