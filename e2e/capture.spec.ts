import { expect, test } from '@playwright/test'
import { once } from 'node:events'
import { WebSocket } from 'ws'

declare global {
  interface Window {
    captureProbe: {
      source: 'mic' | 'share' | null
      stream: MediaStream | null
      speakerConnections: number
    }
  }
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const probe: Window['captureProbe'] = { source: null, stream: null, speakerConnections: 0 }
    window.captureProbe = probe

    // Never send the test tone to the speakers, even if monitoring regresses.
    AudioNode.prototype.connect = new Proxy(AudioNode.prototype.connect, {
      apply(connect, node, args) {
        if (args[0] instanceof AudioDestinationNode) {
          probe.speakerConnections++
          // Keep the rendering graph live so the analyser still sees actual playback.
          const silence = (args[0] as AudioDestinationNode).context.createGain()
          silence.gain.value = 0
          Reflect.apply(connect, silence, [args[0]])
          return Reflect.apply(connect, node, [silence])
        }
        return Reflect.apply(connect, node, args)
      },
    })

    let context: AudioContext
    async function synthesize(source: 'mic' | 'share') {
      context ??= new AudioContext()
      await context.resume()
      const tone = context.createOscillator()
      const gain = context.createGain()
      const sink = context.createMediaStreamDestination()
      // Peak = RMS * sqrt(2), giving -20 dBFS on mic and -10 dBFS on share.
      gain.gain.value = Math.SQRT2 * (source === 'mic' ? 0.1 : Math.sqrt(0.1))
      tone.connect(gain).connect(sink)
      tone.start()
      if (source === 'share') {
        const canvas = document.createElement('canvas')
        sink.stream.addTrack(canvas.captureStream().getVideoTracks()[0])
      }
      probe.source = source
      probe.stream = sink.stream
      return sink.stream
    }

    // Replace the entire API before the application loads. No native device calls.
    Object.defineProperty(navigator, 'mediaDevices', {
      value: {
        getUserMedia: () => synthesize('mic'),
        getDisplayMedia: () => synthesize('share'),
      },
    })
  })
  await page.goto('/')
  expect(await page.evaluate(() => Object.hasOwn(navigator, 'mediaDevices'))).toBe(true)
})

for (const source of ['mic', 'share'] as const) {
  test(`${source} drives the meter without monitoring and releases tracks on stop and disconnect`, async ({ page }) => {
    const meter = page.locator('#meter')
    const expectedDb = source === 'mic' ? -20 : -10
    for (const action of ['stop', 'disconnect']) {
      await page.locator('#' + source).click()
      await expect.poll(async () => {
        const db = Number(await meter.getAttribute('aria-valuenow'))
        return Math.abs(db - expectedDb)
      }).toBeLessThan(1.5)
      expect(await page.evaluate(() => {
        const { source, stream, speakerConnections } = window.captureProbe
        return {
          source, speakerConnections,
          audio: stream?.getAudioTracks().map(track => track.readyState),
          video: stream?.getVideoTracks().map(track => track.readyState),
        }
      })).toEqual({ source, speakerConnections: 0, audio: ['live'], video: source === 'share' ? ['ended'] : [] })

      if (action === 'stop') await page.locator('#inputStop').click()
      else await page.evaluate(() => {
        // stop() itself never fires "ended". Dispatch it while the tone is still
        // live so the meter can only reset if the application handles the event.
        window.captureProbe.stream!.getAudioTracks()[0].dispatchEvent(new Event('ended'))
      })
      await expect(meter).toHaveAttribute('aria-valuenow', /^-100(?:\.0+)?$/)
      expect(await page.evaluate(() => window.captureProbe.stream!.getTracks()
        .every(track => track.readyState === 'ended'))).toBe(true)
    }
  })
}

test('duplex PCM sends only authorized live input and plays streamed replies', async ({ page, baseURL }) => {
  const client = new WebSocket(baseURL!.replace('http:', 'ws:') + '/api/audio')
  try {
    const frames: Buffer[] = []
    client.on('message', data => frames.push(data as Buffer))
    await once(client, 'open')
    await expect(page.locator('#loading')).toBeHidden({ timeout: 15000 })
    await page.locator('#mic').click()
    await expect(page.locator('#status')).toHaveText('倾听中')
    await page.locator('#ai').click()
    await page.locator('#connect').click()
    await expect(page.locator('#forward')).toBeEnabled()
    expect(frames).toHaveLength(0)
    await page.locator('#forward').check()
    await expect.poll(() => frames.length).toBeGreaterThan(5)
    const chunk = frames.at(-1)!
    expect(chunk.length).toBe(1024)
    let peak = 0
    for (let offset = 0; offset < chunk.length; offset += 2) {
      peak = Math.max(peak, Math.abs(chunk.readInt16LE(offset)))
    }
    expect(peak).toBeGreaterThan(4200)
    expect(peak).toBeLessThan(4900)

    // Feed a louder response back down the same socket. Both sides are live.
    const speech = Buffer.alloc(8000)
    for (let i = 0; i < speech.length; i += 2) speech.writeInt16LE(20000 * Math.sin(i * 0.036), i)
    for (let i = 0; i < 6; i++) client.send(speech)
    await page.waitForFunction(() => window.yumi.state().mouth > 0.9, null, { timeout: 5000 })
    const frame = await page.evaluate(() => window.yumi.state())
    expect(frame.listen).toBeGreaterThan(0.65)
    expect(frame.listen).toBeLessThan(0.85)
    await expect(page.locator('#trackName')).toHaveText('AI 流式语音')
    await expect.poll(() => page.evaluate(() => window.yumi.state().mouth)).toBe(0)
    expect((await page.evaluate(() => window.yumi.state())).listen).toBeGreaterThan(0.6)
    await page.locator('#forward').uncheck()
    await expect(page.locator('#status')).toHaveText('倾听中')
    const count = frames.length
    await page.waitForTimeout(200)
    expect(frames).toHaveLength(count)
  } finally {
    client.terminate()
  }
})
