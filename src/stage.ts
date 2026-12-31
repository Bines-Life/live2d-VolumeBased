import { Renderer } from '@pixi/core'
import { Container } from '@pixi/display'
import { Live2DModel, type Cubism4InternalModel } from 'pixi-live2d-display/cubism4'
import { MotionDriver, type Emotion } from './motion'
import { createPhysicsStepper } from './physics'

export async function createStage(canvas: HTMLCanvasElement) {
  const renderer = new Renderer({
    view: canvas,
    backgroundAlpha: 0,
    resolution: Math.min(devicePixelRatio, 2),
    antialias: true,
    powerPreference: 'low-power',
  })
  const stage = new Container()
  const avatar = await Live2DModel.from('/models/yumi/yumi.model3.json', {
    autoUpdate: false, autoInteract: false,
  })
  stage.addChild(avatar)
  const internal = avatar.internalModel as Cubism4InternalModel
  const core = internal.coreModel
  const driver = new MotionDriver()
  const physics = internal.physics
  const advance = physics && createPhysicsStepper(core.getModel().parameters.values, dt => physics.evaluate(core, dt))
  internal.physics = undefined // Run physics in our pre-update hook instead of twice per draw.
  let sample = (seconds: number) => driver.update(seconds, 0)
  const pose = {
    mouth: 0, eyeOpen: 1, gazeX: 0, gazeY: 0,
    headX: 0, headY: 0, headZ: 0, bodyX: 0, bodyY: 0, bodyZ: 0, lean: 0,
  }

  function drive(seconds: number) {
    for (const [id, value] of Object.entries(sample(seconds))) core.setParameterValueById(id, value)
  }
  internal.updateNaturalMovements = dt => {
    if (advance) advance(dt / 1000, drive)
    else drive(dt / 1000)
  }
  internal.on('beforeModelUpdate', () => {
    pose.mouth = core.getParameterValueById('ParamMouthOpenY')
    pose.eyeOpen = core.getParameterValueById('ParamEyeOpenL')
    pose.gazeX = core.getParameterValueById('ParamEyeBallX')
    pose.gazeY = core.getParameterValueById('ParamEyeBallY')
    pose.headX = core.getParameterValueById('ParamAngleX2')
    pose.headY = core.getParameterValueById('ParamAngleY2')
    pose.headZ = core.getParameterValueById('ParamAngleZ2')
    pose.bodyX = core.getParameterValueById('ParamBodyAngleX2')
    pose.bodyY = core.getParameterValueById('ParamBodyAngleY2')
    pose.bodyZ = core.getParameterValueById('ParamBodyAngleZ2')
    pose.lean = core.getParameterValueById('Paramdown')
  })

  let zoom = 1
  let x = 0
  let y = 0
  function layout() {
    const { width, height } = renderer.screen
    const size = Math.min(height * 1.98, width * 2.12)
    avatar.scale.set(size * zoom / internal.height)
    avatar.anchor.set(0.5, 0.24)
    avatar.position.set(width * (0.5 + x), height * (0.48 + y))
  }
  const resize = new ResizeObserver(() => {
    renderer.resize(canvas.clientWidth, canvas.clientHeight)
    layout()
  })
  resize.observe(canvas)
  let drag: { x: number, y: number } | null = null
  canvas.onpointerdown = event => {
    if (event.button !== 0) return
    canvas.setPointerCapture(event.pointerId)
    drag = { x: event.clientX, y: event.clientY }
  }
  canvas.onlostpointercapture = () => { drag = null }
  canvas.onpointermove = event => {
    if (!drag || !canvas.hasPointerCapture(event.pointerId)) return
    x = Math.max(-0.46, Math.min(0.46, x + (event.clientX - drag.x) / canvas.clientWidth))
    y = Math.max(-0.52, Math.min(0.52, y + (event.clientY - drag.y) / canvas.clientHeight))
    drag = { x: event.clientX, y: event.clientY }
    layout()
  }

  return {
    setZoom(percent: number, reset = false) {
      if (reset) x = y = 0
      zoom = percent / 100
      layout()
    },
    draw(deltaMs: number, listen: number, speak: number, emotion: Emotion, intensity: number) {
      sample = seconds => driver.update(seconds, speak, emotion, intensity, listen)
      avatar.update(deltaMs)
      renderer.render(stage)
    },
    pose,
    destroy() {
      resize.disconnect()
      avatar.destroy({ texture: true, baseTexture: true })
      renderer.destroy()
    },
  }
}
