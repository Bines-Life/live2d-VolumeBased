import './style.css'
import { demoSamples } from './audio'
import { connectBridge, type AudioMessage, type BridgeConnection, type BridgeState, type DriveCommand } from './bridge'
import { Channel } from './channel'
import { inspector } from './inspector'
import type { Emotion } from './motion'
import { conversationPreview } from './preview'
import { button, configureStage, el, input, playerView, slider, updateMeter } from './view'
import type { createStage } from './stage'

const listen = new Channel('listen')
const speak = new Channel('speak')
const player = playerView(demoSamples(8000))
let stage: Awaited<ReturnType<typeof createStage>> | undefined
let refreshZoom: ReturnType<typeof configureStage> | undefined
let refreshInspector: ReturnType<typeof inspector> | undefined
let emotion: Emotion = 'neutral'
let intensity = 1
let fileName = ''
let alertTimer: ReturnType<typeof setTimeout>
function notify(error: unknown) {
  const notice = el('notice')
  notice.textContent = error instanceof Error ? error.message : String(error)
  notice.hidden = false
  clearTimeout(alertTimer)
  alertTimer = setTimeout(() => { notice.hidden = true }, 4600)
}
listen.audio.onError = speak.audio.onError = notify

const emotions = document.querySelectorAll<HTMLButtonElement>('[data-emotion]')
const preview = button('preview')
const endPreview = button('endPreview')
let previewStart: number | undefined
preview.onclick = () => {
  previewStart = previewStart === undefined ? performance.now() : undefined
  if (previewStart !== undefined) el('stage').scrollIntoView({ block: 'nearest' })
}
endPreview.onclick = () => { previewStart = undefined }
function setEmotion(value: Emotion) {
  previewStart = undefined
  emotion = value
}
emotions.forEach(item => { item.onclick = () => setEmotion(item.dataset.emotion as Emotion) })

const setIntensity = slider('intensity', v => { intensity = v / 100 }, '%')
const settings = [
  slider('gain', v => { listen.audio.gain = speak.audio.gain = v }, ' dB'),
  slider('threshold', v => { listen.audio.threshold = speak.audio.threshold = v }, ' dBFS'),
  slider('smoothing', v => { listen.audio.smoothing = speak.audio.smoothing = v }, ' ms'),
  setIntensity,
]
button('reset').onclick = () => settings.forEach(reset => reset())
const setVolume = slider('volume', value => { speak.audio.volume = value / 100 })
let previous = '75'
button('mute').onclick = () => {
  if (speak.audio.volume) {
    previous = input('volume').value
    setVolume('0')
  } else setVolume(previous)
}

// Changing the input never cancels TTS. Changing the output never starts a mic.
button('mic').onclick = () => listen.select().microphone().catch(notify)
button('share').onclick = () => listen.select().share().catch(notify)
button('inputStop').onclick = () => listen.stop()
button('file').onclick = () => input('choose').click()
function playFile(file?: File) {
  if (!file) return
  fileName = file.name
  void speak.select().play(file).catch(notify)
}
input('choose').onchange = () => {
  playFile(input('choose').files?.[0])
  input('choose').value = ''
}
window.ondragover = event => event.preventDefault()
window.ondrop = event => {
  event.preventDefault()
  playFile(event.dataTransfer?.files[0])
}
button('demo').onclick = () => speak.select().demo().catch(notify)
button('play').onclick = () => {
  const { status, kind } = speak.sample()
  if (status === 'playing') speak.audio.pause()
  else if (status === 'idle' || kind === 'pcm') void speak.select().demo().catch(notify)
  else void speak.audio.resume().catch(notify)
}
button('stop').onclick = () => speak.stop()
input('seek').oninput = () => {
  const seconds = input('seek').valueAsNumber
  const { status, kind } = speak.sample()
  if (status === 'idle' || kind === 'pcm') {
    void speak.select().demo().then(() => speak.audio.seek(seconds)).catch(notify)
  } else speak.audio.seek(seconds)
}
window.onkeydown = event => {
  if (event.code === 'Space' && event.target === document.body && !event.repeat) {
    event.preventDefault()
    button('play').click()
  }
}

function receive(message: DriveCommand | AudioMessage) {
  previewStart = undefined
  if ('channel' in message) {
    if (message.channel === 'pcm') {
      speak.select(true).pushPcm(message.pcm)
      return
    }
    const target = message.channel === 'speak' ? speak : listen
    void target.select(true).play(message.audio).catch(notify)
  } else if (message.stop) {
    listen.stop(true)
    speak.stop(true)
    setEmotion('neutral')
  } else {
    if (message.listen !== undefined) listen.drive(message.listen)
    if (message.volume !== undefined) speak.drive(message.volume)
    if (message.emotion) setEmotion(message.emotion)
  }
}

let connection: BridgeConnection | undefined
const forward = input('forward')
const dialog = el<HTMLDialogElement>('connection')
button('ai').onclick = () => dialog.showModal()
button('help').onclick = () => el<HTMLDialogElement>('instructions').showModal()
document.querySelectorAll<HTMLButtonElement>('.close').forEach(b => {
  b.onclick = () => b.closest('dialog')?.close()
})
el('driveExample').textContent = 'POST ' + location.origin + '/api/drive\n{"listen":0.3,"volume":0.8,"emotion":"happy"}'
el('speakExample').textContent = 'POST ' + location.origin + '/api/speak\nContent-Type: audio/wav'
const socketUrl = new URL('/api/audio', location.href)
socketUrl.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
el('inputExample').textContent = socketUrl.href + ' · PCM16LE / 16 kHz / 单声道。本机程序可在这里推送流式语音，勾选后还可读取实时输入。'

function connectionState(state: BridgeState) {
  const connected = state === 'connected'
  button('ai').setAttribute('aria-pressed', String(connected))
  button('ai').querySelector('span')!.textContent = connected ? 'AI 接收中' : 'AI 接入'
  button('connect').textContent = connected ? '关闭 AI 接收' : state === 'connecting' ? '连接中…' : '开启 AI 接收'
  button('connect').disabled = state === 'connecting'
  forward.disabled = !connected
  if (state === 'disconnected') {
    forward.checked = false
    void listen.audio.setInputSink(null)
    listen.stop(true)
    speak.stop(true)
    connection = undefined
  }
}
button('connect').onclick = () => {
  if (connection) {
    connection.close()
    dialog.close()
    return
  }
  void speak.audio.unlock().catch(notify)
  void listen.audio.unlock().catch(notify)
  connection = connectBridge(receive, connectionState, (op, input) => {
    if (!stage) throw new Error('模型尚未就绪')
    if (op === 'model') return stage.controls.model
    if (op === 'state') return stageState()
    if (op === 'control') return control(input)
    throw new Error('未知请求')
  })
}
forward.onchange = async () => {
  try {
    await listen.audio.setInputSink(forward.checked && connection ? connection.sendInput : null)
  } catch (error) {
    forward.checked = false
    dialog.close()
    notify(error)
  }
}

let lastFrame = performance.now()
let lastUi = 0
const state = { listen: 0, speak: 0, emotion: 'neutral' as Emotion, preview: false }
function control(patch: unknown) {
  if (!stage?.ready) throw new Error('模型尚未就绪')
  const command = stage.controls.apply(patch)
  previewStart = undefined
  if (command.reset) {
    setEmotion('neutral')
    setIntensity('100')
  }
  if (command.intensity !== undefined) {
    setIntensity(String(command.intensity * 100))
    intensity = command.intensity
  }
  if (command.emotion) setEmotion(command.emotion)
  if (command.listen !== undefined) listen.drive(command.listen)
  if (command.volume !== undefined) speak.drive(command.volume)
  return { ok: true }
}
function stageState() {
  return { ...state, intensity, ready: !!stage?.ready, ...stage?.pose, ...stage?.state() }
}
Object.assign(window, {
  yumi: { state: stageState, model: () => structuredClone(stage?.controls.model), control },
})
function render(now: number) {
  const incoming = listen.sample()
  const outgoing = speak.sample()
  // Keep preview levels out of the real channels, including the PCM input sink.
  const busy = incoming.direct || outgoing.direct || incoming.status === 'playing' ||
    outgoing.status === 'playing' || incoming.status === 'loading' || outgoing.status === 'loading'
  const cue = previewStart === undefined || busy ? undefined : conversationPreview((now - previewStart) / 1000)
  if (!cue) previewStart = undefined
  state.preview = !!cue
  state.listen = cue?.listen ?? incoming.level
  state.speak = cue?.speak ?? outgoing.level
  const current = cue?.emotion ?? emotion
  if (state.emotion !== current) {
    state.emotion = current
    emotions.forEach(item => item.setAttribute('aria-pressed', String(item.dataset.emotion === current)))
  }
  stage?.draw(Math.min(100, Math.max(1, now - lastFrame)), state.listen, state.speak, current, intensity)
  lastFrame = now
  if (now - lastUi > 40) {
    lastUi = now
    refreshZoom?.()
    refreshInspector?.()
    preview.disabled = !stage?.ready || busy
    if (stage) {
      el('loading').hidden = stage.ready
      button('modelToggle').disabled = !stage.ready
      el('modelPanel').inert = !stage.ready
    }
    preview.title = busy ? '请先暂停播放或停止输入' : cue ? '停止预览' : '静音演示一轮对话'
    preview.setAttribute('aria-pressed', String(state.preview))
    endPreview.hidden = !cue
    forward.checked = listen.audio.inputSinkEnabled
    const live = incoming.kind === 'mic' || incoming.kind === 'share'
    const hearing = incoming.status === 'playing' || incoming.direct
    const talking = outgoing.status === 'playing' || outgoing.direct
    const label = talking ? (hearing ? '边听边说' : '说话中') : hearing ? '倾听中' : '待机中'
    const status = cue ? '预览 · ' + cue.label : forward.checked && live && hearing ? label + ' · 转发中' : label
    if (el('status').textContent !== status) el('status').textContent = status
    for (const name of ['mic', 'share']) button(name).setAttribute('aria-pressed', String(incoming.kind === name))
    button('inputStop').disabled = !hearing && incoming.status !== 'loading'
    updateMeter('meter', 'decibels', cue ? { ...incoming, direct: true, level: cue.listen } : incoming)
    updateMeter('outputMeter', 'outputDb', cue ? { ...outgoing, direct: true, level: cue.speak } : outgoing)
    let track = '示例音频'
    if (outgoing.direct) track = 'AI 音量指令'
    if (outgoing.kind === 'pcm' && talking) track = 'AI 流式语音'
    if (outgoing.kind === 'file') track = outgoing.remote ? 'AI 合成语音' : fileName
    if (el('trackName').textContent !== track) el('trackName').textContent = track
    player(outgoing, speak.audio.samplesForWaveform)
  }
  requestAnimationFrame(render)
}
requestAnimationFrame(render)

async function load() {
  try {
    const { createStage } = await import('./stage')
    const canvas = el<HTMLCanvasElement>('avatar')
    canvas.addEventListener('webglcontextlost', () => {
      el('loading').textContent = '正在恢复 WebGL 画面，若长时间未恢复请刷新页面'
    })
    stage = await createStage(canvas)
    refreshZoom = configureStage(stage)
    refreshInspector = inspector(stage, control, () => ({ emotion, intensity }))
  } catch (error) {
    console.error(error)
    el('loading').textContent = 'Yumi 加载失败，请检查 WebGL 和模型资源后刷新。'
  }
}
void load()
window.addEventListener('pagehide', event => {
  connection?.close()
  void listen.audio.dispose()
  void speak.audio.dispose()
  if (!event.persisted) stage?.destroy()
})
