"""兼容旧命令行示例。新项目可以直接导入 yumi_voice_stage。"""

import argparse
import importlib.util
import sys
import wave
from pathlib import Path

# Keep this example runnable from a checkout before installing the package.
if importlib.util.find_spec("yumi_voice_stage") is None:
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from yumi_voice_stage import audio_socket, demo, drive, listen, speak, stream_wav

__all__ = ["audio_socket", "demo", "drive", "listen", "speak", "stream_wav"]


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
    except (OSError, ValueError, RuntimeError, wave.Error, EOFError) as error:
        parser.exit(1, f"{error}\n请确认本机舞台已启动并开启 AI 接收。\n")
