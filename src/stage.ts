import { Renderer } from '@pixi/core'
import { Container } from '@pixi/display'
import { Live2DModel, type Cubism4InternalModel } from 'pixi-live2d-display/cubism4'
import { MotionDriver, type Emotion } from './motion'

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
  let frame = driver.update(0, 0)
  const pose = { mouth: 0, headY: 0, bodyY: 0 }

  // Yumi routes her head/body angles through physics. This hook runs just before
  // physics, replacing the library's idle breath without suppressing hair motion.
  internal.updateNaturalMovements = () => {
    for (const [id, value] of Object.entries(frame)) core.setParameterValueById(id, value)
  }
  internal.on('beforeModelUpdate', () => {
    pose.mouth = core.getParameterValueById('ParamMouthOpenY')
    pose.headY = core.getParameterValueById('ParamAngleY2')
    pose.bodyY = core.getParameterValueById('ParamBodyAngleY2')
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
      frame = driver.update(deltaMs / 1000, speak, emotion, intensity, listen)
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
