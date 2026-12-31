import { validPcmSize } from './bridge'
import { rmsDb, smoothLevel } from './envelope'

export type AudioKind = 'none' | 'mic' | 'share' | 'file' | 'demo' | 'pcm'
export type AudioStatus = 'idle' | 'loading' | 'playing' | 'paused' | 'ended'
type InputSink = (pcm: ArrayBuffer) => void
const pcmRate = 16000

// Speech-like bursts with varying loudness and clear pauses, generated entirely offline.
export function demoSamples(rate: number): Float32Array {
  const samples = new Float32Array(rate * 6)
  for (const [start, duration, strength] of [
    [0.1, 0.28, 0.14], [0.42, 0.39, 0.38], [0.88, 0.21, 0.19], [1.12, 0.45, 0.48],
    [2.1, 0.55, 0.09], [2.7, 0.32, 0.17], [3.08, 0.55, 0.31],
    [4.1, 0.22, 0.41], [4.38, 0.26, 0.3], [4.7, 0.35, 0.52], [5.1, 0.56, 0.2],
  ] as const) {
    for (let i = 0; i < duration * rate; i++) {
      const t = i / rate
      const phase = 2 * Math.PI * (158 - 16 * t) * t
      const shape = Math.sin(Math.PI * t / duration) ** 2
      samples[Math.round(start * rate) + i] = strength * shape *
        (Math.sin(phase) + 0.35 * Math.sin(3 * phase) + 0.14 * Math.sin(7 * phase))
    }
  }
  return samples
}

async function capture(kind: 'mic' | 'share', signal: AbortSignal) {
  const devices = navigator.mediaDevices
  const share = kind === 'share'
  if (!(share ? devices?.getDisplayMedia : devices?.getUserMedia)) {
    throw new Error('当前浏览器无法采集音频，请用支持该功能的浏览器访问 localhost 或 HTTPS。')
  }
  let stream: MediaStream
  try {
    stream = share
      ? await devices.getDisplayMedia({ video: true, audio: true })
      : await devices.getUserMedia({ audio: { autoGainControl: false } })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'NotAllowedError') {
      throw new Error(share ? '未授权共享，请选择音源并勾选共享音频。' : '未允许使用麦克风，请检查浏览器权限。')
    }
    throw new Error(share ? '无法开始共享音频。' : '无法打开麦克风，请检查输入设备。')
  }
  // A permission dialog may resolve after a different source has already taken over.
  const release = () => stream.getTracks().forEach(track => track.stop())
  if (signal.aborted) release()
  else {
    signal.addEventListener('abort', release, { once: true })
    stream.getVideoTracks().forEach(track => track.stop())
  }
  return stream
}

export class AudioEngine {
  constructor(private readonly mode: 'speak' | 'listen' = 'speak') {}

  gain = 0
  threshold = -50
  smoothing = 120
  onError?: (error: Error) => void

  private kind: AudioKind = 'none'
  private status: AudioStatus = 'idle'
  private request: AbortController | null = null
  private context: AudioContext | null = null
  private analyser: AnalyserNode | null = null
  private input: MediaStreamAudioSourceNode | null = null
  private sink: InputSink | null = null
  private pcmModule: Promise<void> | null = null
  private pcmNode: AudioWorkletNode | null = null
  private sinkVersion = 0
  private output: GainNode | null = null
  private clip: AudioBuffer | null = null
  private player: AudioBufferSourceNode | null = null
  private queue = new Set<AudioBufferSourceNode>()
  private queuedUntil = 0
  private lastOverflow = -Infinity
  private offset = 0
  private startedAt = 0
  private outputVolume = 0.75
  private samples = new Float32Array(1024)
  private lastSample = 0
  private level = 0

  get samplesForWaveform(): Float32Array | undefined { return this.clip?.getChannelData(0) }
  get inputSinkEnabled() { return this.sink !== null }

  get volume() { return this.outputVolume }
  set volume(value: number) {
    if (!Number.isFinite(value)) return
    this.outputVolume = Math.min(1, Math.max(0, value))
    this.output?.gain.setTargetAtTime(this.outputVolume, this.output.context.currentTime, 0.01)
  }

  private ensureContext() {
    if (typeof AudioContext === 'undefined') throw new Error('当前浏览器不支持 Web Audio。')
    const options = this.mode === 'listen' ? { sampleRate: pcmRate } : undefined
    return this.context ??= new AudioContext(options)
  }

  /** Forward only explicitly enabled live input, never files or generated audio. */
  setInputSink(sink: InputSink | null): Promise<void> {
    this.sink = this.mode === 'listen' ? sink : null
    return this.updateInputSink()
  }

  private detachInputSink() {
    this.sinkVersion++
    const node = this.pcmNode
    if (!node) return
    this.pcmNode = null
    node.port.onmessage = null
    this.input?.disconnect(node)
    node.port.postMessage('stop')
    node.port.close()
  }

  private async updateInputSink() {
    this.detachInputSink()
    const { context, input, sink, sinkVersion } = this
    if (!context || !input || !sink) return

    try {
      if (!context.audioWorklet || context.sampleRate !== pcmRate) throw new Error()
      this.pcmModule ??= context.audioWorklet.addModule('/pcm-processor.js').catch(error => {
        if (this.context === context) this.pcmModule = null
        throw error
      })
      await this.pcmModule
      if (this.sinkVersion !== sinkVersion) return
      const node = new AudioWorkletNode(context, 'pcm-16k', {
        numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit',
      })
      node.port.onmessage = event => {
        if (this.pcmNode === node) sink(event.data)
      }
      node.onprocessorerror = () => {
        if (this.pcmNode !== node) return
        this.sink = null
        this.detachInputSink()
        this.onError?.(new Error('实时音频转发已中断，请重新启用。'))
      }
      input.connect(node)
      this.pcmNode = node
    } catch {
      if (this.sinkVersion !== sinkVersion) return
      // A failed opt-in must not silently enable forwarding on the next capture.
      this.sink = null
      throw new Error('无法启用 16 kHz 实时音频转发，请在 localhost 或 HTTPS 使用支持 AudioWorklet 的浏览器。')
    }
  }

  /** Call from the user's click before accepting asynchronous speech clips. */
  async unlock() {
    const context = this.ensureContext()
    if (context.state === 'running') return
    // A browser blocking autoplay can leave resume() pending indefinitely.
    let timeout: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        context.resume(),
        new Promise<never>((_, reject) => { timeout = setTimeout(reject, 3000) }),
      ])
    } catch {
      throw new Error('无法启用音频，请点击页面后重试。')
    } finally {
      clearTimeout(timeout)
    }
  }

  microphone() { return this.start('mic', (_, signal) => capture('mic', signal)) }
  share() { return this.start('share', (_, signal) => capture('share', signal)) }
  demo() {
    return this.start('demo', async context => {
      const samples = demoSamples(context.sampleRate)
      const buffer = context.createBuffer(1, samples.length, context.sampleRate)
      buffer.getChannelData(0).set(samples)
      return buffer
    })
  }

  play(source: Blob | string) {
    return this.start('file', async (context, signal) => {
      let data: ArrayBuffer
      try {
        if (typeof source === 'string') {
          const response = await fetch(source, { signal })
          if (!response.ok) throw new Error()
          data = await response.arrayBuffer()
        } else data = await source.arrayBuffer()
      } catch {
        throw new Error('无法读取音频，请检查文件、地址或跨域设置。')
      }
      signal.throwIfAborted()
      try {
        return await context.decodeAudioData(data)
      } catch {
        throw new Error('无法解码音频，请使用浏览器支持的音频文件。')
      }
    })
  }

  /** Schedule mono PCM16LE chunks on the audio clock, independently of rendering. */
  pushPcm(pcm: ArrayBuffer): void {
    if (this.mode !== 'speak') return
    if (!validPcmSize(pcm.byteLength)) {
      this.onError?.(new Error('无效的 PCM 音频帧，请发送不超过 16 KiB 的 PCM16LE 单声道数据。'))
      return
    }
    const context = this.context
    if (!context || context.state !== 'running') {
      this.onError?.(new Error('尚未启用音频，请重新开启 AI 接收。'))
      return
    }
    if (this.kind !== 'pcm') {
      this.stop()
      this.kind = 'pcm'
    }
    const now = context.currentTime
    const start = this.queue.size && this.queuedUntil >= now ? this.queuedUntil : now + 0.06
    const length = pcm.byteLength / 2
    const end = start + length / pcmRate
    // Bound the number of nodes too, in case a sender produces very short chunks.
    if (end > now + 3 || this.queue.size >= 512) {
      if (now - this.lastOverflow >= 1) {
        this.lastOverflow = now
        this.onError?.(new Error('语音队列已满，已丢弃超出的音频帧。请按播放速度发送。'))
      }
      return
    }

    const buffer = context.createBuffer(1, length, pcmRate)
    const samples = buffer.getChannelData(0)
    const data = new DataView(pcm)
    for (let i = 0; i < length; i++) samples[i] = data.getInt16(i * 2, true) / 32768
    const player = context.createBufferSource()
    player.buffer = buffer
    player.connect(this.analyser ?? this.createAnalyser(context, true))
    player.onended = () => {
      if (!this.queue.delete(player)) return
      player.onended = null
      player.disconnect()
      if (!this.queue.size) this.status = 'ended'
    }
    player.start(start)
    this.queue.add(player)
    this.queuedUntil = end
    this.status = 'playing'
  }

  private createAnalyser(context: AudioContext, playback: boolean) {
    const analyser = this.analyser = context.createAnalyser()
    analyser.fftSize = this.samples.length
    this.lastSample = performance.now()
    if (playback && this.mode === 'speak') {
      this.output = context.createGain()
      this.output.gain.value = this.volume
      analyser.connect(this.output).connect(context.destination)
    }
    return analyser
  }

  private async start(kind: AudioKind, acquire: (ctx: AudioContext, signal: AbortSignal) => Promise<AudioBuffer | MediaStream>) {
    this.stop()
    const { signal } = this.request = new AbortController()
    this.kind = kind
    this.status = 'loading'
    try {
      const context = this.ensureContext()
      // Both resume and screen capture need the original click's user activation.
      const [, source] = await Promise.all([this.unlock(), acquire(context, signal)])
      if (signal.aborted) return
      if ('getAudioTracks' in source) {
        const track = source.getAudioTracks().find(t => t.readyState === 'live')
        if (!track) throw new Error('没有收到音轨，请选择有声音的标签页或屏幕，并勾选共享音频。')
        track.onended = () => {
          if (signal.aborted) return
          this.stop()
          if (kind === 'mic') this.onError?.(new Error('麦克风已断开。'))
        }
        this.input = context.createMediaStreamSource(source)
        this.input.connect(this.createAnalyser(context, false))
        this.status = 'playing'
        if (this.sink) await this.updateInputSink().catch(error => {
          // Forwarding failure should leave local listening available.
          if (!signal.aborted) this.onError?.(error)
        })
      } else {
        this.clip = source
        this.createAnalyser(context, true)
        this.startPlayer(0)
      }
    } catch (error) {
      if (signal.aborted) return
      this.stop()
      if (error instanceof Error && !(error instanceof DOMException)) throw error
      throw new Error('无法启动音频，请点击页面后重试。')
    }
  }

  private get position() {
    if (!this.player || !this.clip) return this.offset
    return Math.min(this.clip.duration, this.offset + this.player.context.currentTime - this.startedAt)
  }

  private stopPlayer() {
    if (!this.player) return
    this.player.onended = null
    this.player.stop()
    this.player.disconnect()
    this.player = null
  }

  private startPlayer(offset: number) {
    if (!this.clip || !this.context || !this.analyser) return
    this.stopPlayer()
    const player = this.player = this.context.createBufferSource()
    player.buffer = this.clip
    player.connect(this.analyser)
    this.offset = offset
    this.startedAt = this.context.currentTime
    player.onended = () => {
      if (this.player !== player) return
      player.disconnect()
      this.player = null
      this.status = 'ended'
      this.offset = player.buffer?.duration ?? 0
    }
    player.start(0, offset)
    this.status = 'playing'
  }

  pause() {
    if (!this.player) return
    this.offset = this.position
    this.stopPlayer()
    this.status = 'paused'
  }

  async resume() {
    const clip = this.clip
    if (!clip || this.player || !this.context) return
    await this.unlock()
    if (clip === this.clip && !this.player) this.startPlayer(this.status === 'ended' ? 0 : this.offset)
  }

  seek(seconds: number) {
    if (!this.clip || !Number.isFinite(seconds)) return
    this.offset = Math.min(this.clip.duration, Math.max(0, seconds))
    if (this.offset === this.clip.duration) {
      this.stopPlayer()
      this.status = 'ended'
    } else if (this.player) this.startPlayer(this.offset)
    else this.status = 'paused'
  }

  sample() {
    const now = performance.now()
    let db = -100
    if (this.status === 'playing' && this.analyser) {
      this.analyser.getFloatTimeDomainData(this.samples)
      db = rmsDb(this.samples)
    }
    this.level = smoothLevel(this.level, db, now - this.lastSample, this, this.mode === 'speak')
    this.lastSample = now
    return {
      level: this.level, db, kind: this.kind, status: this.status,
      position: this.position, duration: this.clip?.duration ?? 0,
    }
  }

  stop() {
    this.request?.abort()
    this.request = null
    this.stopPlayer()
    for (const player of this.queue) {
      player.onended = null
      player.stop()
      player.disconnect()
    }
    this.queue.clear()
    this.queuedUntil = 0
    this.lastOverflow = -Infinity
    this.detachInputSink()
    this.input?.disconnect()
    this.analyser?.disconnect()
    this.output?.disconnect()
    this.input = this.analyser = this.output = this.clip = null
    this.status = 'idle'
    this.kind = 'none'
    this.level = this.offset = 0
  }

  async dispose() {
    this.stop()
    this.sink = null
    this.pcmModule = null
    const context = this.context
    this.context = null
    await context?.close()
  }
}
