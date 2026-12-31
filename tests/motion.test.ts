import { describe, expect, it } from 'vitest'
import { emotions, MotionDriver } from '../src/motion'

describe('MotionDriver', () => {
  it('looks up, nods and leans in to listen while keeping the mouth at rest', () => {
    const actor = new MotionDriver()
    const idle = new MotionDriver()
    const start = actor.update(0.12, 0, 'neutral', 1, 1)
    const rest = idle.update(0.12, 0)
    expect(start.ParamEyeBallY).toBeGreaterThan(rest.ParamEyeBallY)
    expect(start.ParamAngleY).toBeLessThan(rest.ParamAngleY)
    expect(start.ParamMouthOpenY).toBe(0)
    expect(start.ParamJawOpen).toBe(0)
    expect(start.ParamMouthForm).toBe(rest.ParamMouthForm)

    const listening = actor.update(0.25, 0, 'neutral', 1, 1)
    expect(listening.ParamAngleZ).toBeGreaterThan(idle.update(0.25, 0).ParamAngleZ + 2)
    expect(listening.Paramdown1).toBeGreaterThan(start.Paramdown1)
    for (let i = 0; i < 30; i++) actor.update(0.1, 0)
    expect(actor.update(0, 0).Paramdown1).toBeCloseTo(0, 3)
  })

  it('prioritizes speech during overlap and always uses only speech for mouth movement', () => {
    const actor = new MotionDriver()
    const speaker = new MotionDriver()
    const frame = actor.update(0.2, 0.6, 'happy', 1, 1)
    expect(frame).toEqual(speaker.update(0.2, 0.6, 'happy'))
    for (const volume of [0.25, 0, 0.1, 0.9]) {
      const overlap = actor.update(0.1, volume, 'happy', 1, 1)
      const speech = speaker.update(0.1, volume, 'happy')
      expect(overlap.ParamMouthOpenY).toBe(speech.ParamMouthOpenY)
      expect(overlap.ParamJawOpen).toBe(speech.ParamJawOpen)
      expect(overlap.ParamMouthForm).toBe(speech.ParamMouthForm)
    }
  })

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
      for (let i = 0; i < fps; i++) actor.update(1 / fps, 0.2, 'happy', 1, 0.8)
      return actor.update(0, 0.2, 'happy', 1, 0.8)
    }
    const slow = simulate(30)
    const fast = simulate(120)
    for (const key of Object.keys(slow) as (keyof typeof slow)[]) {
      expect(slow[key]).toBeCloseTo(fast[key], 8)
    }
  })

  it('limits external input and recovers after malformed frames', () => {
    const actor = new MotionDriver()
    const frame = actor.update(NaN, Infinity, 'neutral', NaN, NaN)
    expect(Object.values(frame).every(Number.isFinite)).toBe(true)
    expect(actor.update(-1, -4).ParamMouthOpenY).toBe(0)
    expect(actor.update(0.1, 25, 'happy', 40)).toEqual(new MotionDriver().update(0.1, 1, 'happy', 2))
  })
})

describe('Conversation timing', () => {
  it('fixates first, then dips the eyelids with the nod and lets the shoulders follow', () => {
    const actor = new MotionDriver()
    const frames = Array.from({ length: 120 }, () => actor.update(1 / 120, 0, 'neutral', 1, 0.8))
    const [look, nod, held] = [frames[15], frames[29], frames[99]]
    expect(look.ParamEyeBallX).toBeGreaterThan(0.2)
    expect(look.ParamAngleX).toBeLessThan(held.ParamAngleX / 3)
    expect(look.ParamBodyAngleX).toBeLessThan(held.ParamBodyAngleX / 10)
    expect(nod.ParamEyeOpenL).toBeLessThan(0.8)
    expect(nod.ParamAngleY).toBeLessThan(-6)
    expect(held.ParamEyeOpenL).toBeGreaterThan(1)
    expect(held.Paramdown1).toBeGreaterThan(0.5)
    expect(held.ParamEyeBallX).toBeCloseTo(frames[119].ParamEyeBallX, 3)
    expect(frames.every(f => f.ParamMouthOpenY === 0)).toBe(true)
  })

  it('glances away after listening and returns to the viewer on reply', () => {
    const actor = new MotionDriver()
    for (let i = 0; i < 10; i++) actor.update(0.1, 0, 'neutral', 1, 0.7)
    const gap = actor.update(0.2, 0)
    expect(gap.ParamAngleZ).toBeGreaterThan(8)
    actor.update(0.25, 0)
    const thinking = actor.update(0.25, 0)
    expect(thinking.ParamEyeBallY).toBeLessThan(-0.2)
    expect(thinking.ParamEyeBallX).toBeLessThan(-0.3)
    const reply = actor.update(0.12, 0.8)
    expect(Math.abs(reply.ParamEyeBallX)).toBeLessThan(0.15)
    expect(reply.ParamMouthOpenY).toBe(0.8)
  })

  it('ignores isolated clicks and finishes an interrupted nod without a jump', () => {
    const click = new MotionDriver()
    const idle = new MotionDriver()
    const actor = new MotionDriver()
    let pitch = 0
    for (let i = 0; i < 120; i++) {
      expect(click.update(1 / 120, 0, 'neutral', 1, i < 6 ? 1 : 0)).toEqual(idle.update(1 / 120, 0))
      const frame = actor.update(1 / 120, i < 18 ? 0 : 1, 'neutral', 1, i < 18 ? 1 : 0)
      expect(Math.abs(frame.ParamAngleY - pitch)).toBeLessThan(1.5)
      pitch = frame.ParamAngleY
    }
  })

  it('avoids repeated beats on a held note and keeps posture across a half-second pause', () => {
    const actor = new MotionDriver()
    const sustained = Array.from({ length: 180 }, () => actor.update(1 / 60, 1))
    expect(Math.min(...sustained.slice(0, 30).map(f => f.ParamAngleY))).toBeLessThan(-6)
    const held = sustained.slice(60)
    const turns = held.map(f => f.ParamAngleX)
    expect(Math.max(...turns) - Math.min(...turns)).toBeLessThan(0.01)
    expect(Math.min(...held.map(f => f.ParamAngleY))).toBeGreaterThan(-1)
    actor.update(0.25, 0)
    const pause = actor.update(0.25, 0)
    expect(pause.ParamAngleX).toBeCloseTo(turns[0], 2)
    expect(pause.ParamMouthOpenY).toBe(0)
    expect(actor.update(0.25, 0.95).ParamBrowYL).toBeGreaterThan(pause.ParamBrowYL)
  })

  it('plays an expression accent once even when an AI repeats the same emotion', () => {
    const actor = new MotionDriver()
    const frames = Array.from({ length: 120 }, () => actor.update(1 / 60, 0, 'happy'))
    expect(frames[15].ParamEyeOpenL).toBeLessThan(0.25)
    expect(frames[15].ParamEyeSmileL).toBeGreaterThan(0.8)
    expect(frames.slice(60).every(f => f.ParamEyeOpenL > 0.85)).toBe(true)
    expect(frames[119].ParamMouthForm).toBeGreaterThan(0.7)
    expect(frames[119].ParamMouthOpenY).toBe(0)
  })

  it('survives a one-frame emotion change without snapping a smile open', () => {
    const actor = new MotionDriver()
    actor.update(0.25, 0, 'happy')
    const interrupted = actor.update(1 / 120, 0, 'neutral')
    const resumed = actor.update(1 / 120, 0, 'happy')
    expect(Math.abs(resumed.ParamEyeOpenL - interrupted.ParamEyeOpenL)).toBeLessThan(0.05)
    expect(Math.abs(resumed.ParamAngleZ - interrupted.ParamAngleZ)).toBeLessThan(0.5)
    expect(resumed.ParamEyeSmileL).toBeGreaterThan(0.9)
  })

  it('keeps extreme combinations within the Yumi rig limits', () => {
    const actor = new MotionDriver()
    for (let i = 0; i < 1200; i++) {
      const frame = actor.update(0.02, i % 99 < 40 ? 1 : 0, emotions[Math.floor(i / 53) % 4], 2, 1)
      for (const [key, value] of Object.entries(frame)) {
        const max = key.startsWith('ParamAngle') ? 30 : key.startsWith('ParamBodyAngle') ? 10 :
          key.startsWith('ParamEyeOpen') ? 1.5 : 1
        const min = /Open|Smile|Breath|down/.test(key) ? 0 : -max
        if (!(min <= value && value <= max)) throw new Error(`${key}=${value} at tick ${i}`)
      }
    }
  })
})
