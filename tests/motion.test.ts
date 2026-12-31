import { describe, expect, it } from 'vitest'
import { MotionDriver } from '../src/motion'

describe('MotionDriver', () => {
  it('tracks volume immediately, while speech gestures settle gradually back to idle', () => {
    const actor = new MotionDriver()
    const idle = new MotionDriver()
    const sequence = [0, 0.25, 0.5, 1, 0]
    for (const volume of sequence) {
      const frame = actor.update(0.1, volume)
      const rest = idle.update(0.1, 0)
      expect(frame.ParamMouthOpenY).toBe(volume)
      if (volume === 1) {
        expect(frame.ParamAngleY).toBeLessThan(rest.ParamAngleY)
        expect(frame.ParamBrowYL).toBeGreaterThan(rest.ParamBrowYL)
      }
    }
    expect(actor.update(0, 0).ParamBodyAngleY).toBeGreaterThan(idle.update(0, 0).ParamBodyAngleY)
    for (let i = 0; i < 30; i++) {
      actor.update(0.1, 0)
      idle.update(0.1, 0)
    }
    expect(actor.update(0, 0).ParamBodyAngleY).toBeCloseTo(idle.update(0, 0).ParamBodyAngleY, 3)
  })

  it('keeps eye blinks, breathing and lip sync when gestures are disabled', () => {
    const actor = new MotionDriver()
    const frames = Array.from({ length: 240 }, () => actor.update(1 / 60, 0.6, 'neutral', 0))
    const eyes = frames.map(frame => frame.ParamEyeOpenL)
    expect(Math.min(...eyes)).toBe(0)
    expect(eyes.at(-1)).toBe(1)
    expect(Math.max(...frames.map(frame => frame.ParamBreath))).toBeGreaterThan(0.9)
    expect(frames.every(frame => frame.ParamEyeOpenL === frame.ParamEyeOpenR)).toBe(true)
    expect(frames.every(frame => frame.ParamAngleX === 0 && frame.ParamBodyAngleY === 0)).toBe(true)
    expect(frames[0]?.ParamMouthOpenY).toBe(0.6)
  })

  it('blends facial expressions without opening the mouth in silence', () => {
    const actor = new MotionDriver()
    const start = actor.update(1 / 60, 0, 'happy')
    const happy = actor.update(0.25, 0, 'happy')
    expect(happy.ParamMouthForm).toBeGreaterThan(start.ParamMouthForm)
    expect(actor.update(0.25, 0, 'sad').ParamMouthForm).toBeLessThan(0)
    const surprised = actor.update(0.25, 0, 'surprised')
    expect(surprised.ParamEyeOpenL).toBeGreaterThan(1)
    expect(surprised.ParamMouthOpenY).toBe(0)
    expect(surprised.ParamJawOpen).toBe(0)
  })

  it('advances by elapsed seconds independently of frame rate', () => {
    function simulate(fps: number) {
      const actor = new MotionDriver()
      for (let i = 0; i < fps; i++) actor.update(1 / fps, 0.7, 'happy')
      return actor.update(0, 0.7, 'happy')
    }
    const slow = simulate(30)
    const fast = simulate(120)
    for (const key of Object.keys(slow) as (keyof typeof slow)[]) {
      expect(slow[key]).toBeCloseTo(fast[key], 8)
    }
  })

  it('limits external input and recovers after malformed frames', () => {
    const actor = new MotionDriver()
    const frame = actor.update(NaN, Infinity, 'neutral', NaN)
    expect(Object.values(frame).every(Number.isFinite)).toBe(true)
    expect(actor.update(-1, -4).ParamMouthOpenY).toBe(0)
    expect(actor.update(0.1, 25, 'happy', 40)).toEqual(new MotionDriver().update(0.1, 1, 'happy', 2))
  })
})
