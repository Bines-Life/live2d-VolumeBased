import {
  AudioLines, Boxes, Braces, Cable, CircleHelp, Copy, Ear, Maximize, Mic, Minus, Minimize, MonitorSpeaker,
  Palette, Pause, Play, Plus, RotateCcw, Scan, SlidersHorizontal, Smile, Square,
  Upload, Volume2, VolumeX, X, createElement, type IconNode,
} from 'lucide'
import type { ChannelFrame } from './channel'
import type { createStage } from './stage'

export const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
export const button = (id: string) => el<HTMLButtonElement>(id)
export const input = (id: string) => el<HTMLInputElement>(id)

const icons = {
  AudioLines, Boxes, Braces, Cable, CircleHelp, Copy, Ear, Maximize, Mic, Minus, MonitorSpeaker,
  Palette, Play, Plus, RotateCcw, Scan, SlidersHorizontal, Smile, Square, Upload, Volume2, X,
}
document.querySelectorAll<HTMLElement>('[data-icon]').forEach(node => {
  node.replaceWith(createElement(icons[node.dataset.icon as keyof typeof icons]))
})
function iconButton(id: string, label: string, icon: IconNode) {
  const node = button(id)
  if (node.title === label) return
  node.title = label
  node.setAttribute('aria-label', label)
  node.replaceChildren(createElement(icon))
}

export function configureStage(stage: Awaited<ReturnType<typeof createStage>>) {
  function refreshZoom() {
    const percent = Math.round(stage.controls.transform().scale * 100)
    button('smaller').disabled = percent <= 10
    button('bigger').disabled = percent >= 400
    if (el('scale').textContent !== percent + '%') el('scale').textContent = percent + '%'
  }
  function zoom(amount: number) {
    const current = Math.round(stage.controls.transform().scale * 100)
    const percent = amount ? Math.max(10, Math.min(400, current + amount)) : 100
    stage.setZoom(percent, !amount)
    refreshZoom()
  }
  button('smaller').onclick = () => zoom(-10)
  button('bigger').onclick = () => zoom(10)
  button('center').onclick = () => zoom(0)
  el('avatar').onwheel = event => {
    if (event.ctrlKey) return
    event.preventDefault()
    zoom(event.deltaY > 0 ? -10 : 10)
  }

  const area = el('stage')
  const colors = el('colors')
  colors.ontoggle = () => {
    const anchor = button('background').getBoundingClientRect()
    colors.style.left = Math.max(8, anchor.right - colors.offsetWidth) + 'px'
    colors.style.top = anchor.bottom + 8 + 'px'
  }
  colors.querySelectorAll('button').forEach(choice => {
    choice.onclick = () => {
      area.dataset.bg = choice.dataset.bg
      colors.hidePopover()
    }
  })
  let timer: ReturnType<typeof setTimeout>
  area.onpointermove = () => {
    area.classList.remove('quiet')
    clearTimeout(timer)
    if (document.fullscreenElement) timer = setTimeout(() => area.classList.add('quiet'), 2300)
  }
  button('expand').hidden = !document.fullscreenEnabled
  button('expand').onclick = () => document.fullscreenElement ? document.exitFullscreen() : area.requestFullscreen()
  document.onfullscreenchange = () => {
    const full = !!document.fullscreenElement
    iconButton('expand', full ? '退出全屏' : '全屏预览', full ? Minimize : Maximize)
    area.dispatchEvent(new PointerEvent('pointermove'))
  }
  return refreshZoom
}

export function rangeFill(control: HTMLInputElement) {
  const ratio = (control.valueAsNumber - Number(control.min)) / (Number(control.max) - Number(control.min))
  control.style.setProperty('--value', ratio * 100 + '%')
}

export function slider(id: string, apply: (value: number) => void, unit = '') {
  const control = input(id)
  const output = document.querySelector<HTMLOutputElement>('output[for="' + id + '"]')
  const change = () => {
    rangeFill(control)
    apply(control.valueAsNumber)
    if (output) output.value = control.value + unit
    if (id === 'volume') iconButton('mute', control.valueAsNumber ? '静音' : '取消静音',
      control.valueAsNumber ? Volume2 : VolumeX)
  }
  control.oninput = change
  change()
  return (value = control.defaultValue) => {
    control.value = value
    change()
  }
}

export function updateMeter(meter: string, label: string, frame: ChannelFrame) {
  const db = Math.round(frame.db)
  const fill = frame.direct ? frame.level : Math.max(0, (60 + db) / 60)
  const text = frame.direct ? Math.round(fill * 100) + '%' : (db <= -100 ? '−∞' : db) + ' dBFS'
  if (el(label).textContent === text) return
  el(label).textContent = text
  el(meter).style.setProperty('--empty', 100 - fill * 100 + '%')
  el(meter).setAttribute('aria-valuemin', frame.direct ? '0' : '-100')
  el(meter).setAttribute('aria-valuemax', frame.direct ? '100' : '0')
  el(meter).setAttribute('aria-valuenow', String(frame.direct ? Math.round(fill * 100) : db))
  el(meter).setAttribute('aria-valuetext', text)
}

const clock = (t: number) => Math.floor(t / 60) + ':' + String(Math.floor(t % 60)).padStart(2, '0')

/** Cache peaks at the current display width. Never scan the clip every frame. */
export function playerView(demo: Float32Array) {
  const canvas = el<HTMLCanvasElement>('wave')
  const context = canvas.getContext('2d')!
  const seek = input('seek')
  let lastSamples: Float32Array | undefined
  let peaks: number[] = []
  let cursor = -1
  let wasLive = false
  return (frame: ChannelFrame, samples: Float32Array | undefined) => {
    const live = frame.direct || (frame.kind === 'pcm' && frame.status === 'playing')
    const playing = frame.status === 'playing' && !live
    iconButton('play', playing ? '暂停' : '播放', playing ? Pause : Play)
    button('play').disabled = live || frame.status === 'loading'
    button('stop').disabled = !live && (frame.status === 'idle' || frame.kind === 'pcm')
    const duration = frame.duration || 6
    seek.max = String(duration)
    seek.value = String(frame.position)
    seek.disabled = live || frame.status === 'loading'
    const time = live ? '实时' : clock(frame.position) + ' / ' + clock(duration)
    if (time !== el('time').textContent) el('time').textContent = time

    const data = samples ?? demo
    const width = canvas.clientWidth
    const height = canvas.clientHeight
    if (!width || !height) return
    if (lastSamples !== data || canvas.width !== width * 2 || canvas.height !== height * 2) {
      canvas.width = width * 2
      canvas.height = height * 2
      context.scale(2, 2)
      const bars = Math.max(1, Math.floor(width / 5))
      peaks = Array.from({ length: bars }, (_, index) => {
        let peak = 0
        const end = (index + 1) * data.length / bars
        for (let i = Math.floor(index * data.length / bars); i < end; i++) {
          peak = Math.max(peak, Math.abs(data[i]))
        }
        return Math.max(3, Math.min(1, Math.sqrt(peak) * 1.35) * height)
      })
      lastSamples = data
      cursor = -1
    }
    const progress = live ? Math.round(frame.level * peaks.length) : Math.round(frame.position / duration * peaks.length)
    if (cursor === progress && live === wasLive) return
    wasLive = live
    cursor = progress
    context.clearRect(0, 0, width, height)
    peaks.forEach((value, i) => {
      context.fillStyle = i < progress ? '#7459ee' : '#c9c6ea'
      context.beginPath()
      const h = live ? height * 0.5 : value
      context.roundRect(i * width / peaks.length, (height - h) / 2, 3, h, 1.5)
      context.fill()
    })
  }
}

// A decorative waveform behind the model, separate from the two live meters.
const ribbon = Array.from({ length: 120 }, (_, i) => {
  const x = i * 8.5
  const envelope = Math.exp(-(((Math.min(x, 1000 - x) - 155) / 88) ** 2))
  const h = 3 + (12 + 54 * Math.sin(i * 0.38) ** 2 + 16 * Math.sin(i * 0.94) ** 2) * envelope
  return 'M' + x + ' ' + (100 - h) + 'v' + (h * 2)
})
el('ribbon').setAttribute('d', ribbon.join(' '))
