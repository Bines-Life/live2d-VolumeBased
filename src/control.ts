import { emotions, type Emotion } from './motion'

export const transformLimits = {
  x: { min: -1, max: 1, default: 0, unit: 'stageWidth' },
  y: { min: -1, max: 1, default: 0, unit: 'stageHeight' },
  scale: { min: 0.1, max: 4, default: 1, unit: 'ratio' },
  rotation: { min: -360, max: 360, default: 0, unit: 'degrees' },
  opacity: { min: 0, max: 1, default: 1, unit: 'ratio' },
  flipX: { default: false },
  flipY: { default: false },
}

export interface Range { min: number, max: number, default: number }
export interface ModelInfo {
  name: string
  transform: typeof transformLimits
  emotions: typeof emotions
  parameters: Record<string, Range & { name: string, group: string, source: 'physics' | 'driver' | 'model' }>
  parts: Record<string, Range & { name: string }>
  expressions: Record<string, {
    category: string
    exclusive?: string
    parameters: { id: string, value: number, blend: 'Add' | 'Multiply' | 'Overwrite' }[]
  }>
  motions: Record<string, { name: string, duration: number, parameters: string[] }>
}

export type Transform = { [K in keyof typeof transformLimits]: (typeof transformLimits)[K]['default'] }
type Values = Record<string, number | null>
type PlayMotion = { name: string, speed?: number, loop?: boolean }
export interface ControlCommand {
  transform?: Partial<Transform> | null
  parameters?: Values | null
  parts?: Values | null
  expressions?: Record<string, boolean | number | null> | null
  motion?: string | PlayMotion | null
  transitionMs?: number
  reset?: true
  emotion?: Emotion
  intensity?: number
  volume?: number
  listen?: number
}

function object(value: unknown, field: string): asserts value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value) ||
      !Object.keys(value).length) throw new Error(field + ' 需要非空对象')
}

function number(value: unknown, field: string, min: number, max: number) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${field} 需要 ${min} 到 ${max} 之间的数值`)
  }
}

function known<T>(items: Record<string, T>, id: string, field: string): T {
  if (!Object.hasOwn(items, id)) throw new Error(`未知的 ${field} 字段 ${id.slice(0, 80)}`)
  return items[id]
}

/** Validate the entire patch against the loaded moc before changing any channel. */
export function validateControl(input: unknown, model: ModelInfo): asserts input is ControlCommand {
  object(input, 'control')
  for (const [key, value] of Object.entries(input)) {
    switch (key) {
      case 'reset':
        if (value !== true) throw new Error('reset 只接受 true')
        break
      case 'listen': case 'volume': number(value, key, 0, 1); break
      case 'intensity': number(value, key, 0, 2); break
      case 'emotion':
        if (!emotions.some(e => e === value)) throw new Error('未知的 emotion')
        break
      case 'transitionMs':
        number(value, key, 0, 10000)
        if (Object.keys(input).length === 1) throw new Error('请指定需要过渡的字段')
        break
      case 'transform':
        if (value === null) break
        object(value, key)
        for (const [name, field] of Object.entries(value)) {
          const rule = known(model.transform, name, key)
          if ('min' in rule) number(field, name, rule.min, rule.max)
          else if (typeof field !== 'boolean') throw new Error(name + ' 需要布尔值')
        }
        break
      case 'parameters': case 'parts':
        if (value === null) break
        object(value, key)
        for (const [id, field] of Object.entries(value)) {
          const range: Range = known<Range>(model[key], id, key)
          if (field !== null) number(field, id, range.min, range.max)
        }
        break
      case 'expressions': {
        if (value === null) break
        object(value, key)
        const used = new Set<string>()
        for (const [name, field] of Object.entries(value)) {
          const { exclusive } = known(model.expressions, name, key)
          if (field !== null && typeof field !== 'boolean') number(field, name, 0, 1)
          if (exclusive && field) {
            if (used.has(exclusive)) throw new Error('同组造型只能启用一个，冲突组为 ' + exclusive)
            used.add(exclusive)
          }
        }
        break
      }
      case 'motion': {
        if (value === null) break
        const play = typeof value === 'string' ? { name: value } : value
        object(play, key)
        if (typeof play.name !== 'string') throw new Error('motion 需要动作名')
        known(model.motions, play.name, key)
        for (const [name, field] of Object.entries(play)) {
          if (name === 'name' || (name === 'loop' && typeof field === 'boolean')) continue
          if (name === 'speed') number(field, 'speed', 0.1, 4)
          else throw new Error('无效的 motion 字段 ' + name.slice(0, 80))
        }
        break
      }
      default: throw new Error('未知的控制字段 ' + key.slice(0, 80))
    }
  }
}

interface Track {
  value: number
  weight: number
  from: number
  fromWeight: number
  target: number | null
  elapsed: number
  duration: number
}

/** Use weighted values so release fades back to the live pose, even while it moves. */
class Layer {
  readonly tracks = new Map<string, Track>()

  set(id: string, target: number | null, duration: number) {
    const prior = this.tracks.get(id)
    if ((!prior && target === null) || (duration && prior?.target === target)) return
    if (target === null && !duration) {
      this.tracks.delete(id)
      return
    }
    const from = prior?.value ?? 0
    const fromWeight = prior?.weight ?? 0
    this.tracks.set(id, {
      from, fromWeight, target, elapsed: 0, duration,
      value: duration ? from : target ?? 0, weight: duration ? fromWeight : 1,
    })
  }

  clear(duration: number) {
    for (const id of this.tracks.keys()) this.set(id, null, duration)
  }

  advance(seconds: number) {
    for (const [id, track] of this.tracks) {
      if (track.elapsed >= track.duration) continue
      track.elapsed = Math.min(track.duration, track.elapsed + seconds)
      const t = track.elapsed / track.duration
      const mix = t * t * (3 - 2 * t)
      track.value = track.from * (1 - mix) + (track.target ?? 0) * mix
      track.weight = track.fromWeight * (1 - mix) + (track.target === null ? 0 : mix)
      if (t === 1 && track.target === null) this.tracks.delete(id)
    }
  }

  mix(id: string, base: number) {
    const track = this.tracks.get(id)
    return track ? base * (1 - track.weight) + track.value : base
  }

  targets(): Record<string, number> {
    const result: Record<string, number> = {}
    for (const [id, track] of this.tracks) {
      if (track.target !== null) result[id] = track.target
    }
    return result
  }
}

export class ModelControls {
  readonly model: ModelInfo
  private camera = new Layer()
  readonly parameters = new Layer()
  readonly expressions = new Layer()
  readonly parts = new Layer()
  motion: (Required<PlayMotion> & { time: number }) | null = null

  constructor(model: ModelInfo) {
    this.model = model
  }

  apply(input: unknown): ControlCommand {
    validateControl(input, this.model)
    const duration = (input.transitionMs ?? 0) / 1000
    if (input.reset || input.transform === null) this.camera.clear(duration)
    for (const [key, value] of Object.entries(input.transform ?? {})) {
      this.camera.set(key, Number(value), typeof value === 'boolean' ? 0 : duration)
    }
    for (const key of ['parameters', 'parts'] as const) {
      if (input.reset || input[key] === null) this[key].clear(duration)
      for (const [id, value] of Object.entries(input[key] ?? {})) this[key].set(id, value, duration)
    }
    if (input.reset || input.expressions === null) this.expressions.clear(duration)
    for (const [name, value] of Object.entries(input.expressions ?? {})) {
      const { exclusive } = this.model.expressions[name]
      if (value && exclusive) {
        for (const other of this.expressions.tracks.keys()) {
          if (other !== name && this.model.expressions[other].exclusive === exclusive) {
            this.expressions.set(other, null, duration)
          }
        }
      }
      this.expressions.set(name, value ? Number(value) : null, duration)
    }
    if (input.reset || input.motion === null) this.motion = null
    if (input.motion) {
      const play = typeof input.motion === 'string' ? { name: input.motion } : input.motion
      this.motion = { name: play.name, time: 0, speed: play.speed ?? 1, loop: play.loop ?? false }
    }
    return input
  }

  transform(seconds = 0): Transform {
    this.camera.advance(seconds)
    return {
      x: this.camera.mix('x', 0), y: this.camera.mix('y', 0),
      scale: this.camera.mix('scale', 1), rotation: this.camera.mix('rotation', 0),
      opacity: this.camera.mix('opacity', 1),
      flipX: this.camera.mix('flipX', 0) >= 0.5, flipY: this.camera.mix('flipY', 0) >= 0.5,
    }
  }

  advance(seconds: number) {
    this.expressions.advance(seconds)
    this.parameters.advance(seconds)
    this.parts.advance(seconds)
    const motion = this.motion
    if (!motion) return
    motion.time += seconds * motion.speed
    const duration = this.model.motions[motion.name].duration
    if (motion.loop) motion.time %= duration
    else if (motion.time >= duration) this.motion = null
  }

  state() {
    return {
      transform: this.transform(),
      motion: this.motion && { ...this.motion },
      expressions: this.expressions.targets(),
      overrides: { parameters: this.parameters.targets(), parts: this.parts.targets() },
    }
  }
}
