import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AudioEngine, demoSamples } from '../src/audio'

function captureStream(hasAudio: boolean) {
  const audio = { readyState: 'live', stop: vi.fn(), onended: null as (() => void) | null }
  const video = { stop: vi.fn() }
  const stream = {
    getTracks: () => hasAudio ? [audio, video] : [video],
    getAudioTracks: () => hasAudio ? [audio] : [],
    getVideoTracks: () => [video],
  }
  return { stream, audio, video }
}

function setup(mode: 'listen' | 'speak' = 'speak') {
  const devices = { getUserMedia: vi.fn(), getDisplayMedia: vi.fn() }
  vi.stubGlobal('navigator', { mediaDevices: devices })
  const analyser = {
    connect: vi.fn((output: unknown) => output), disconnect: vi.fn(),
    getFloatTimeDomainData: (samples: Float32Array) => samples.fill(0.1),
  }
  const gain = { value: 0, setTargetAtTime: vi.fn() }
  const waveform = Float32Array.of(0.25, -0.1)
  const makePlayer = (context: { currentTime: number }) => ({
    context, connect: vi.fn(), disconnect: vi.fn(), start: vi.fn(), stop: vi.fn(),
    onended: null as (() => void) | null,
  })
  const players: ReturnType<typeof makePlayer>[] = []
  const context = {
    state: 'running', currentTime: 0, destination: {}, sampleRate: 16000,
    audioWorklet: { addModule: vi.fn().mockResolvedValue(undefined) },
    createAnalyser: () => analyser,
    createMediaStreamSource: () => ({ connect: vi.fn(), disconnect: vi.fn() }),
    createGain: () => ({ context, gain, connect: vi.fn(), disconnect: vi.fn() }),
    createBuffer: vi.fn((_channels: number, length: number, _rate: number) => {
      const samples = new Float32Array(length)
      return { getChannelData: () => samples }
    }),
    createBufferSource() {
      const player = makePlayer(context)
      players.push(player)
      return player
    },
    decodeAudioData: vi.fn().mockResolvedValue({ duration: 6, getChannelData: () => waveform }),
  }
  const options = vi.fn()
  vi.stubGlobal('AudioContext', class { constructor(config: AudioContextOptions) { options(config); return context } })
  const makePort = () => ({
    close: vi.fn(), postMessage: vi.fn(),
    onmessage: null as ((event: { data: ArrayBuffer }) => void) | null,
  })
  const ports: ReturnType<typeof makePort>[] = []
  const worklets: { onprocessorerror?: () => void }[] = []
  vi.stubGlobal('AudioWorkletNode', class {
    port = makePort()
    onprocessorerror?: () => void
    constructor() { ports.push(this.port); worklets.push(this) }
  })
  return { engine: new AudioEngine(mode), devices, context, analyser, gain, waveform, options, ports, worklets, players }
}

describe('AudioEngine', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('discards display video, never monitors a shared stream and stops when sharing ends', async () => {
    const { engine, devices, analyser } = setup()
    const { stream, audio, video } = captureStream(true)
    devices.getDisplayMedia.mockResolvedValue(stream)
    await engine.share()
    expect(video.stop).toHaveBeenCalled()
    expect(audio.stop).not.toHaveBeenCalled()
    expect(analyser.connect).not.toHaveBeenCalled()
    expect(engine.sample()).toMatchObject({ kind: 'share', status: 'playing' })
    audio.onended?.()
    expect(audio.stop).toHaveBeenCalled()
    expect(engine.sample()).toMatchObject({ kind: 'none', status: 'idle', level: 0 })
  })

  it('releases a screen with no audio and explains how to retry', async () => {
    const { engine, devices } = setup()
    const { stream, video } = captureStream(false)
    devices.getDisplayMedia.mockResolvedValue(stream)
    await expect(engine.share()).rejects.toThrow('勾选共享音频')
    expect(video.stop).toHaveBeenCalled()
    expect(engine.sample().status).toBe('idle')
  })

  it('immediately releases a late mic permission without affecting a newer source', async () => {
    const { engine, devices } = setup()
    const { stream, audio } = captureStream(true)
    let grant!: () => void
    devices.getUserMedia.mockReturnValue(new Promise(resolve => { grant = () => resolve(stream) }))
    const old = engine.microphone()
    await engine.play(new Blob())
    grant()
    await old
    expect(audio.stop).toHaveBeenCalled()
    expect(engine.sample()).toMatchObject({ kind: 'file', status: 'playing' })
  })

  it('measures before speaker volume and keeps position through pause, seek and replay', async () => {
    const { engine, context, gain } = setup()
    await engine.play(new Blob())
    engine.volume = 0
    expect(gain.setTargetAtTime).toHaveBeenCalledWith(0, 0, 0.01)
    vi.advanceTimersByTime(500)
    context.currentTime = 0.5
    expect(engine.sample().level).toBeCloseTo(0.75)
    engine.pause()
    context.currentTime = 5
    expect(engine.sample()).toMatchObject({ status: 'paused', position: 0.5, db: -100 })
    engine.seek(3)
    await engine.resume()
    context.currentTime = 6
    expect(engine.sample()).toMatchObject({ position: 4, duration: 6 })
    engine.seek(99)
    expect(engine.sample()).toMatchObject({ status: 'ended', position: 6 })
    await engine.resume()
    expect(engine.sample()).toMatchObject({ status: 'playing', position: 0 })
    engine.stop()
    expect(engine.sample()).toMatchObject({ status: 'idle', duration: 0, level: 0 })
  })

  it('analyses incoming files without playback or forwarding to the live input sink', async () => {
    const { engine, context, analyser, options, waveform } = setup('listen')
    await engine.setInputSink(vi.fn())
    await engine.play(new Blob())
    expect(options).toHaveBeenCalledWith({ sampleRate: 16000 })
    expect(context.audioWorklet.addModule).not.toHaveBeenCalled()
    expect(analyser.connect).not.toHaveBeenCalled()
    expect(engine.samplesForWaveform).toBe(waveform)
    expect(engine.sample().db).toBeCloseTo(-20)
    engine.stop()
    expect(engine.samplesForWaveform).toBeUndefined()
  })

  it('forwards only enabled live sources and ignores queued packets after stop and disable', async () => {
    const { engine, context, devices, ports } = setup('listen')
    devices.getUserMedia.mockResolvedValue(captureStream(true).stream)
    devices.getDisplayMedia.mockResolvedValue(captureStream(true).stream)
    const sink = vi.fn()
    const packet = { data: new ArrayBuffer(1024) }
    await engine.microphone()
    expect(ports).toHaveLength(0)
    await engine.setInputSink(sink)
    const mic = ports[0].onmessage!
    mic(packet)
    expect(sink).toHaveBeenCalledWith(packet.data)
    engine.stop()
    mic(packet)
    expect(ports[0].close).toHaveBeenCalled()
    await engine.play(new Blob())
    expect(ports).toHaveLength(1)
    await engine.share()
    expect(context.audioWorklet.addModule).toHaveBeenCalledTimes(1)
    const share = ports[1].onmessage!
    share(packet)
    const disabling = engine.setInputSink(null)
    share(packet)
    await disabling
    expect(sink).toHaveBeenCalledTimes(2)
    expect(engine.sample().status).toBe('playing')
  })

  it('does not reconnect a disabled sink when the worklet finishes loading', async () => {
    const { engine, context, devices, ports } = setup('listen')
    devices.getUserMedia.mockResolvedValue(captureStream(true).stream)
    await engine.microphone()
    let finish!: () => void
    context.audioWorklet.addModule.mockReturnValue(new Promise<void>(resolve => { finish = resolve }))
    const pending = engine.setInputSink(vi.fn())
    await engine.setInputSink(null)
    finish()
    await pending
    expect(ports).toHaveLength(0)
  })

  it('requires fresh consent after a failed opt-in', async () => {
    const { engine, context, devices, ports } = setup('listen')
    devices.getUserMedia.mockResolvedValue(captureStream(true).stream)
    devices.getDisplayMedia.mockResolvedValue(captureStream(true).stream)
    await engine.microphone()
    context.audioWorklet.addModule.mockRejectedValueOnce(new Error())
    await expect(engine.setInputSink(vi.fn())).rejects.toThrow('AudioWorklet')
    await engine.share()
    expect(ports).toHaveLength(0)
    await engine.setInputSink(vi.fn())
    expect(ports).toHaveLength(1)
  })

  it('revokes pre-authorized forwarding on module or processor errors and keeps listening locally', async () => {
    const { engine, devices, context, ports, worklets } = setup('listen')
    const sink = vi.fn()
    engine.onError = vi.fn()
    devices.getUserMedia.mockResolvedValue(captureStream(true).stream)
    await engine.setInputSink(sink)
    expect(engine.inputSinkEnabled).toBe(true)
    context.audioWorklet.addModule.mockRejectedValueOnce(new Error())
    await engine.microphone()
    expect(engine.inputSinkEnabled).toBe(false)
    expect(engine.sample().status).toBe('playing')
    await engine.setInputSink(sink)
    const stale = ports[0].onmessage!
    worklets[0].onprocessorerror?.()
    stale({ data: new ArrayBuffer(1024) })
    expect(engine.inputSinkEnabled).toBe(false)
    expect(engine.sample().status).toBe('playing')
    expect(engine.onError).toHaveBeenCalledTimes(2)
    expect(sink).not.toHaveBeenCalled()
    expect(ports[0].close).toHaveBeenCalled()
  })

  it('never enables live forwarding on a playback engine', async () => {
    const { engine, devices, ports } = setup()
    devices.getUserMedia.mockResolvedValue(captureStream(true).stream)
    await engine.setInputSink(vi.fn())
    await engine.microphone()
    expect(ports).toHaveLength(0)
  })

  it('decodes little-endian speech and schedules contiguous chunks through one meter and gain stage', async () => {
    const { engine, context, players, analyser, gain } = setup()
    await engine.unlock()
    context.currentTime = 2
    engine.pushPcm(new ArrayBuffer(1024))
    context.currentTime = 2.03
    engine.pushPcm(Uint8Array.of(0, 128, 0, 192, 0, 64, 255, 127).buffer)
    expect(context.createBuffer).toHaveBeenLastCalledWith(1, 4, 16000)
    expect([...context.createBuffer.mock.results[1].value.getChannelData(0)]).toEqual([-1, -0.5, 0.5, 32767 / 32768])
    expect(players[0].start).toHaveBeenCalledWith(2.06)
    expect(players[1].start).toHaveBeenCalledWith(2.092)
    expect(analyser.connect).toHaveBeenCalledTimes(1)
    engine.volume = 0
    expect(gain.setTargetAtTime).toHaveBeenCalledWith(0, 2.03, 0.01)
    players[0].onended?.()
    expect(players[0].disconnect).toHaveBeenCalled()
    expect(engine.sample()).toMatchObject({ kind: 'pcm', status: 'playing', position: 0, duration: 0 })
    players[1].onended?.()
    expect(engine.sample().status).toBe('ended')
    context.currentTime = 3
    engine.pushPcm(new ArrayBuffer(1024))
    expect(players[2].start).toHaveBeenCalledWith(3.06)
    expect(engine.sample().status).toBe('playing')
  })

  it('limits queued speech, accepts frames as space opens, and cancels all remaining sources on a switch', async () => {
    const { engine, context, players } = setup()
    engine.onError = vi.fn()
    await engine.unlock()
    const frame = new ArrayBuffer(16384) // 512 ms
    for (let i = 0; i < 7; i++) engine.pushPcm(frame)
    expect(players).toHaveLength(5)
    expect(engine.onError).toHaveBeenCalledTimes(1)
    context.currentTime = 0.6
    players[0].onended?.()
    engine.pushPcm(frame)
    expect(players).toHaveLength(6)
    const stale = players[5].onended!
    await engine.play(new Blob())
    stale()
    expect(engine.sample()).toMatchObject({ kind: 'file', status: 'playing' })
    for (const player of players.slice(1, 6)) {
      expect(player.stop).toHaveBeenCalled()
      expect(player.disconnect).toHaveBeenCalled()
      expect(player.onended).toBeNull()
    }
    engine.pushPcm(frame)
    expect(players[6].stop).toHaveBeenCalled()
    expect(players[7].start).toHaveBeenCalledWith(expect.closeTo(0.66))
    engine.stop()
    expect(players[7].stop).toHaveBeenCalled()
    expect(engine.sample().status).toBe('idle')
  })

  it('rejects locked, empty, odd and oversized PCM without interrupting a clip or playing on listen', async () => {
    const { engine, players } = setup()
    engine.onError = vi.fn()
    engine.pushPcm(new ArrayBuffer(1024))
    await engine.play(new Blob())
    for (const bytes of [0, 3, 16386]) engine.pushPcm(new ArrayBuffer(bytes))
    expect(players).toHaveLength(1)
    expect(engine.onError).toHaveBeenCalledTimes(4)
    expect(engine.sample().kind).toBe('file')
    const listen = new AudioEngine('listen')
    await listen.unlock()
    listen.pushPcm(new ArrayBuffer(1024))
    expect(listen.sample().kind).toBe('none')
    expect(players).toHaveLength(1)
  })
})

it('builds a six-second preview with both voiced and silent sections', () => {
  const samples = demoSamples(16000)
  expect(samples).toHaveLength(96000)
  expect(samples.subarray(0, 1600).every(x => x === 0)).toBe(true)
  expect(samples.some(x => x > 0.2)).toBe(true)
})

it('packs arbitrary worklet blocks into 32 ms little-endian PCM frames with saturation', () => {
  const port = { postMessage: vi.fn(), onmessage: vi.fn() }
  let Processor!: new () => { process(inputs: Float32Array[][]): boolean }
  runInNewContext(readFileSync(new URL('../public/pcm-processor.js', import.meta.url), 'utf8'), {
    AudioWorkletProcessor: class { port = port },
    registerProcessor: (_name: string, ctor: typeof Processor) => { Processor = ctor },
  })
  const processor = new Processor()
  processor.process([[Float32Array.of(-2, -0.5, 0, 0.5, 1, 2)]])
  expect(port.postMessage).not.toHaveBeenCalled()
  processor.process([[new Float32Array(506)]])
  const [packet] = port.postMessage.mock.calls[0]
  expect(packet.byteLength).toBe(1024)
  expect([...new Uint8Array(packet, 0, 12)]).toEqual([0, 128, 0, 192, 0, 0, 0, 64, 255, 127, 255, 127])
  port.onmessage({ data: 'stop' })
  expect(processor.process([[new Float32Array(512)]])).toBe(false)
  expect(port.postMessage).toHaveBeenCalledTimes(1)
})
