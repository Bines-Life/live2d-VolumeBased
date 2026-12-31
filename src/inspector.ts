import { createElement, Play, RotateCcw } from 'lucide'
import { button, el, input, rangeFill } from './view'
import type { ControlCommand, Range, Transform } from './control'
import type { Emotion } from './motion'
import type { createStage } from './stage'

type Stage = Awaited<ReturnType<typeof createStage>>
type Snapshot = ReturnType<Stage['state']>
type Tab = 'expressions' | 'transform' | 'parameters' | 'parts'

function node<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', cls = '') {
  const element = document.createElement(tag)
  element.className = cls
  element.textContent = text
  return element
}

function pressed(target: HTMLButtonElement, value: boolean) {
  if (target.ariaPressed !== String(value)) target.ariaPressed = String(value)
}

export function inspector(stage: Stage, apply: (command: ControlCommand) => void,
  settings: () => { emotion: Emotion, intensity: number }) {
  const { model } = stage.controls
  const panel = el('modelPanel')
  const toggle = button('modelToggle')
  const tabs = panel.querySelectorAll<HTMLButtonElement>('[data-tab]')
  const list = el('modelList')
  const filter = input('filterModel')
  const only = button('onlyOverrides')
  const updates: ((state: Snapshot) => void)[] = []
  let tab: Tab = 'expressions'
  let loop = false

  function setOpen(open: boolean) {
    panel.hidden = !open
    el('audioPanel').hidden = open
    pressed(toggle, open)
    if (open) render()
  }
  toggle.onclick = () => setOpen(panel.hidden)
  button('backToAudio').onclick = () => setOpen(false)
  button('releaseModel').onclick = () => apply({ reset: true, transitionMs: 180 })
  tabs.forEach(item => {
    item.onclick = () => {
      tab = item.dataset.tab as Tab
      filter.value = ''
      pressed(only, false)
      render()
    }
  })
  filter.oninput = () => render()
  only.onclick = () => { pressed(only, only.ariaPressed !== 'true'); render() }

  function group(name: string) {
    const title = node('h3', name, 'row')
    const grid = node('div', '', 'choices')
    list.append(title, grid)
    return { title, grid }
  }

  function expressions() {
    if (Object.keys(model.motions).length) {
      const { title, grid } = group('动作')
      const repeat = node('button', '循环', 'repeat')
      pressed(repeat, loop)
      repeat.onclick = () => {
        loop = !loop
        if (stage.controls.motion) stage.controls.motion.loop = loop
        pressed(repeat, loop)
      }
      updates.push(s => {
        if (s.motion) {
          loop = s.motion.loop
          pressed(repeat, loop)
        }
      })
      title.append(repeat)
      grid.classList.add('clips')
      for (const [id, motion] of Object.entries(model.motions)) {
        const play = node('button', motion.name)
        play.title = id + ' · ' + motion.duration + ' 秒'
        play.prepend(createElement(Play))
        play.onclick = () => apply({ motion: stage.controls.motion?.name === id ? null : { name: id, loop } })
        grid.append(play)
        updates.push(s => {
          const active = s.motion?.name === id
          pressed(play, active)
          play.style.setProperty('--played', (active ? s.motion!.time / motion.duration * 100 : 0) + '%')
        })
      }
    }
    const categories = new Map<string, HTMLElement>()
    for (const [name, preset] of Object.entries(model.expressions)) {
      let grid = categories.get(preset.category)
      if (!grid) {
        grid = group(preset.category).grid
        categories.set(preset.category, grid)
      }
      const choice = node('button', name)
      choice.title = preset.parameters.map(p => p.id).join(', ')
      choice.onclick = () => apply({
        expressions: { [name]: !stage.controls.expressions.targets()[name] }, transitionMs: 170,
      })
      grid.append(choice)
      updates.push(s => pressed(choice, !!s.expressions[name]))
    }
    if (!list.childElementCount) {
      list.append(node('p', '未找到预设。用原始模型运行 npm run prepare:assets 后重新加载。'))
    }
  }

  function slider(key: Exclude<Tab, 'expressions'>, id: string, name: string, limits: Range) {
    const row = node('div', '', 'model-value')
    const label = node('label', name)
    const readout = node('input')
    const range = node('input')
    const reset = node('button')
    const camera = key === 'transform'
    const factor = camera && id !== 'rotation' ? 100 : 1
    const valueOf = (s: Snapshot) => key === 'transform' ? Number(s.transform[id as keyof Transform]) : s[key][id]
    const unit = camera ? (id === 'rotation' ? '°' : '%') : ''
    row.dataset.valueId = id
    label.append(node('small', camera ? unit : id))
    range.type = 'range'
    range.id = 'model-range-' + id
    label.htmlFor = range.id
    readout.type = 'number'
    readout.setAttribute('aria-label', name + ' 数值' + unit)
    for (const field of [readout, range]) {
      field.min = String(limits.min * factor)
      field.max = String(limits.max * factor)
      field.step = factor === 100 ? '0.1' : '0.001'
    }
    reset.title = camera ? '恢复默认' : '交回自动控制'
    reset.setAttribute('aria-label', reset.title + ' ' + id)
    reset.append(createElement(RotateCcw))
    const update = (value: number | null) => apply({ [key]: { [id]: value } })
    reset.onclick = () => update(camera ? limits.default : null)
    range.oninput = () => update(range.valueAsNumber / factor)
    readout.onchange = () => {
      if (readout.value && readout.reportValidity()) update(readout.valueAsNumber / factor)
    }
    row.append(label, readout, reset, range)
    list.append(row)
    updates.push(s => {
      const manual = key === 'transform' ? valueOf(s) !== limits.default : id in s.overrides[key]
      reset.disabled = !manual
      row.classList.toggle('manual', manual)
      const n = Number((valueOf(s) * factor).toFixed(camera ? 1 : 3)).toString()
      if (document.activeElement !== readout && readout.value !== n) readout.value = n
      if (range.value !== n) {
        range.value = n
        rangeFill(range)
      }
    })
    rangeFill(range)
  }

  function transform() {
    const names = { x: '水平位置', y: '垂直位置', scale: '缩放', rotation: '旋转', opacity: '不透明度' }
    for (const [id, name] of Object.entries(names)) slider('transform', id, name, model.transform[id as keyof typeof names])
    const { grid } = group('镜像')
    grid.classList.add('mirrors')
    for (const id of ['flipX', 'flipY'] as const) {
      const flip = node('button', id === 'flipX' ? '左右翻转' : '上下翻转')
      flip.onclick = () => apply({ transform: { [id]: !stage.controls.transform()[id] } })
      grid.append(flip)
      updates.push(s => pressed(flip, s.transform[id]))
    }
  }

  function values(key: 'parameters' | 'parts') {
    const search = filter.value.toLowerCase().trim()
    for (const [id, range] of Object.entries(model[key])) {
      const info = model.parameters[id]
      if (![id, range.name, info?.group ?? ''].join(' ').toLowerCase().includes(search)) continue
      slider(key, id, range.name, range)
      const row = list.lastElementChild as HTMLElement
      row.title = [id, info?.group, info?.source, `[${range.min}, ${range.max}]`].filter(Boolean).join(' · ')
      if (only.ariaPressed === 'true') updates.push(s => { row.hidden = !(id in s.overrides[key]) })
    }
    const empty = node('p', '没有符合条件的项目')
    list.append(empty)
    updates.push(() => { empty.hidden = !!list.querySelector('.model-value:not([hidden])') })
  }

  function refresh() {
    if (panel.hidden) return
    const state = stage.state()
    for (const update of updates) update(state)
  }
  function render() {
    updates.length = 0
    list.replaceChildren()
    list.scrollTop = 0
    tabs.forEach(item => pressed(item, item.dataset.tab === tab))
    el('filterBar').hidden = tab === 'transform' || tab === 'expressions'
    if (tab === 'expressions') expressions()
    else if (tab === 'transform') transform()
    else values(tab)
    refresh()
  }

  const dialog = el<HTMLDialogElement>('jsonDialog')
  const json = el<HTMLTextAreaElement>('modelJson')
  const error = el('jsonError')
  const copyLabel = button('copyJson').querySelector('span')!
  button('showJson').onclick = () => {
    const { transform, expressions, motion, overrides } = stage.state()
    const patch: ControlCommand = { reset: true, ...settings(), transform, transitionMs: 180 }
    if (Object.keys(expressions).length) patch.expressions = expressions
    if (Object.keys(overrides.parameters).length) patch.parameters = overrides.parameters
    if (Object.keys(overrides.parts).length) patch.parts = overrides.parts
    if (motion) patch.motion = { name: motion.name, speed: motion.speed, loop: motion.loop }
    json.value = JSON.stringify(patch, null, 2)
    error.hidden = true
    copyLabel.textContent = '复制 JSON'
    dialog.showModal()
  }
  json.oninput = () => { error.hidden = true; copyLabel.textContent = '复制 JSON' }
  button('applyJson').onclick = () => {
    try {
      apply(JSON.parse(json.value))
      dialog.close()
    } catch (e) {
      error.textContent = e instanceof Error ? e.message : '请检查指令格式'
      error.hidden = false
    }
  }
  button('copyJson').onclick = async () => {
    try {
      await navigator.clipboard.writeText(json.value)
      copyLabel.textContent = '已复制'
    } catch {
      json.select()
      copyLabel.textContent = '已选中，请手动复制'
    }
  }
  return refresh
}
