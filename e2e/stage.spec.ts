import { expect, test, type Page } from '@playwright/test'
import type { ModelInfo, Transform } from '../src/control'

declare global {
  interface Window {
    yumi: { state(): {
      listen: number, speak: number, mouth: number, emotion: string,
      headY: number, headZ: number, bodyY: number, lean: number, gazeY: number,
      ready: boolean, preview: boolean
      transform: Transform, parameters: Record<string, number>, parts: Record<string, number>
      expressions: Record<string, number>, motion: { name: string, time: number } | null
      overrides: { parameters: Record<string, number>, parts: Record<string, number> }
    } }
  }
}

const state = (page: Page) => page.evaluate(() => window.yumi.state())

// A deterministic, non-musical fixture. Duration allows software WebGL to draw several frames.
function tone(amplitude: number, seconds = 6) {
  const count = 16000 * seconds
  const buffer = Buffer.alloc(44 + count * 2)
  buffer.write('RIFF')
  buffer.writeUInt32LE(buffer.length - 8, 4)
  buffer.write('WAVEfmt ', 8)
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(16000, 24)
  buffer.writeUInt32LE(32000, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36)
  buffer.writeUInt32LE(count * 2, 40)
  for (let i = 0; i < count; i++) buffer.writeInt16LE(amplitude * Math.sin(i * Math.PI / 20), 44 + i * 2)
  return buffer
}

async function connect(page: Page) {
  await page.locator('#ai').click()
  await page.locator('#connect').click()
  await expect(page.locator('#ai')).toHaveText('AI 接收中')
  await page.locator('#connection .close').click()
}

test.beforeEach(async ({ page }) => {
  await page.goto('/')
  await expect(page.locator('#loading')).toBeHidden({ timeout: 15000 })
  await expect.poll(async () => Math.abs((await state(page)).headY)).toBeGreaterThan(0.01)
})

test('listening does not open the mouth, simultaneous TTS does, and either side can stop independently',
  async ({ request, page }) => {
    await connect(page)
    const send = (channel: string, amplitude: number) => request.post('/api/' + channel, {
      headers: { 'Content-Type': 'audio/wav' }, data: tone(amplitude, 12),
    })
    expect((await send('listen', 5200)).status()).toBe(202)
    await expect.poll(async () => (await state(page)).listen).toBeGreaterThan(0.65)
    await expect.poll(async () => (await state(page)).lean).toBeGreaterThan(0.1)
    expect((await state(page)).mouth).toBe(0)
    await page.locator('#mute').click()
    expect((await send('speak', 15500)).status()).toBe(202)
    await expect.poll(async () => (await state(page)).mouth).toBeGreaterThan(0.9)
    await expect.poll(async () => (await state(page)).lean).toBeLessThan(0.01)
    const frame = await state(page)
    expect(frame.mouth).toBeCloseTo(frame.speak)
    expect(frame.listen).toBeGreaterThan(0.6)
    expect(frame.listen).toBeLessThan(0.87)
    await expect(page.locator('#status')).toHaveText('边听边说')
    await page.locator('#play').click()
    await expect.poll(async () => (await state(page)).mouth).toBe(0)
    expect((await state(page)).listen).toBeGreaterThan(0.6)
    await page.locator('#play').click()
    await page.locator('#inputStop').click()
    // The next rendered frame must reflect the stop even if playback already resumed.
    await expect.poll(async () => (await state(page)).listen).toBe(0)
    await expect.poll(async () => (await state(page)).mouth).toBeGreaterThan(0.8)
    await page.locator('#stop').click()
    await expect(page.locator('#status')).toHaveText('待机中')
  })

test('silent preview drives the model and yields to manual input, audio and AI', async ({ page, request }) => {
  const preview = page.locator('#preview')
  const sad = page.locator('[data-emotion=sad]')
  await sad.click()
  await preview.click()
  await expect(page.locator('#status')).toHaveText('预览 · 倾听')
  await page.waitForFunction(() => window.yumi.state().lean > 0.08)
  expect((await state(page)).mouth).toBe(0)
  await preview.click()
  await expect(preview).toHaveAttribute('aria-pressed', 'false')
  await expect(sad).toHaveAttribute('aria-pressed', 'true')
  await preview.click()
  await page.locator('[data-emotion=neutral]').click()
  await expect.poll(async () => (await state(page)).preview).toBe(false)
  await preview.click()
  await page.locator('#demo').click()
  await expect(preview).toBeDisabled()
  expect((await state(page)).preview).toBe(false)
  await page.locator('#stop').click()
  await connect(page)
  await preview.click()
  await expect(preview).toHaveAttribute('aria-pressed', 'true')
  expect((await request.post('/api/drive', { data: { emotion: 'surprised' } })).status()).toBe(202)
  await expect(preview).toHaveAttribute('aria-pressed', 'false')
  await expect(page.locator('[data-emotion=surprised]')).toHaveAttribute('aria-pressed', 'true')
})

test('small JSON commands reach Cubism and stale samples decay to silence', async ({ page, request }) => {
  await connect(page)
  const response = await request.post('/api/drive', { data: { volume: 0.85, listen: 0.4, emotion: 'happy' } })
  expect(response.status()).toBe(202)
  await page.waitForFunction(() => window.yumi.state().mouth > 0.45)
  expect((await state(page)).emotion).toBe('happy')
  await expect.poll(async () => (await state(page)).mouth).toBe(0)
  expect((await state(page)).listen).toBe(0)
  await request.post('/api/drive', { data: { stop: true } })
  await expect.poll(async () => (await state(page)).emotion).toBe('neutral')
})

test('model API discovers real limits, applies a whole patch and releases individual overrides', async ({ page, request }) => {
  expect((await request.get('/api/model')).status()).toBe(409)
  await connect(page)
  const query = await request.get('/api/model')
  expect(query.status()).toBe(200)
  const model: ModelInfo = await query.json()
  expect(Object.keys(model.parameters)).toHaveLength(131)
  expect(Object.keys(model.parts)).toHaveLength(62)
  expect(model.parameters.ParamAngleX).toMatchObject({ min: -30, max: 30, source: 'driver' })
  expect(model.parameters.ParamAngleZ2.source).toBe('physics')
  expect(model.expressions['短发1'].exclusive).toBe('发型')
  expect(model.motions.wave.duration).toBe(4.5)
  const send = (data: object) => request.post('/api/control', { data })
  const transform = { x: 0.1, y: -0.03, rotation: 12, scale: 0.85, opacity: 0.8, flipX: true }
  expect((await send({
    transform, expressions: { '短发1': true, '星星眼': true, '漂浮小狗': true },
    parameters: { ParamEyeOpenL: 0, ParamAngleZ2: 12, ParamCheekpuff: 0.7 }, parts: { hat: 0 },
    transitionMs: 180,
  })).status()).toBe(200)
  await expect.poll(async () => (await state(page)).parameters.Paramlonghair).toBe(1)
  await expect(page.locator('#scale')).toHaveText('85%')
  const snapshot = await (await request.get('/api/state')).json()
  expect(snapshot.transform).toMatchObject(transform)
  expect(snapshot.parameters).toMatchObject({
    ParamEyeOpenL: 0, ParamAngleZ2: 12, Paramxiaogou: 1, Paramxingxing: 1,
  })
  expect(snapshot.parameters.ParamCheekpuff).toBeCloseTo(0.7)
  expect(snapshot.parts.hat).toBe(0)
  expect((await send({ transform: { scale: 1.8 }, parameters: { ParamAngleX: 31 } })).status()).toBe(400)
  expect((await state(page)).transform.scale).toBe(0.85)
  expect((await send({ parameters: { NotAParameter: 0 } })).status()).toBe(400)
  expect((await send({ parameters: { ParamEyeOpenL: null }, expressions: { '短发2': true }, volume: 0.8 })).status()).toBe(200)
  await expect.poll(async () => (await state(page)).mouth).toBeGreaterThan(0.5)
  await expect.poll(async () => (await state(page)).parameters.ParamEyeOpenL).toBeGreaterThan(0.4)
  expect((await state(page)).parameters).toMatchObject({ Paramlonghair: 0, Paramlonghair2: 1, ParamAngleZ2: 12 })
  expect((await send({ reset: true, motion: { name: 'wave', speed: 1.5 } })).status()).toBe(200)
  await expect.poll(async () => (await state(page)).parameters.ParamarmupL).toBeGreaterThan(0.8)
  const waving = await state(page)
  expect(waving.motion?.name).toBe('wave')
  expect(waving.parts.hat).toBe(1)
  expect(waving.expressions).toEqual({})
  expect(waving.overrides).toEqual({ parameters: {}, parts: {} })
  expect(waving.transform).toMatchObject({ x: 0, y: 0, rotation: 0, opacity: 1, scale: 1, flipX: false })
  expect((await send({ motion: 'tear' })).status()).toBe(200)
  await expect.poll(async () => (await state(page)).parameters.Paramtear).toBe(1)
  expect((await send({ motion: null })).status()).toBe(200)
  await expect.poll(async () => (await state(page)).parameters.Paramtear).toBe(0)

  // Exercise every ID, including the outputs Cubism's physics normally overwrites.
  const parameters = Object.fromEntries(Object.entries(model.parameters).map(([id, range]) =>
    [id, range.min + (range.max - range.min) * 0.65]))
  const parts = Object.fromEntries(Object.keys(model.parts).map(id => [id, 0.7]))
  expect((await send({ parameters, parts })).status()).toBe(200)
  await expect.poll(async () => (await state(page)).parameters.ParamBreath).toBeCloseTo(0.65, 5)
  const all = await state(page)
  for (const [id, value] of Object.entries(parameters)) expect(all.parameters[id], id).toBeCloseTo(value, 5)
  for (const id of Object.keys(parts)) expect(all.parts[id], id).toBeCloseTo(0.7, 5)
  expect((await send({ parameters: null, parts: null })).status()).toBe(200)
  await expect.poll(async () => (await state(page)).mouth).toBe(0)
})

test('all Yumi presets reach their native parameters', async ({ page, request }) => {
  await connect(page)
  const model: ModelInfo = await (await request.get('/api/model')).json()
  expect(Object.keys(model.expressions)).toHaveLength(17)
  for (const [name, preset] of Object.entries(model.expressions)) {
    const result = await request.post('/api/control', { data: { reset: true, expressions: { [name]: true } } })
    expect(result.status(), name).toBe(200)
    for (const { id, value } of preset.parameters) {
      await expect.poll(async () => (await state(page)).parameters[id], { message: name }).toBeCloseTo(value)
    }
  }
})

test('the model can borrow a channel and return it to continuing voice playback', async ({ page, request }) => {
  await connect(page)
  const patch = (data: object) => request.post('/api/control', { data })
  const reply = await request.post('/api/speak', { headers: { 'Content-Type': 'audio/wav' }, data: tone(15500) })
  expect(reply.status()).toBe(202)
  await expect.poll(async () => (await state(page)).mouth).toBeGreaterThan(0.8)
  expect((await patch({ motion: 'wave', parameters: { ParamMouthOpenY: 0 }, parts: { hat: 0 } })).status()).toBe(200)
  await expect.poll(async () => (await state(page)).mouth).toBe(0)
  expect((await state(page)).speak).toBeGreaterThan(0.8)
  expect((await patch({ parameters: { ParamMouthOpenY: null }, transitionMs: 100 })).status()).toBe(200)
  await expect.poll(async () => (await state(page)).mouth).toBeGreaterThan(0.8)
  const after = await state(page)
  expect(after.motion?.name).toBe('wave')
  expect(after.parts.hat).toBe(0)
  expect((await patch({ reset: true })).status()).toBe(200)
  await expect.poll(async () => (await state(page)).parts.hat).toBe(1)
  expect((await state(page)).mouth).toBeGreaterThan(0.8)
})

test('model panel edits the same state and exports a replayable patch', async ({ page }) => {
  await page.locator('#modelToggle').click()
  await page.getByRole('button', { name: '短发1' }).click()
  await page.getByRole('button', { name: '爱心眼' }).click()
  await page.locator('[data-tab=parameters]').click()
  await page.locator('#filterModel').fill('ParamEyeOpenL')
  await page.locator('#model-range-ParamEyeOpenL').fill('0')
  await page.locator('#onlyOverrides').click()
  await expect(page.locator('.model-value:visible')).toHaveCount(1)
  await page.locator('#showJson').click()
  const editor = page.locator('#modelJson')
  const patch = JSON.parse(await editor.inputValue())
  expect(patch.expressions).toMatchObject({ '短发1': 1, '爱心眼': 1 })
  expect(patch.parameters).toEqual({ ParamEyeOpenL: 0 })
  await editor.fill('{"parts":{"hat":2}}')
  await page.locator('#applyJson').click()
  await expect(page.locator('#jsonError')).toContainText('hat')
  await editor.fill(JSON.stringify({ ...patch, transform: { scale: 1.2 } }))
  await page.locator('#applyJson').click()
  await expect(page.locator('#scale')).toHaveText('120%')
  await page.getByRole('button', { name: '交回自动控制 ParamEyeOpenL' }).click()
  await expect(page.locator('.model-value:visible')).toHaveCount(0)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.locator('[data-tab=parts]').click()
  await page.locator('#filterModel').fill('hat')
  await page.locator('#model-range-hat').fill('0')
  await expect.poll(async () => (await state(page)).parts.hat).toBe(0)
  await page.locator('#releaseModel').click()
  await expect.poll(async () => (await state(page)).parts.hat).toBe(1)
  await expect(page.locator('#stage')).toBeInViewport()
  expect(await page.evaluate(() => document.body.scrollWidth)).toBe(390)
})

test('a lost WebGL context is not advertised as a ready stage', async ({ page }) => {
  const status = await page.evaluate(async () => {
    const canvas = document.querySelector<HTMLCanvasElement>('#avatar')!
    const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl')
    const extension = gl?.getExtension('WEBGL_lose_context')
    if (!extension) return null
    const loss = new Promise<boolean>(resolve => {
      canvas.addEventListener('webglcontextlost', () => resolve(window.yumi.state().ready), { once: true })
    })
    extension.loseContext()
    return await loss
  })
  test.skip(status === null, 'WEBGL_lose_context unavailable')
  expect(status).toBe(false)
  await page.waitForFunction(() => window.yumi.state().ready, null, { timeout: 10000 })
  await page.locator('#preview').click()
  await expect.poll(async () => (await state(page)).lean).toBeGreaterThan(0.05)
})

test('local files, demo and stage controls work with the real model', async ({ page }) => {
  await page.locator('#choose').setInputFiles({ name: '测试语音.wav', mimeType: 'audio/wav', buffer: tone(4000) })
  await expect(page.locator('#trackName')).toHaveText('测试语音.wav')
  await expect.poll(async () => (await state(page)).mouth).toBeGreaterThan(0.5)
  await page.locator('#stop').click()
  await page.locator('#demo').click()
  await expect.poll(async () => (await state(page)).mouth).toBeGreaterThan(0.3)
  await page.locator('#play').click()
  await page.locator('#seek').press('End')
  await expect(page.locator('#time')).toHaveText('0:06 / 0:06')
  await page.locator('#bigger').click()
  await expect(page.locator('#scale')).toHaveText('110%')
  await page.locator('#center').click()
  await expect(page.locator('#scale')).toHaveText('100%')
  await page.locator('#background').click()
  await page.locator('button[data-bg=night]').click()
  await expect(page.locator('#stage')).toHaveAttribute('data-bg', 'night')
  await page.locator('#gain').press('End')
  await expect(page.locator('#gain')).toHaveValue('30')
  await page.locator('#reset').click()
  await expect(page.locator('#gain')).toHaveValue('0')
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.body.scrollWidth)).toBe(390)
  await page.locator('#preview').click()
  await expect(page.locator('#stage')).toBeInViewport({ ratio: 0.95 })
  await page.locator('#endPreview').click()
  await expect(page.locator('#endPreview')).toBeHidden()
})
