import * as cubism from 'pixi-live2d-display/cubism4'
import type { Cubism4InternalModel, Cubism4MotionManager, CubismSpec } from 'pixi-live2d-display/cubism4'
import { ModelControls, transformLimits, type ModelInfo } from './control'
import { emotions, type MotionDriver } from './motion'

type Frame = ReturnType<MotionDriver['update']>
// pixi-live2d-display 0.4 exports this constructor at runtime but its
// declarations only expose the entry type through doUpdateParameters.
type Clip = ReturnType<Cubism4MotionManager['createMotion']>
type Entry = Parameters<Clip['doUpdateParameters']>[3]
const { CubismMotionQueueEntry } = cubism as typeof cubism & { CubismMotionQueueEntry: new () => Entry }
type Named = { Id: string, Name: string }
type DisplayInfo = { Parameters: (Named & { GroupId: string })[], ParameterGroups: Named[], Parts: Named[] }
type Physics = { PhysicsSettings: { Output: { Destination: { Id: string } }[] }[] }
type Assets = {
  expressions: { name: string, parameters: {
    Id: string, Value: number, Blend?: 'Add' | 'Multiply' | 'Overwrite'
  }[] }[]
  motions: { name: string, data: CubismSpec.MotionJSON }[]
}

async function read<T>(file: string): Promise<T> {
  const response = await fetch('/models/yumi/yumi.' + file + '.json')
  if (!response.ok) throw new Error('无法加载 ' + file)
  return response.json()
}

function category(name: string) {
  if (/^短发[12]$/.test(name)) return { category: '造型', exclusive: '发型' }
  if (['星星眼', '爱心眼', '蚊香眼'].includes(name)) return { category: '眼睛', exclusive: '眼睛特效' }
  if (['抬手左', '抬手右', '俯身按键'].includes(name)) return { category: '姿势' }
  if (['拿话筒', '眼罩', '漂浮小狗'].includes(name)) return { category: '造型' }
  return { category: '表情' }
}

/** The moc is authoritative for ranges and IDs. Display info supplies human names only. */
export async function bindModel(internal: Cubism4InternalModel, automatic: Frame) {
  const [info, physics, assets] = await Promise.all([
    read<DisplayInfo>('cdi3'),
    read<Physics>('physics3'),
    // Older, manually prepared asset directories may have no action catalog.
    read<Assets>('actions').catch((): Assets => ({ expressions: [], motions: [] })),
  ])
  const core = internal.coreModel
  const { parameters, parts } = core.getModel()
  const ids: string[] = parameters.ids
  const partIds: string[] = parts.ids
  const values: Float32Array = parameters.values
  const opacities: Float32Array = parts.opacities
  const restParts = opacities.slice()
  const last = values.slice()
  const indices = new Map(ids.map((id, i) => [id, i]))
  const outputs = new Set(physics.PhysicsSettings.flatMap(s => s.Output.map(o => o.Destination.Id)))
  const groups = new Map(info.ParameterGroups.map(g => [g.Id, g.Name]))
  const labels = new Map(info.Parameters.map(p => [p.Id, p]))
  const partLabels = new Map(info.Parts.map(p => [p.Id, p.Name]))
  const model: ModelInfo = {
    name: 'Yumi', transform: transformLimits, emotions,
    parameters: Object.fromEntries(ids.map((id, i) => {
      const label = labels.get(id)
      return [id, {
        name: label?.Name ?? id, group: groups.get(label?.GroupId ?? '') ?? '其他',
        min: parameters.minimumValues[i], max: parameters.maximumValues[i], default: parameters.defaultValues[i],
        source: outputs.has(id) ? 'physics' : Object.hasOwn(automatic, id) ? 'driver' : 'model',
      }]
    })),
    parts: Object.fromEntries(partIds.map((id, i) => [id, {
      name: partLabels.get(id) ?? id, min: 0, max: 1, default: restParts[i],
    }])),
    expressions: Object.fromEntries(assets.expressions.map(({ name, parameters }) => [name, {
      ...category(name),
      parameters: parameters.map(p => ({ id: p.Id, value: p.Value, blend: p.Blend ?? 'Add' })),
    }])),
    motions: Object.fromEntries(assets.motions.map(({ name, data }) => [name, {
      name: name === 'wave' ? '挥手' : name === 'tear' ? '流泪' : name,
      duration: data.Meta.Duration, parameters: data.Curves.map(c => c.Id),
    }])),
  }
  const controls = new ModelControls(model)
  const clips = new Map(assets.motions.map(({ name, data }) => {
    const entry = new CubismMotionQueueEntry()
    entry.setStartTime(0)
    entry.setEndTime(data.Meta.Duration)
    const clip = internal.motionManager.createMotion(data, 'manual', { File: name })
    return [name, { entry, clip }]
  }))
  const inputs = ids.map((id, i) => outputs.has(id) ? -1 : i).filter(i => i >= 0)

  function override(afterPhysics: boolean) {
    for (const id of controls.parameters.tracks.keys()) {
      if (outputs.has(id) !== afterPhysics) continue
      const index = indices.get(id)!
      values[index] = controls.parameters.mix(id, values[index])
    }
  }

  function drive(seconds: number, frame: Frame) {
    controls.advance(seconds)
    // Each blend starts from rest on every physics substep. Additive presets
    // must not accumulate across multiple substeps in one display frame.
    for (const i of inputs) values[i] = parameters.defaultValues[i]
    const play = controls.motion
    if (play) {
      const { clip, entry } = clips.get(play.name)!
      const end = model.motions[play.name].duration
      const weight = Math.min(1, play.time / 0.12, (end - play.time) / 0.12)
      clip.doUpdateParameters(core, play.time, weight, entry)
      if (play.name === 'tear') core.setParameterValueById('Paramtear', weight)
    }
    // The two supplied clips include constant eye-open curves. Keep live blinks
    // and voice on top while the motion animates the arm or tear parameters.
    for (const [id, value] of Object.entries(frame)) core.setParameterValueById(id, value)
    for (const [name, track] of controls.expressions.tracks) {
      for (const { id, value, blend } of model.expressions[name].parameters) {
        const base = core.getParameterValueById(id)
        const target = blend === 'Multiply' ? base * value : blend === 'Overwrite' ? value : base + value
        core.setParameterValueById(id, base + (target - base) * track.value)
      }
    }
    override(false)
  }

  function finish() {
    // Physics outputs are writable too. Apply those after interpolation, immediately
    // before Core updates the meshes, and capture values before Pixi restores them.
    override(true)
    for (let i = 0; i < opacities.length; i++) {
      opacities[i] = controls.parts.mix(partIds[i], restParts[i])
    }
    last.set(values)
  }

  function state() {
    return {
      ...controls.state(),
      parameters: Object.fromEntries(ids.map((id, i) => [id, last[i]])),
      parts: Object.fromEntries(partIds.map((id, i) => [id, opacities[i]])),
    }
  }

  return { controls, drive, finish, state }
}
