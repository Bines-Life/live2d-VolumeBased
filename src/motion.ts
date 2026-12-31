export const emotions = ['neutral', 'happy', 'sad', 'surprised'] as const
export type Emotion = (typeof emotions)[number]

function clamp(value: number, max = 1) {
  return Number.isFinite(value) ? Math.max(0, Math.min(value, max)) : 0
}

/** One driver per avatar. Keep physical outputs (hair, ears, etc.) under Cubism's control. */
export class MotionDriver {
  private time = 0
  private nextBlink = 2.6
  private voice = 0
  private torso = 0
  private attention = 0
  private lean = 0
  private happy = 0
  private sad = 0
  private surprised = 0

  private blink() {
    const elapsed = this.time - this.nextBlink
    if (elapsed < 0) return 1
    if (elapsed < 0.065) return 1 - elapsed / 0.065
    if (elapsed < 0.105) return 0
    if (elapsed < 0.23) return (elapsed - 0.105) / 0.125
    this.nextBlink += 3.8 + 1.15 * Math.sin(this.nextBlink * 1.7)
    return 1
  }

  /** Both levels are 0..1. Only the avatar's own voice drives lip sync. */
  update(deltaSeconds: number, volume: number, emotion: Emotion = 'neutral', intensity = 1, listen = 0) {
    const dt = clamp(deltaSeconds, 0.25)
    const level = clamp(volume)
    const scale = clamp(intensity, 2)
    this.time += dt
    const t = this.time

    // Different response times turn a rising syllable into a brief nod, then a slower lean.
    this.voice += (level - this.voice) * (1 - Math.exp(-dt / 0.09))
    this.torso += (level - this.torso) * (1 - Math.exp(-dt / 0.32))

    // Shift attention back to speaking smoothly. The eyes react before the body leans in.
    const heard = clamp(listen) * (1 - clamp(level * 2.5))
    this.attention += (heard - this.attention) * (1 - Math.exp(-dt / 0.12))
    this.lean += (heard - this.lean) * (1 - Math.exp(-dt / 0.36))
    const accent = Math.max(0, this.voice - this.torso, this.attention - this.lean)

    const blend = 1 - Math.exp(-dt / 0.14)
    this.happy += (Number(emotion === 'happy') - this.happy) * blend
    this.sad += (Number(emotion === 'sad') - this.sad) * blend
    this.surprised += (Number(emotion === 'surprised') - this.surprised) * blend
    const { happy, sad, surprised, voice, torso, attention, lean } = this

    const breath = Math.sin(1.47 * t)
    const sway = 0.65 * Math.sin(1.04 * t) + 0.35 * Math.sin(1.83 * t)
    const turn = scale * (2.4 + 5 * voice) * sway
    const tilt = scale * ((1.8 + 4 * voice) * Math.sin(1.25 * t) + 3 * happy - 2 * sad + 6.5 * lean)
    const nod = 1.2 * breath + 2.4 * voice * Math.sin(4.1 * t) - 9 * accent + 1.6 * lean
    const eyes = this.blink() * Math.min(1.5, 1 + 0.45 * surprised - 0.17 * sad - 0.1 * happy + 0.1 * scale * attention)
    const smile = 0.8 * happy
    const brow = 0.18 * happy - 0.38 * sad + 0.55 * surprised + scale * Math.max(0.2 * voice, 0.16 * attention)

    // Yumi's model3 LipSync group is empty. These IDs follow its VTube Studio mapping.
    return {
      ParamMouthOpenY: level,
      ParamJawOpen: 0.65 * level,
      ParamMouthForm: 0.12 + 0.7 * happy - 1.1 * sad - 0.3 * surprised + 0.16 * voice,
      ParamEyeOpenL: eyes,
      ParamEyeOpenR: eyes,
      ParamEyeSmileL: smile,
      ParamEyeSmileR: smile,
      ParamEyeBallX: 0.07 * Math.sin(2.2 * t) - 0.015 * turn,
      ParamEyeBallY: 0.04 * Math.sin(1.9 * t) - 0.12 * sad + 0.19 * scale * attention,
      ParamBrowYL: brow,
      ParamBrowYR: brow,
      ParamBrowFormL: brow,
      ParamBrowFormR: brow,
      ParamAngleX: turn,
      ParamAngleY: scale * (nod + 3 * surprised - 4 * sad),
      ParamAngleZ: tilt,
      ParamBodyAngleX: scale * (0.75 + 2.6 * torso) * Math.sin(1.04 * t - 0.35),
      ParamBodyAngleY: scale * (0.55 * breath + 2.8 * torso - 1.4 * lean),
      ParamBodyAngleZ: scale * (0.7 + 2.4 * torso) * Math.sin(1.25 * t - 0.4),
      ParamBreath: 0.5 + 0.45 * breath,
      Paramdown1: scale * 0.3 * lean,
    } as const
  }
}
