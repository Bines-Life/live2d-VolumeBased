import { describe, expect, it } from 'vitest'
import { ModelControls, transformLimits, type ModelInfo } from '../src/control'
import { emotions } from '../src/motion'

const info: ModelInfo = {
  name: 'fixture', transform: transformLimits, emotions,
  parameters: { yaw: { name: '头', group: '头部', source: 'driver', min: -30, max: 30, default: 0 } },
  parts: { hat: { name: '帽子', min: 0, max: 1, default: 1 } },
  expressions: {
    long: { category: '造型', exclusive: 'hair', parameters: [] },
    short: { category: '造型', exclusive: 'hair', parameters: [] },
    smile: { category: '表情', parameters: [] },
  },
  motions: { wave: { name: '挥手', duration: 4.5, parameters: [] } },
}

describe('model controls', () => {
  it('validates a patch atomically, including nested unknown IDs and non-finite numbers', () => {
    const c = new ModelControls(info)
    c.apply({ transform: { x: 0.1 }, expressions: { short: true } })
    const previous = c.state()
    for (const invalid of [
      [], 1, {}, { reset: false }, { transitionMs: 1 }, { mystery: 1 },
      { reset: true, parameters: { yaw: 31 } }, { parts: { hat: true } }, { intensity: 3 },
      { transform: { x: 0.3, y: NaN } }, { transform: { flipY: 0 } }, { transform: { scale: 0 } },
      { transform: { rotation: Infinity } }, { transform: { skew: 1 } }, { expressions: { absent: true } },
      { expressions: { long: true, short: true } }, { expressions: { smile: 1.5 } },
      { motion: { name: 'wave', speed: 0 } }, { motion: { name: 'wave', loop: 1 } },
      { motion: 'missing' }, { parameters: { constructor: 1 } }, JSON.parse('{"parts":{"__proto__":0}}'),
      { volume: 2, transform: { x: 0.45 } }, { emotion: 'unknown' }, { listen: -1 },
    ]) {
      expect(() => c.apply(invalid)).toThrow()
      expect(c.state()).toEqual(previous)
    }
  })

  it('crossfades exclusive styles, preserves unrelated ones and supports group release', () => {
    const c = new ModelControls(info)
    c.apply({ expressions: { long: true, smile: 0.7 }, parts: { hat: 0.25 } })
    c.apply({ expressions: { short: true }, transitionMs: 200 })
    c.advance(0.1)
    expect(c.expressions.mix('long', 0)).toBeCloseTo(0.5)
    expect(c.expressions.mix('short', 0)).toBeCloseTo(0.5)
    c.advance(0.1)
    expect(c.state().expressions).toEqual({ short: 1, smile: 0.7 })
    expect(c.expressions.tracks.has('long')).toBe(false)
    c.apply({ expressions: null })
    expect(c.state().expressions).toEqual({})
    expect(c.parts.mix('hat', 1)).toBe(0.25)
    c.apply({ parts: { hat: null } })
    expect(c.parts.mix('hat', 1)).toBe(1)
  })

  it('does not snap when retargeting a transition or releasing into a moving face', () => {
    const c = new ModelControls(info)
    c.apply({ parameters: { yaw: 20 }, transitionMs: 200 })
    c.advance(0.1)
    expect(c.parameters.mix('yaw', 10)).toBeCloseTo(15)
    c.apply({ parameters: { yaw: -10 }, transitionMs: 200 })
    expect(c.parameters.mix('yaw', 10)).toBeCloseTo(15)
    c.advance(0.2)
    expect(c.parameters.mix('yaw', 12)).toBe(-10)
    c.apply({ parameters: { yaw: null }, transitionMs: 200 })
    c.advance(0.1)
    expect(c.parameters.mix('yaw', 14)).toBeCloseTo(2)
    c.advance(0.1)
    expect(c.parameters.mix('yaw', 17)).toBe(17)
  })

  it('supports camera reset, motion speed, loops, replacement, and finite playback', () => {
    const c = new ModelControls(info)
    c.apply({ transform: { x: -0.2, scale: 2, flipY: true }, transitionMs: 400,
      motion: { name: 'wave', loop: true, speed: 2 } })
    expect(c.transform(0.2)).toMatchObject({ x: -0.1, scale: 1.5, flipY: true })
    c.advance(3)
    expect(c.state().motion?.time).toBeCloseTo(1.5)
    c.apply({ motion: 'wave', transform: null })
    expect(c.state().motion?.time).toBe(0)
    expect(c.transform()).toMatchObject({ x: 0, scale: 1, flipY: false })
    c.advance(4.5)
    expect(c.state().motion).toBeNull()
  })
})
