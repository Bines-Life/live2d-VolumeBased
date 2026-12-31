import { expect, it } from 'vitest'
import { MotionDriver, emotions } from '../src/motion'
import { conversationPreview } from '../src/preview'

it('previews all four expressions with ordinary levels and finishes closed-mouth', () => {
  const driver = new MotionDriver()
  const seen = new Set<string>()
  let lean = 0
  let mouth = 0
  for (let i = 0; i < 12 * 60; i++) {
    const cue = conversationPreview(i / 60)!
    seen.add(cue.emotion)
    const frame = driver.update(1 / 60, cue.speak, cue.emotion, 1, cue.listen)
    if (cue.listen > 0) expect(frame.ParamMouthOpenY).toBe(0)
    lean = Math.max(lean, frame.Paramdown1)
    mouth = Math.max(mouth, frame.ParamMouthOpenY)
  }
  expect(seen).toEqual(new Set(emotions))
  expect(lean).toBeGreaterThan(0.5)
  expect(mouth).toBeGreaterThan(0.75)
  expect(conversationPreview(11.9)).toMatchObject({ listen: 0, speak: 0, emotion: 'neutral' })
  expect(conversationPreview(12)).toBeUndefined()
})
