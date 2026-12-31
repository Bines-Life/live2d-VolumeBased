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
  const context = {
    state: 'running', currentTime: 0, destination: {}, sampleRate: 16000,
    audioWorklet: { addModule: vi.fn().mockResolvedValue(undefined) },
    createAnalyser: () => analyser,
    createMediaStreamSource: () => ({ connect: vi.fn(), disconnect: vi.fn() }),
    createGain: () => ({ context, gain, connect: vi.fn(), disconnect: vi.fn() }),
    createBufferSource: () => ({ context, connect: vi.fn(), disconnect: vi.fn(), start: vi.fn(), stop: vi.fn() }),
    decodeAudioData: vi.fn().mockResolvedValue({ duration: 6, getChannelData: () => waveform }),
  }
  const options = vi.fn()
  vi.stubGlobal('AudioContext', class { constructor(config: AudioContextOptions) { options(config); return context } })
  const makePort = () => ({
    close: vi.fn(), postMessage: vi.fn(),
    onmessage: null as ((event: { data: ArrayBuffer }) => void) | null,
  })
  const ports: ReturnType<typeof makePort>[] = []
  vi.stubGlobal('AudioWorkletNode', class {
    port = makePort()
    constructor() { ports.push(this.port) }
  })
  return { engine: new AudioEngine(mode), devices, context, analyser, gain, waveform, options, ports }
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

  it('never enables live forwarding on a playback engine', async () => {
    const { engine, devices, ports } = setup()
    devices.getUserMedia.mockResolvedValue(captureStream(true).stream)
    await engine.setInputSink(vi.fn())
    await engine.microphone()
    expect(ports).toHaveLength(0)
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
