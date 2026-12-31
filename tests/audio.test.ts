import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AudioEngine } from '../src/audio'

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

function setup() {
  const devices = { getUserMedia: vi.fn(), getDisplayMedia: vi.fn() }
  vi.stubGlobal('navigator', { mediaDevices: devices })
  const analyser = {
    connect: vi.fn((output: unknown) => output), disconnect: vi.fn(),
    getFloatTimeDomainData: (samples: Float32Array) => samples.fill(0.1),
  }
  const gain = { value: 0, setTargetAtTime: vi.fn() }
  const context = {
    state: 'running', currentTime: 0, destination: {},
    createAnalyser: () => analyser,
    createMediaStreamSource: () => ({ connect: vi.fn(), disconnect: vi.fn() }),
    createGain: () => ({ context, gain, connect: vi.fn(), disconnect: vi.fn() }),
    createBufferSource: () => ({ context, connect: vi.fn(), disconnect: vi.fn(), start: vi.fn(), stop: vi.fn() }),
    decodeAudioData: vi.fn().mockResolvedValue({ duration: 6 }),
  }
  vi.stubGlobal('AudioContext', class { constructor() { return context } })
  return { engine: new AudioEngine(), devices, context, analyser, gain }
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
})
