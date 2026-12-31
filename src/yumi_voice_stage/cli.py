"""Command-line entry point for Yumi Studio."""

import argparse
import os
import sys
import wave
from pathlib import Path

from websockets.exceptions import WebSocketException

from . import __version__
from .client import YumiClient, YumiError
from .protocol import AUDIO_LIMIT, EMOTIONS, DriveCommand


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="yumi", description="Yumi Studio 本机 Live2D 舞台")
    parser.add_argument("--version", action="version", version=f"%(prog)s {__version__}")
    commands = parser.add_subparsers(dest="command", required=True)
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--port", type=int, help="本机端口，默认读取 YUMI_PORT 或使用 5173")
    stage = commands.add_parser("serve", parents=[common], help="启动本机舞台")
    stage.add_argument(
        "--assets",
        type=Path,
        default=Path(os.getenv("YUMI_ASSETS_DIR", "public")),
        help="包含 models/yumi 和 Cubism Core 的目录，默认 public",
    )
    stage.add_argument("--web-dir", type=Path, help="使用指定的前端构建目录覆盖内置页面")
    commands.add_parser("demo", parents=[common], help="无声演示倾听和说话")
    for name, help_text in (
        ("listen", "分析输入音频"),
        ("speak", "播放回复音频"),
        ("stream", "实时推送 16 kHz 单声道 PCM16 WAV"),
    ):
        command = commands.add_parser(name, parents=[common], help=help_text)
        command.add_argument("file", type=Path)
    drive = commands.add_parser("drive", parents=[common], help="发送音量与情绪指令")
    drive.add_argument("--volume", type=float)
    drive.add_argument("--listen", type=float)
    drive.add_argument("--emotion", choices=EMOTIONS)
    commands.add_parser("stop", parents=[common], help="停止 AI 控制并恢复自然表情")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        if args.command == "serve":
            from .server import serve

            serve(args.assets, port=args.port, web_dir=args.web_dir)
            return 0
        client = YumiClient(port=args.port)
        if args.command == "demo":
            client.demo()
        elif args.command == "stream":
            client.stream_wav(args.file)
        elif args.command in ("speak", "listen"):
            with args.file.open("rb") as source:
                data = source.read(AUDIO_LIMIT + 1)
            if args.command == "speak":
                client.speak(data)
            else:
                client.listen(data)
        elif args.command == "drive":
            fields: DriveCommand = {}
            if args.volume is not None:
                fields["volume"] = args.volume
            if args.listen is not None:
                fields["listen"] = args.listen
            if args.emotion is not None:
                fields["emotion"] = args.emotion
            client.drive(**fields)
        elif args.command == "stop":
            client.drive(stop=True)
    except (OSError, ValueError, YumiError, WebSocketException, wave.Error, EOFError) as exc:
        print(f"yumi: {exc or type(exc).__name__}", file=sys.stderr)
        return 1
    return 0
