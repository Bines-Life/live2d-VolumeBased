import poses from './yumi_voice_stage/poses.json' with { type: 'json' }

export const emotions = ['neutral', 'happy', 'sad', 'surprised'] as const
export type Emotion = (typeof emotions)[number]
type Mode = keyof typeof poses

// Fixed ticks keep gesture timing identical in the browser and the Python driver.
// Lip sync still uses the current input even on frames shorter than a tick.
const hz = 120

function clamp(value: number, max = 1, min = 0) {
  return Number.isFinite(value) ? Math.max(min, Math.min(value, max)) : 0
}

function ease(t: number) {
  const x = clamp(t)
  return x * x * (3 - 2 * x)
}

function pulse(t: number, rise: number, fall: number, hold = 0) {
  return ease(t / rise) - ease((t - rise - hold) / fall)
}

function follow(current: number, target: number, seconds: number) {
  return current + (target - current) * (1 - Math.exp(-1 / (hz * seconds)))
}

/** Two low-pass stages ease into a new target without a snap on interruptions. */
class Axis {
  private target = 0
  value = 0

  move(to: number, seconds: number) {
    this.target = follow(this.target, to, seconds)
    this.value = follow(this.value, this.target, seconds)
  }
}

/** Reject brief noise and preserve a turn across syllable gaps. */
class Turn {
  private onset = 0
  private remaining = 0

  active(level: number, onsetTicks: number, holdTicks: number) {
    this.onset = level >= 0.08 ? this.onset + 1 : 0
    if (this.onset >= onsetTicks || (this.remaining > 0 && level >= 0.04)) this.remaining = holdTicks
    else if (this.remaining > 0) this.remaining = Math.min(this.remaining, holdTicks) - 1
    return this.remaining > 0
  }
}

/** One driver per avatar. Leave hair, ears and other secondary motion to Cubism. */
export class MotionDriver {
  private fraction = 0
  private tick = 0
  private speaking = new Turn()
  private listening = new Turn()
  private mode: Mode = 'idle'
  private index = 0
  private modeAt = 0
  private poseAt = 0
  private side = { idle: 1, listen: -1, think: 1, speak: -1 }
  private gazeX = new Axis()
  private gazeY = new Axis()
  private turn = new Axis()
  private pitch = new Axis()
  private tilt = new Axis()
  private bodyX = 0
  private bodyZ = 0

  private voice = 0
  private torso = 0
  private lean = 0
  private nodAt = -hz
  private beatAt = -hz
  private beatReady = true
  private beatStrength = 0
  private beatIndex = 0
  private blinkAt = -hz * 2
  private nextBlink = hz * 2.6
  private blinkIndex = 0
  private emotion: Emotion = 'neutral'
  private expressionAt = { neutral: -hz, happy: -hz, sad: -hz, surprised: -hz }
  private happy = 0
  private sad = 0
  private surprised = 0

  private age(start: number) {
    return (this.tick - start) / hz
  }

  private selectPose(mode: Mode, index: number) {
    const change = mode !== this.mode
    if (mode === 'think') this.side.think = this.side.listen
    else if (mode === 'listen' && this.mode === 'think') this.side.listen = this.side.think
    else if (index === 0 && (change || mode === 'idle')) this.side[mode] *= -1

    // Blink on large refocusing movements, but never on every syllable.
    const returning = mode === 'idle' && change && this.age(this.modeAt) > 0.6
    if (this.age(this.blinkAt) > 1.4 && (mode === 'think' || returning)) {
      this.nextBlink = this.tick
    }
    if (change) this.modeAt = this.tick
    if (mode === 'listen' && this.age(this.nodAt) > 0.85) this.nodAt = this.tick
    this.poseAt = this.tick
    this.mode = mode
    this.index = index
  }

  private step(level: number, listen: number, emotion: Emotion) {
    this.tick++
    // Hold a speaking pose over punctuation, yield promptly to an incoming voice.
    const speaking = this.speaking.active(level, 4, listen >= 0.08 ? 18 : 84)
    const listening = this.listening.active(speaking ? 0 : listen, 8, 32)
    const expired = this.age(this.poseAt) >= poses[this.mode][this.index].hold
    const thinking = (this.mode === 'listen' && this.age(this.modeAt) > 0.6) ||
      (this.mode === 'think' && !expired)
    const mode = speaking ? 'speak' : listening ? 'listen' : thinking ? 'think' : 'idle'

    // Detect rising stress relative to the phrase. A loud held note has one attack.
    this.voice = follow(this.voice, level, 0.045)
    this.torso = follow(this.torso, level, 0.32)
    const attack = this.voice - this.torso
    if (attack < 0.045) this.beatReady = true
    const beat = speaking && this.age(this.beatAt) >= 0.68 && this.age(this.nodAt) >= 0.38 &&
      (this.mode !== 'speak' || (this.beatReady && attack > 0.15 && level > this.voice))
    if (beat) {
      this.beatReady = false
      this.beatAt = this.tick
      this.beatIndex++
      this.beatStrength = 0.3 + 0.7 * level
    } else if (this.age(this.beatAt) < 0.1) {
      this.beatStrength = Math.max(this.beatStrength, 0.3 + 0.7 * level)
    }

    if (mode !== this.mode) this.selectPose(mode, 0)
    else if (expired && (mode === 'idle' || beat || (mode === 'listen' && listen > 0.25))) {
      this.selectPose(mode, (this.index + 1) % poses[mode].length)
    }

    const pose = poses[mode][this.index]
    const side = this.side[mode]
    this.lean = follow(this.lean, listening && !speaking ? 0.48 + 0.52 * listen : 0, 0.29)
    // The eyes acquire a new target first. Head and shoulders catch up in sequence.
    this.gazeX.move(side * pose.lookX, 0.017)
    this.gazeY.move(pose.lookY, 0.021)
    this.turn.move(side * pose.turn, 0.077)
    this.pitch.move(pose.pitch, 0.095)
    this.tilt.move(side * pose.tilt, 0.104)
    this.bodyX = follow(this.bodyX, this.turn.value, 0.17)
    this.bodyZ = follow(this.bodyZ, this.tilt.value, 0.21)

    if (emotion !== this.emotion) {
      this.emotion = emotion
      // A brief tag change must not restart a smile or recoil in mid-gesture.
      if (this.age(this.expressionAt[emotion]) >= 1) this.expressionAt[emotion] = this.tick
    }
    this.happy = follow(this.happy, Number(emotion === 'happy'), 0.14)
    this.sad = follow(this.sad, Number(emotion === 'sad'), 0.14)
    this.surprised = follow(this.surprised, Number(emotion === 'surprised'), 0.095)

    if (this.tick >= this.nextBlink) {
      this.blinkAt = this.tick
      this.nextBlink += [432, 357, 548, 390, 476][this.blinkIndex++ % 5]
    }
  }

  /** Both levels are 0..1. Only the avatar's own voice drives lip sync. */
  update(deltaSeconds: number, volume: number, emotion: Emotion = 'neutral', intensity = 1, listen = 0) {
    const level = clamp(volume)
    const scale = clamp(intensity, 2)
    this.fraction += clamp(deltaSeconds, 0.25) * hz
    const count = Math.floor(this.fraction + 1e-9)
    this.fraction -= count
    for (let i = 0; i < count; i++) this.step(level, clamp(listen), emotion)

    const { happy, sad, surprised, voice, torso, lean } = this
    const breath = Math.sin(1.47 * this.tick / hz)
    const blinkAge = this.age(this.blinkAt)
    const blink = pulse(blinkAge, 0.065, 0.135, 0.035) +
      (this.blinkIndex % 4 === 0 ? 0.8 * pulse(blinkAge - 0.3, 0.05, 0.115) : 0)
    const delight = happy * pulse(this.age(this.expressionAt.happy) - 0.055, 0.14, 0.28, 0.11)
    const recoil = surprised * pulse(this.age(this.expressionAt.surprised), 0.16, 0.42)
    const droop = sad * pulse(this.age(this.expressionAt.sad), 0.36, 0.6)

    // Let a nod finish across interruptions instead of snapping the chin back up.
    const nodAge = this.age(this.nodAt)
    const nod = pulse(nodAge, 0.19, 0.25) - 0.22 * pulse(nodAge - 0.37, 0.17, 0.25)
    const beatAge = this.age(this.beatAt)
    const beat = this.beatStrength * (pulse(beatAge, 0.165, 0.22) -
      0.24 * pulse(beatAge - 0.29, 0.17, 0.22))
    const stress = this.beatIndex % 3 === 2 ? -0.65 * beat : beat
    const beatSide = this.beatIndex % 2 ? 1 : -1
    const emphasis = clamp(voice - torso)
    const turn = this.turn.value + 2.8 * beatSide * beat - 3.5 * delight
    const tilt = this.tilt.value + 3 * beatSide * beat + 4 * happy + 7 * delight - 5 * sad
    const pitch = this.pitch.value + 0.8 * breath - 11 * nod - 7.5 * stress -
      3.8 * emphasis - 6 * sad - 5 * droop + 4 * surprised + 10 * recoil - 5 * delight
    const eyes = (1 - blink) * (1 - delight) * clamp(1 + 0.34 * surprised + 0.24 * recoil -
      0.22 * sad - 0.1 * happy + scale * (0.09 * lean - 0.34 * nod - 0.12 * stress), 1.5)
    const smile = clamp(0.88 * happy + 0.34 * delight + 0.14 * voice)
    const brow = 0.18 * happy - 0.35 * sad + 0.51 * surprised + 0.34 * recoil +
      scale * (0.17 * lean + 0.13 * voice + 0.28 * beat + 0.24 * emphasis)
    const asymmetry = scale * (0.14 * this.side.listen * lean + 0.09 * beatSide * beat)
    // Yumi's Paramdown1 is normalized around 0.5. Below that, physics clamps
    // Paramdown to zero. Ease through the inactive range on entry and release.
    const bend = scale * (0.36 * lean + 0.14 * droop)

    // Yumi's model3 LipSync group is empty. Keep all 21 outputs inside the rig's limits.
    return {
      ParamMouthOpenY: level,
      ParamJawOpen: 0.65 * level,
      ParamMouthForm: clamp(0.12 + 0.7 * happy - 1.1 * sad - 0.42 * surprised +
        0.16 * voice + 0.21 * emphasis - 0.16 * recoil, 1, -1),
      ParamEyeOpenL: eyes,
      ParamEyeOpenR: eyes,
      ParamEyeSmileL: smile,
      ParamEyeSmileR: smile,
      ParamEyeBallX: clamp(scale * (this.gazeX.value - 0.015 * turn), 1, -1),
      ParamEyeBallY: clamp(scale * this.gazeY.value - 0.26 * sad + 0.09 * recoil, 1, -1),
      ParamBrowYL: clamp(brow + asymmetry, 1, -1),
      ParamBrowYR: clamp(brow - asymmetry, 1, -1),
      ParamBrowFormL: clamp(brow - 0.48 * sad + 0.25 * delight, 1, -1),
      ParamBrowFormR: clamp(brow - 0.48 * sad + 0.25 * delight, 1, -1),
      ParamAngleX: clamp(scale * turn, 30, -30),
      ParamAngleY: clamp(scale * pitch, 30, -30),
      ParamAngleZ: clamp(scale * tilt, 30, -30),
      ParamBodyAngleX: clamp(scale * 0.36 * this.bodyX, 10, -10),
      ParamBodyAngleY: clamp(scale * (0.55 * breath + 2.8 * torso - 1.6 * lean +
        2.6 * recoil - 1.9 * droop - 1.3 * delight), 10, -10),
      ParamBodyAngleZ: clamp(scale * (0.33 * this.bodyZ + 1.4 * happy - 1.5 * sad), 10, -10),
      ParamBreath: 0.5 + 0.45 * breath,
      Paramdown1: clamp(0.5 * ease(bend / 0.09) + 0.56 * bend),
    } as const
  }
}
