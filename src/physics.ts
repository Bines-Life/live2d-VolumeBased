/**
 * The bundled Cubism runtime advances its springs once per draw. Use the 60 Hz
 * authored in Yumi's physics3 so that refresh rate cannot change the damping.
 * The arrays live for the lifetime of this model, including on high-DPI displays.
 */
export function createPhysicsStepper(values: Float32Array, evaluate: (dt: number) => void) {
  const previous = values.slice()
  const current = values.slice()
  const step = 1 / 60
  let phase = 0

  return (dt: number, drive: (seconds: number) => void) => {
    let remaining = Number.isFinite(dt) ? Math.max(0, Math.min(0.25, dt)) : 0
    while (phase + remaining >= step - 1e-9) {
      const span = step - phase
      drive(span)
      evaluate(step)
      previous.set(current)
      current.set(values)
      remaining = Math.max(0, remaining - span)
      phase = 0
    }
    phase += remaining
    const alpha = phase / step
    for (let i = 0; i < values.length; i++) {
      values[i] = previous[i] + (current[i] - previous[i]) * alpha
    }

    // Overwrite the interpolated inputs with the latest face and mouth. Only
    // the secondary motion lags by one simulation step.
    drive(remaining)
  }
}
