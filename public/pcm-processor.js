// The listen context resamples to 16 kHz and downmixes to mono before this node.
class PcmProcessor extends AudioWorkletProcessor {
  constructor() {
    super()
    this.active = true
    this.frame = new DataView(new ArrayBuffer(1024)) // 512 samples = 32 ms
    this.offset = 0
    this.port.onmessage = event => {
      if (event.data === 'stop') this.active = false
    }
  }

  process(inputs) {
    if (!this.active) return false
    const samples = inputs[0][0]
    if (!samples) return true
    for (let i = 0; i < samples.length; i++) {
      const value = Math.round(samples[i] * 32768)
      this.frame.setInt16(this.offset, Math.max(-32768, Math.min(32767, value)), true)
      this.offset += 2
      if (this.offset === this.frame.byteLength) {
        const packet = this.frame.buffer
        this.port.postMessage(packet, [packet])
        this.frame = new DataView(new ArrayBuffer(1024))
        this.offset = 0
      }
    }
    return true
  }
}

registerProcessor('pcm-16k', PcmProcessor)
