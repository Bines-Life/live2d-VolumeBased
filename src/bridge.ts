import { emotions, type Emotion } from './motion.ts'

export interface DriveCommand {
  volume?: number
  listen?: number
  emotion?: Emotion
  stop?: true
}

export type BridgeState = 'connecting' | 'connected' | 'disconnected'
// The first byte of an audio file sent to a page is this channel's index.
export const audioChannels = ['speak', 'listen'] as const
export const pcmChannel = 2
export const pcmFrameLimit = 16 * 1024
export const pcmBacklogLimit = 2 * 16_000 * 2 // Two seconds of 16 kHz mono PCM16LE.

export function validPcmSize(bytes: number) {
  return bytes >= 2 && bytes <= pcmFrameLimit && bytes % 2 === 0
}

export type AudioMessage =
  | { channel: (typeof audioChannels)[number], audio: Blob }
  | { channel: 'pcm', pcm: ArrayBuffer }

export interface BridgeConnection {
  close(): void
  sendInput(pcm: ArrayBuffer): void
}

export function parseDriveCommand(text: string): DriveCommand | null {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return null
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const entries = Object.entries(value)
  if (!entries.length) return null
  for (const [key, field] of entries) {
    if ((key === 'volume' || key === 'listen') && typeof field === 'number' && field >= 0 && field <= 1) continue
    if (key === 'emotion' && emotions.includes(field)) continue
    if (key === 'stop' && field === true) continue
    return null
  }
  return value as DriveCommand
}

/** Only open a receiver after the user explicitly enables AI control. */
export function connectBridge(
  onMessage: (message: DriveCommand | AudioMessage) => void,
  onState: (state: BridgeState) => void,
): BridgeConnection {
  onState('connecting')
  const url = new URL('/api/receiver', window.location.href)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  const socket = new WebSocket(url)
  // Decode synchronously to preserve order if a stop command immediately follows a file.
  socket.binaryType = 'arraybuffer'
  socket.onopen = () => onState('connected')
  socket.onmessage = ({ data }) => {
    if (typeof data === 'string') {
      const command = parseDriveCommand(data)
      if (command) onMessage(command)
    } else if (data instanceof ArrayBuffer && data.byteLength > 1) {
      const bytes = new Uint8Array(data)
      const channel = audioChannels[bytes[0]]
      if (channel) onMessage({ channel, audio: new Blob([bytes.subarray(1)]) })
      else if (bytes[0] === pcmChannel && validPcmSize(bytes.length - 1)) {
        onMessage({ channel: 'pcm', pcm: data.slice(1) })
      }
    }
  }
  const close = () => {
    if (!socket.onclose) return
    socket.onopen = socket.onmessage = socket.onclose = null
    socket.close()
    onState('disconnected')
  }
  socket.onclose = close
  return {
    close,
    sendInput(pcm) {
      if (socket.readyState !== WebSocket.OPEN || !validPcmSize(pcm.byteLength)) return
      // Drop live frames under backpressure instead of accumulating latency.
      if (socket.bufferedAmount + pcm.byteLength <= pcmBacklogLimit) socket.send(pcm)
    },
  }
}
