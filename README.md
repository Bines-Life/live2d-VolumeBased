# Yumi Studio

用 AI 听到的声音和说出的语音驱动 Live2D。两路声音可以同时存在，只有 AI 自己的声音会让 Yumi 张嘴。小模型可以只选一个情绪，也可以完全不输出动作指令。

| 通道 | 声音从哪里来 | Yumi 的反应 |
| --- | --- | --- |
| 听 | 麦克风、共享的标签页或系统声音、语音助手已有的输入音频 | 抬眼、侧头、点头、轻微前倾，保持闭嘴 |
| 说 | TTS 文件、实时 PCM、手动导入的音频 | 播放声音，跟随音量张嘴、抬眉、带动头和身体 |
| 静音 | 没有信号或低于门限 | 听完一句后短暂移开视线，再回到待机，保留眨眼、呼吸和模型物理效果 |

## 先看一轮对话

在舞台右侧的 **角色情绪** 旁点 **动作预览**。12 秒的静音演示只向动画传入两路模拟音量和情绪，不申请录音权限，也不会向 AI 转发数据。再次点击、切换表情、启动音源或收到 AI 指令都会结束预览。正常播完会恢复原先选中的情绪。

这版参考了 Neuro-sama 公开动图中几个可见的动作细节。下面的时序和触发条件是为 Yumi 设计的，没有使用对方的模型、动作文件或内部控制代码。

| 观察片段 | 画面细节 | Yumi 的处理 |
| --- | --- | --- |
| [倾听时点头](https://tenor.com/view/neuro-sama-ai-vtuber-understood-acceptable-gif-17820340147042689262) | 低头时眼睑跟着收窄，抬头时重新睁开 | 听到持续人声后先抬眼，再侧头、点头和前倾。突然接话时允许点头收完 |
| [停顿与眨眼](https://tenor.com/view/neuro-sama-ai-vtuber-think-blink-gif-332048164178219998) | 目光会停住，再换方向 | 句尾短暂看向侧下方。开口时视线先回到观众，头部和肩膀依次跟上 |
| [转头和表情变化](https://tenor.com/view/neuro-sama-ai-ai-vtuber-vtuber-anime-gif-17187356427997089875) | 转头、换表情和发梢摆动有时间差 | 音量突然上升时才强调重音，持续长音只触发一次。开心时短暂笑眯眼，惊讶时后仰，难过时垂眼 |

小模型只需提供声音或音量。`emotion` 可以省略，连续发送同一情绪会维持表情。浏览器版和 Python 版共用 `src/yumi_voice_stage/poses.json`，其中 `hold` 是最短保持秒数，`lookX` 和 `lookY` 控制视线，`turn`、`pitch`、`tilt` 控制转头、俯仰和侧倾。新一轮对话可以随时打断姿势。

## 安装 Python 包

需要 Python 3.11 或以上。发行包名是 `yumi-voice-stage`，导入名是 `yumi_voice_stage`。安装包含前端的 wheel 后，启动舞台无需 Node.js。从 [GitHub Releases](https://github.com/Bines-Life/live2d-VolumeBased/releases/latest) 下载 wheel，在下载目录运行以下命令。请把示例文件名中的版本号换成下载的版本。

```sh
python -m pip install ./yumi_voice_stage-0.1.0-py3-none-any.whl
yumi serve
```

从 Git 源码安装时，在项目根目录运行以下命令。只用动作计算或连接已有舞台时，可以跳过两条 npm 命令。构建页面需要 Node.js 22.12 或以上，模型已随仓库提供，构建时无需 Core。

```sh
npm ci
npm run build:python
python -m pip install -e .
```

### 直接计算动作

已有渲染器时，可以在 Python 中逐帧计算 21 个 Cubism 参数。这个用法无需舞台服务、浏览器、模型或网络。

```python
from yumi_voice_stage import MotionDriver, rms_db, smooth_level

actor = MotionDriver()
level = 0.0
for samples in ([0.0, 0.0], [0.2, -0.2], [0.0, 0.0]):
    level = smooth_level(level, rms_db(samples), elapsed_ms=20, speech=True)
    params = actor.update(0.020, volume=level, emotion="happy", listen=0.3)
    print(params["ParamMouthOpenY"], params["ParamAngleY"])
```

`rms_db` 接收归一化浮点样本。两路音频分别保留上一次的 `level`，平滑时间用毫秒。听到的声音使用默认包络，自己的语音用 `speech=True`，让口型在音节之间更快闭合。已算好音量时可以直接传给 `update`。每个角色复用一个 `MotionDriver`，`update` 的第一项是本帧经过的秒数。只听时传 `volume=0`。返回值可在模型物理计算前写入渲染器。

## 本机启动

仓库和 Python 安装包已包含 Yumi 模型、4096 贴图、17 个造型与表情预设、2 段动作。无需下载原始压缩包或安装 7-Zip。请使用支持 WebGL 的浏览器，并阅读 [Live2D Cubism SDK for Web 的使用条款](https://www.live2d.com/zh-CHS/sdk/download/web/)。

首次运行 `yumi serve` 时，程序从 Live2D 官网获取 Cubism Core，校验 SHA-256 后保存到 `~/.cache/yumi-voice-stage/live2dcubismcore.min.js`。后续启动可离线运行。离线安装也可以先把相同版本的官方文件放到缓存位置。若有自备资源，可用 `yumi serve --assets ./public` 或环境变量 `YUMI_ASSETS_DIR` 指定包含 `models/yumi/` 的目录，目录下的 `live2dcubismcore.min.js` 优先使用。

打开 [本机舞台](http://127.0.0.1:5173/)。服务仅监听本机。修改端口可在各子命令后加 `--port 4173`，或统一设置 `YUMI_PORT`。所有 `yumi` 命令也可用 `python -m yumi_voice_stage` 运行。

**可选，重新导入原始模型**。在源码仓库执行过 `npm ci` 后，把 `yumi.rar` 或解压出的 `yumi/` 放在根目录，运行 `npm run import:assets`。脚本用 7-Zip 解压压缩包，将 8192 贴图缩至 4096，把原始 `*.exp3.json` 和 `*.motion3.json` 汇总到 `yumi.actions.json`，不修改原文件，也不复制 VTube Studio 私人配置。如果本地没有 Core，脚本会从 Live2D 官方托管地址获取并校验文件。离线使用时可以预先放好 `public/live2dcubismcore.min.js`。

点 **试听示例** 即可用六秒合成测试音观察口型。把自己的语音文件拖进页面可以替换示例。再点 **麦克风** 或 **系统声音** 观察倾听动作。共享时需要勾选共享音频，可用的音源取决于浏览器与操作系统。使用耳机能减少 AI 自己的语音被麦克风拾取。

## 模型控制 API

打开舞台右上角的 **模型控制**，在造型、变换、参数和部件四页实时调整角色。参数和部件支持搜索中文名、分组和 ID。用 **已接管** 查看手动控制项，点单项旁边的回转箭头交还控制。**API 指令** 可以复制当前设置的 JSON，也能直接编辑试用。导出的整套设置包含 `reset: true`，只想改一项时发送对应字段即可。

页面内可直接调用 `window.yumi.model()`、`window.yumi.state()` 和 `window.yumi.control({...})`。要从 Python 或其他本机程序访问，请先点 **AI 接入 → 开启 AI 接收**。默认基址是 `http://127.0.0.1:5173`。

| HTTP | Python | 用途 |
| --- | --- | --- |
| `GET /api/model` | `model()` | 查询真实模型的参数、部件、预设、动作和变换范围 |
| `GET /api/state` | `state()` | 读取最近一帧的实际参数、部件透明度、变换、表情、动作进度与接管目标 |
| `POST /api/control` | `control(**fields)` | 以 JSON 一次修改多个字段，整条通过校验才生效 |

```python
from yumi_voice_stage import control, model, state

print(model()["parameters"]["ParamAngleX"])  # 中文名、分组、min、max、default、source
control(
    transform={"x": 0.12, "y": 0.04, "scale": 0.9, "rotation": 8},
    expressions={"短发1": True, "星星眼": True, "漂浮小狗": True},
    motion="wave",
    emotion="happy",
    transitionMs=350,
)
print(state()["overrides"])
```

在其他时间可以单独控制左眼、固定头部角度或隐藏帽子。下面每行都是一条独立指令。

```python
control(parameters={"ParamEyeOpenL": 0, "ParamAngleX": 12}, parts={"hat": 0})
control(parameters={"ParamEyeOpenL": None}, transitionMs=160)  # 只恢复自动眨眼
control(motion={"name": "tear", "speed": 1.2, "loop": True})
control(motion=None, expressions=None)  # 停止动作并卸下所有预设
control(reset=True, transitionMs=300)  # 恢复全部模型控制，保留音源
```

### 字段和优先级

| 字段 | 取值与行为 |
| --- | --- |
| `transform` | `x`、`y` 为相对默认位置的舞台宽高比例，范围 −1 到 1，向右、向下为正。缩放 `scale` 取 0.1 到 4，默认 1。顺时针旋转 `rotation` 取 −360 到 360 度，不透明度 `opacity` 取 0 到 1。布尔值 `flipX`、`flipY` 控制镜像 |
| `expressions` | 以预设名为键，传布尔值或 0 到 1 的强度。短发 1 和短发 2 自动切换，星星眼、爱心眼和蚊香眼互斥。不同组可以叠加 |
| `motion` | 动作名，或带 `name`、`loop` 和 `speed` 的对象。默认播放一次，速度 0.1 到 4 倍。新动作替换上一段，传 `null` 停止。Yumi 的 `wave` 挥手 4.5 秒，`tear` 流泪 5 秒 |
| `parameters` | 以参数 ID 为键，取值见 `model()["parameters"]`。可接管头身、眼眉、嘴型、脸颊、衣服、头发、手指等。手动值一直生效，单个值传 `null` 交还该项 |
| `parts` | 以部件 ID 为键，0 隐藏，1 显示，中间值半透明。部件仍受父级和当前造型影响，单项传 `null` 恢复 |
| `transitionMs` | 变换数值、预设、参数和部件的平滑过渡时间，0 到 10000 毫秒，省略时立即设置。镜像是开关，原生动作按曲线播放 |
| `intensity`、`emotion`、`listen`、`volume` | 自动动作幅度取 0 到 2，其他三个字段沿用 `/api/drive`。只有显式传音量才会接管对应音源 |
| `reset` | `true` 先恢复默认变换、动作幅度、自然表情并释放模型接管，再应用同一条指令中的其他字段。也可只给某一组传 `null`，例如 `{"parts":null}` |

可用项目取决于本地资源。这套 Yumi 提供 131 个参数、62 个部件、17 个预设和 2 段动作。未准备动作目录时仍可控制变换、原始参数和部件。用 `model()["expressions"]` 和 `model()["motions"]` 查看实际可用项。

模型按原生动作、自动听说和眨眼、造型预设、手动参数的顺序叠加。手动接管 `ParamMouthOpenY` 会覆盖音量口型。物理输入在模拟前应用，物理输出在模拟后应用。接管状态持续到主动释放、重置或刷新页面，断开连接后也能在面板恢复。停止 AI 音频用 `/api/drive` 的 `{"stop":true}`，重置模型用 `/api/control` 的 `{"reset":true}`。

控制请求的 `Content-Type` 为 `application/json`，最大 32 KiB。HTTP 200 表示舞台已接受请求，渲染值在后续帧更新。未知字段、冲突预设或越界值返回 400，未开启接收返回 409，舞台 3 秒内未响应返回 504。命令行支持 `yumi model`、`yumi state`、`yumi control '{"motion":"wave"}'`、`yumi control -`（读取标准输入）和 `yumi reset`。完整示例见 [examples/model_controls.py](examples/model_controls.py)。

## 接到语音助手

在页面右上角选择 **AI 接入 → 开启 AI 接收**。这会启用本机通信和浏览器音频播放。当前项目负责音频传输、播放与动画，语音识别、对话模型及 TTS 由你自己的程序提供。

### 已有语音文件

在第二个终端运行以下命令。原来的 [Python 示例](examples/yumi.py) 也保留了旧参数。

```sh
yumi demo
yumi listen user.wav
yumi speak reply.wav
yumi drive --listen 0.2 --volume 0.8 --emotion happy
yumi stop
```

`demo` 用音量指令模拟一轮无声对话。`listen` 静默分析用户语音，`speak` 播放回复并驱动口型。也可直接在 Python 代码中调用。

```python
from yumi_voice_stage import drive, listen, speak

# 在收到用户语音和生成回复时分别调用
listen(user_audio_bytes)
drive(emotion="happy")
speak(tts_audio_bytes)
```

如果要同时连接多个端口，可以分别创建 `YumiClient(port=5173)` 和 `YumiClient(port=4173)`。从 `yumi_voice_stage` 导入 `YumiClient` 后，在实例上调用同名方法。HTTP 请求被拒绝时会抛出 `YumiError`。

| HTTP POST 地址 | 请求体 | 用途 |
| --- | --- | --- |
| `/api/listen` | 完整音频文件字节 | AI 听到的声音，只分析，不返听 |
| `/api/speak` | 完整音频文件字节 | AI 合成的声音，播放并分析 |
| `/api/drive` | JSON 对象 | 音量、情绪或停止指令 |

基址是 `http://127.0.0.1:5173`。音频请求设置 `Content-Type: audio/wav` 等 `audio/*` 类型或 `application/octet-stream`，上限 16 MiB。传文件内容，避免传文件路径、Base64 或 multipart。浏览器需能解码该格式。HTTP 202 表示已转交页面，409 表示页面未开启接收。

### 实时收发

连接 `ws://127.0.0.1:5173/api/audio`。本机客户端可以直接发送 AI 的语音。需要浏览器提供输入时，再勾选 **允许本机 AI 读取麦克风或共享音频** 并选择一个实时音源。项目不会将收到的文件或 AI 输出混入这条转发线路。

- 双向都是 **16 kHz 单声道有符号 PCM16 小端**，二进制帧不含 WAV 文件头。
- 页面每次发送 512 个样本，即 1024 字节、32 毫秒。接收每帧 2 到 16384 字节，必须为偶数，推荐每 20 到 40 毫秒发送一次。
- 按实际播放速度发送。播放端预缓冲约 60 毫秒，队列超过 3 秒或 512 帧会丢弃新增帧。长句可用文件接口。
- 仅接受本机程序的 WebSocket 客户端，连接时不带 `Origin`。同一时刻保留最新的一个接收页面和一个语音客户端。接口没有本机进程鉴权，开启转发后，本机其他程序也能连接，使用后请关闭接收。

```sh
yumi stream reply-16k-mono.wav
```

在自己的程序中，可以从同一个连接读取用户语音并推送 TTS。持续对话时用独立的接收循环和发送循环。

```python
from yumi_voice_stage import audio_socket

with audio_socket() as audio:
    mic_frame = audio.recv()      # 交给语音识别，没开启转发时会等待
    audio.send(tts_pcm_frame)     # 发送 TTS 输出，不要把 mic_frame 原样发回
```

### 只想控制一个数值

如果你的程序已经播放语音，可以发送音量以避免重复播放。向 `/api/drive` 发送 `application/json`，只填写变化的字段。

```json
{"listen": 0.2, "volume": 0.8, "emotion": "happy"}
```

- `listen` 表示听到的音量，`volume` 表示说话的音量，范围均为 0 到 1。建议每秒更新 10 到 30 次。停发 350 毫秒后自动衰减，发送 0 则立即归零。
- `emotion` 可选 `neutral`、`happy`、`sad`、`surprised`。只发情绪不会打断音频。
- 同一通道中新音源会替换旧音源。已经用浏览器采集时无需再发 `listen`，已经发 TTS 时无需再发 `volume`。两种指令分别会接管相应通道。
- `{"stop":true}` 清空 AI 控制的两路音源并恢复自然表情，保留用户手动开启的本地音源。停止流式回复时还要停止发送新帧。

## 调节与验证

两路分别计算 RMS 和 dBFS，使用独立的包络、共享的灵敏度设置。说话时张嘴太小可提高输入增益，环境噪声触发动作时可提高静音门限。平滑时间越长，声音消失后回落越慢。动作幅度调到 0 仍保留口型。播放器静音或调低音量不影响口型。

Yumi 的默认 LipSync 组为空。这里直接写入 `ParamMouthOpenY`、`ParamJawOpen` 等参数，在模型物理计算前更新头身姿态。口型按音量开合，不区分具体音素。动作驱动以 120 Hz 更新，浏览器按模型指定的 60 Hz 计算物理，在显示帧之间插值。可在浏览器控制台用 `window.yumi.state()` 查看两路强度、是否正在预览、视线、眼睑开度、头身角度和实际前倾值。

## 开发与打包

```sh
uv venv --python 3.12
uv pip install -e '.[dev]'
source .venv/bin/activate
ruff check src tests examples
mypy src/yumi_voice_stage
pytest -q

npm ci
npm test
npm run build:python
uv build --out-dir python-dist
```

`npm run build:python` 编译浏览器页面到 `src/yumi_voice_stage/web/`，只复制指定的公共文件。改动前端后重新运行这一步，再构建 wheel 与源码包。Python 产物放在 `python-dist/`，避免被 Vite 清空。Python 测试使用临时目录和本机端口，不需要真实模型。

开发前端时仍可使用原有的 Vite 服务。首次运行会自动下载并校验 Core，启动前请关闭占用相同端口的服务。

```sh
npm run dev
npm run build
npx playwright install chromium
npm run test:e2e
npm run preview
```

端到端测试使用合成音轨和真实 Yumi 模型，不调用真实麦克风或屏幕共享。预览服务使用端口 4173，可设置环境变量 `YUMI_PORT=4173` 供示例连接。Python 舞台和 Vite 开发、预览服务提供相同的 AI 接口。可用 `yumi serve --web-dir dist --assets public` 载入已有的 Vite 构建。单独托管 `dist/` 只能使用页面的本地功能。

## 发布

首次发布由主分支 CI 完成。后续发版前同步提高 `package.json` 的 `version` 和 `src/yumi_voice_stage/__init__.py` 的 `__version__`，采用三段数字版本号。推送或合并到 `main` 后，测试和打包全部通过时，工作流会为该提交创建 `v<版本号>` 标签和 GitHub Release，附上 wheel 与源码包。已有标签会跳过，普通提交、PR 和手动运行 CI 不会重复发布。
