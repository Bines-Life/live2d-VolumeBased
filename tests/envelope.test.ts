import { describe, expect, it } from 'vitest'
import { rmsDb, smoothLevel } from '../src/envelope'

const defaults = { gain: 0, threshold: -50, smoothing: 120 }

describe('RMS and loudness envelope', () => {
  it('uses energy, not signed average or peak amplitude', () => {
    expect(rmsDb(Float32Array.of(1, -1))).toBe(0)
    expect(rmsDb(Float32Array.of(1, 0, -1, 0))).toBeCloseTo(-3.0103, 4)
    expect(rmsDb(Float32Array.of(0.1, -0.1))).toBeCloseTo(-20)
    expect(rmsDb(new Float32Array(128))).toBe(-100)
    expect(rmsDb(Float32Array.of(Number.NaN))).toBe(-100)
  })

  it('gates background noise and scales the detected level without opening on silence', () => {
    const adjusted = { ...defaults, threshold: -40, gain: 10 }
    expect(smoothLevel(0, -51, 1000, adjusted)).toBe(0)
    expect(smoothLevel(0, -35, 1000, adjusted)).toBeCloseTo(0.5)
    expect(smoothLevel(0, 0, 1000, adjusted)).toBe(1)
    expect(smoothLevel(0, -100, 1000, { ...defaults, threshold: -80, gain: 30 })).toBe(0)
  })

  it('reacts quickly to speech, then releases smoothly to rest', () => {
    const peak = smoothLevel(0, -8, 44, defaults)
    expect(peak).toBeGreaterThan(0.85)
    expect(smoothLevel(peak, -100, 120, defaults)).toBeCloseTo(peak / Math.E)
    expect(smoothLevel(peak, -100, 120, { ...defaults, smoothing: 240 })).toBeGreaterThan(peak / 2)
    expect(smoothLevel(peak, -100, 1000, defaults)).toBe(0)
  })

  it('articulates quiet syllables while preserving strong vowels and the listening envelope', () => {
    expect(smoothLevel(0, -20, 1000, defaults, true)).toBeCloseTo(0.75)
    const soft = smoothLevel(0, -30, 1000, defaults, true)
    expect(soft).toBeGreaterThan(0)
    expect(soft).toBeLessThan(smoothLevel(0, -30, 1000, defaults))
    expect(smoothLevel(1, -100, 120, defaults, true)).toBeLessThan(0.1)
    expect(smoothLevel(1, -100, 120, defaults)).toBeCloseTo(1 / Math.E)
  })

  it('gives the same response over equal time intervals regardless of drawing rate', () => {
    for (const [db, initial] of [[-15, 0], [-100, 1]]) {
      const whole = smoothLevel(initial, db, 100, defaults)
      let split = initial
      for (let i = 0; i < 12; i++) split = smoothLevel(split, db, 100 / 12, defaults)
      expect(split).toBeCloseTo(whole, 8)
    }
  })
})
