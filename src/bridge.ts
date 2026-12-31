import { emotions, type Emotion } from './motion.ts'

export interface DriveCommand {
  volume?: number
  emotion?: Emotion
  stop?: true
}

export type BridgeState = 'connecting' | 'connected' | 'disconnected'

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
    if (key === 'volume' && typeof field === 'number' && field >= 0 && field <= 1) continue
    if (key === 'emotion' && emotions.includes(field)) continue
    if (key === 'stop' && field === true) continue
    return null
  }
  return value as DriveCommand
}

/** Only open a receiver after the user explicitly enables AI control. */
export function connectBridge(
  onMessage: (message: DriveCommand | Blob) => void,
  onState: (state: BridgeState) => void,
): () => void {
  onState('connecting')
  const url = new URL('/api/receiver', window.location.href)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  const socket = new WebSocket(url)
  socket.onopen = () => onState('connected')
  socket.onclose = () => onState('disconnected')
  socket.onmessage = ({ data }) => {
    const message = typeof data === 'string' ? parseDriveCommand(data) : data
    if (message) onMessage(message)
  }
  return () => {
    socket.onopen = socket.onmessage = socket.onclose = null
    socket.close()
    onState('disconnected')
  }
}
