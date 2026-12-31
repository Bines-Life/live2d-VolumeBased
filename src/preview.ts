import type { Emotion } from './motion'

// A silent conversation, sampled at 10 Hz like a small AI sending /api/drive.
// Only levels and optional emotions are scripted. The same MotionDriver performs it.
type Cue = {
  start: number
  label: string
  emotion: Emotion
  channel?: 'listen' | 'speak'
  levels?: number[]
}

const cues: Cue[] = [
  { start: 0, label: '倾听', emotion: 'neutral', channel: 'listen',
    levels: [0, 46, 68, 36, 52, 73, 17, 0, 32, 45, 58, 27, 71, 54, 31, 68, 51, 25, 0] },
  { start: 2.1, label: '思考', emotion: 'neutral' },
  { start: 3.1, label: '回应', emotion: 'neutral', channel: 'speak',
    levels: [0, 65, 22, 0, 0, 32, 74, 26, 63, 21, 36, 55, 11, 0] },
  { start: 4.6, label: '开心', emotion: 'happy', channel: 'speak',
    levels: [0, 85, 48, 26, 77, 57, 22, 69, 32, 42, 14, 0] },
  { start: 6.4, label: '倾听', emotion: 'neutral', channel: 'listen',
    levels: [0, 58, 73, 22, 51, 3, 0, 45, 70, 63, 26, 48, 66, 32, 0] },
  { start: 8.1, label: '惊讶', emotion: 'surprised', channel: 'speak',
    levels: [0, 84, 32, 69, 46, 0] },
  { start: 9.3, label: '难过', emotion: 'sad', channel: 'speak',
    levels: [0, 0, 13, 48, 19, 0, 0, 41, 23, 10, 34, 13, 0] },
  { start: 11.1, label: '待机', emotion: 'neutral' },
]

export function conversationPreview(seconds: number) {
  if (seconds >= 12) return
  let cue = cues[0]
  for (const next of cues) {
    if (next.start > seconds) break
    cue = next
  }
  const position = Math.max(0, seconds - cue.start) * 10
  const i = Math.floor(position)
  const a = cue.levels?.[i] ?? 0
  const b = cue.levels?.[i + 1] ?? 0
  const level = (a + (b - a) * (position - i)) / 100
  return {
    label: cue.label, emotion: cue.emotion,
    listen: cue.channel === 'listen' ? level : 0,
    speak: cue.channel === 'speak' ? level : 0,
  }
}
