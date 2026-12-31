import { describe, expect, it } from 'vitest'
import { createPhysicsStepper } from '../src/physics'
import { MotionDriver } from '../src/motion'

describe('Yumi physics clock', () => {
  it('samples the same head path at 30, 60 and 120 fps and keeps lip sync current', () => {
    function simulate(fps: number) {
      const actor = new MotionDriver()
      const values = new Float32Array(3)
      const path: number[] = []
      const steps: number[] = []
      let head = 0
      const advance = createPhysicsStepper(values, dt => {
        steps.push(dt)
        head += (values[0] - head) * 0.33
        values[1] = head
      })
      for (let i = 0; i < fps * 4; i++) {
        const t = i / fps
        const level = t >= 2.5 && t < 3.5 ? 0.75 : 0
        advance(1 / fps, seconds => {
          const frame = actor.update(seconds, level, 'neutral', 1, t < 1.5 ? 0.7 : 0)
          values[0] = frame.ParamAngleX
          values[2] = frame.ParamMouthOpenY
        })
        expect(values[2]).toBe(level)
        if ((i + 1) % (fps / 30) === 0) path.push(values[1])
      }
      expect(steps).toHaveLength(240)
      expect(steps.every(step => step === 1 / 60)).toBe(true)
      expect(Math.max(...path)).toBeGreaterThan(10)
      return path
    }
    const reference = simulate(60)
    expect(simulate(30)).toEqual(reference)
    expect(simulate(120)).toEqual(reference)
  })

  it('interpolates between ticks and bounds catch-up after an invalid or stalled frame', () => {
    const values = new Float32Array(1)
    let count = 0
    const advance = createPhysicsStepper(values, () => { values[0] = ++count })
    const drive = () => {}
    advance(1 / 60, drive)
    advance(1 / 120, drive)
    expect(values[0]).toBe(0.5)
    for (const dt of [Infinity, NaN, -1]) advance(dt, drive)
    expect(count).toBe(1)
    advance(30, drive)
    expect(count).toBe(16)
  })
})
