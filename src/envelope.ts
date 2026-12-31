/** RMS expressed in dBFS. Silence has a finite floor for meters and JSON consumers. */
export function rmsDb(samples: Float32Array): number {
  let sum = 0
  for (const value of samples) sum += value * value
  if (!samples.length || !Number.isFinite(sum) || sum <= 0) return -100
  return Math.max(-100, Math.min(0, 10 * Math.log10(sum / samples.length)))
}

interface Detection {
  gain: number
  threshold: number
  smoothing: number
}

/** Exponential envelope with a fast attack and frame-rate independent release. */
export function smoothLevel(previous: number, db: number, elapsedMs: number, settings: Detection): number {
  const floor = Math.min(-11, Math.max(-99, settings.threshold))
  const target = db <= -100 ? 0 : Math.max(0, Math.min(1, (db + settings.gain - floor) / (-10 - floor)))
  const tau = target > previous ? 22 : Math.max(1, settings.smoothing)
  const level = previous + (target - previous) * -Math.expm1(-Math.max(0, elapsedMs) / tau)
  return Number.isFinite(level) && level >= 0.001 ? level : 0
}
