# Yumi Studio

用 AI 听到的声音和说出的语音驱动 Live2D。两路声音可以同时存在，只有 AI 自己的声音会让 Yumi 张嘴。小模型可以只选一个情绪，也可以完全不输出动作指令。

| 通道 | 声音从哪里来 | Yumi 的反应 |
| --- | --- | --- |
| 听 | 麦克风、共享的标签页或系统声音、语音助手已有的输入音频 | 抬眼、侧头、点头、轻微前倾，保持闭嘴 |
| 说 | TTS 文件、实时 PCM、手动导入的音频 | 播放声音，跟随音量张嘴、抬眉、带动头和身体 |
| 静音 | 没有信号或低于门限 | 回到待机，保留眨眼、呼吸和模型物理效果 |

## 本机启动

需要 Node.js 22.12 以上、支持 WebGL 的浏览器和你有权使用的 Yumi 模型。推荐使用桌面版 Chrome 或 Edge。

1. 把 `yumi.rar` 放在项目根目录，首次启动会调用 7-Zip 解压所需的五个文件。也可自行解压，确保存在 `yumi/yumi.model3.json`。
2. 阅读 [Live2D Cubism SDK for Web 的使用条款](https://www.live2d.com/zh-CHS/sdk/download/web/)。首次启动会从 Live2D 官方托管地址获取 Web Core 并校验文件。离线时可以预先放好 `public/live2dcubismcore.min.js`。
3. 在项目目录运行下面的命令，打开 [本机舞台](http://127.0.0.1:5173/)。

```sh
npm ci
npm run dev
```

点 **试听示例** 即可用六秒合成测试音观察口型。把自己的语音文件拖进页面可以替换示例。再点 **麦克风** 或 **系统声音** 观察倾听动作。共享时需要勾选共享音频，可用的音源取决于浏览器与操作系统。使用耳机能减少 AI 自己的语音被麦克风拾取。

原始压缩包、模型、Core 和构建产物都保留在本机。启动脚本只复制渲染依赖，将原始 8192 贴图缩至 4096 以节省显存，不会修改原文件。若要更换本地文件，先更新 `yumi/` 下的源文件再运行 `npm run prepare:assets`。

## 接到语音助手

在页面右上角选择 **AI 接入 → 开启 AI 接收**。这会启用本机通信和浏览器音频播放。当前项目负责音频传输、播放与动画，语音识别、对话模型及 TTS 由你自己的程序提供。

### 已有语音文件

[Python 示例](examples/yumi.py) 可直接导入或运行。前三种方式仅用 Python 标准库。

```sh
python examples/yumi.py
python examples/yumi.py --listen user.wav
python examples/yumi.py reply.wav
```

第一条用音量指令模拟一轮对话，无声音。第二条让 Yumi 静默分析用户语音。第三条播放回复并驱动口型。也可在 Python 代码里调用以下函数。

```python
from examples.yumi import drive, listen, speak

# 在收到用户语音和生成回复时分别调用
listen(user_audio_bytes)
drive(emotion="happy")
speak(tts_audio_bytes)
```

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
python -m pip install "websockets>=15"
python examples/yumi.py --stream reply-16k-mono.wav
```

在自己的程序中，可以从同一个连接读取用户语音并推送 TTS。持续对话时用独立的接收循环和发送循环。

```python
from examples.yumi import audio_socket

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

Yumi 的默认 LipSync 组为空。这里直接写入 `ParamMouthOpenY`、`ParamJawOpen` 等参数，在模型物理计算前更新头身姿态。口型按音量开合，不区分具体音素。可在浏览器控制台用 `window.yumi.state()` 查看两路强度及实际模型参数。

```sh
npm test
npm run build
npx playwright install chromium
npm run test:e2e
npm run preview
```

端到端测试使用合成音轨和真实 Yumi 模型，不调用真实麦克风或屏幕共享。预览服务使用端口 4173，可设置环境变量 `YUMI_PORT=4173` 供示例连接。AI 接口由 Vite 的开发和预览服务提供，单独托管 `dist/` 只能使用页面的本地功能。
