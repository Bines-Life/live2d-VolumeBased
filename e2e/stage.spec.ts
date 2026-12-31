import { expect, test, type Page } from '@playwright/test'

declare global {
  interface Window {
    yumi: { state(): {
      listen: number, speak: number, mouth: number, emotion: string,
      headY: number, bodyY: number, ready: boolean
    } }
  }
}

const state = (page: Page) => page.evaluate(() => window.yumi.state())

// A deterministic, non-musical fixture. Duration allows software WebGL to draw several frames.
function tone(amplitude: number) {
  const count = 16000 * 6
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
  await expect(page.locator('#ai')).toHaveText('AI 已连接')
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
      headers: { 'Content-Type': 'audio/wav' }, data: tone(amplitude),
    })
    expect((await send('listen', 5200)).status()).toBe(202)
    await expect.poll(async () => (await state(page)).listen).toBeGreaterThan(0.65)
    expect((await state(page)).mouth).toBe(0)
    await page.locator('#mute').click()
    expect((await send('speak', 15500)).status()).toBe(202)
    await expect.poll(async () => (await state(page)).mouth).toBeGreaterThan(0.9)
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
    await expect.poll(async () => (await state(page)).mouth).toBeGreaterThan(0.8)
    expect((await state(page)).listen).toBe(0)
    await page.locator('#stop').click()
    await expect(page.locator('#status')).toHaveText('待机中')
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
})
