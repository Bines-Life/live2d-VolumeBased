import { AudioEngine } from './audio'

/** One independent timeline for each side of a conversation. */
export class Channel {
  readonly audio: AudioEngine
  private remote = false
  private direct: { value: number, at: number } | null = null

  constructor(mode: 'listen' | 'speak') {
    this.audio = new AudioEngine(mode)
  }

  /** Local controls and incoming clips take over this channel only. */
  select(remote = false) {
    this.direct = null
    this.remote = remote
    return this.audio
  }

  drive(value: number) {
    if (!this.direct) this.audio.stop()
    this.remote = true
    this.direct = { value, at: performance.now() }
  }

  stop(remoteOnly = false) {
    if (!remoteOnly || this.remote) this.select().stop()
  }

  sample() {
    const frame = this.audio.sample()
    if (this.direct) {
      // A disconnected sender must never leave Yumi with her mouth open.
      const age = Math.max(0, performance.now() - this.direct.at - 350)
      frame.level = this.direct.value * Math.exp(-age / this.audio.smoothing)
      if (frame.level < 0.001) {
        this.direct = null
        frame.level = 0
      }
    }
    return { ...frame, direct: !!this.direct, remote: this.remote }
  }
}

export type ChannelFrame = ReturnType<Channel['sample']>
