import { once } from 'node:events'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createServer, preview, type PreviewServer, type ViteDevServer } from 'vite'
import { WebSocket } from 'ws'
import { aiBridge } from '../server/bridge'
import { parseDriveCommand } from '../src/bridge'

it('only accepts nonempty, bounded AI commands', () => {
  for (const json of ['oops', '[]', '{}', 'null', '{"volume":-1}', '{"volume":1.1}', '{"volume":"1"}',
    '{"emotion":"unknown"}', '{"stop":false}', '{"volume":1,"url":"oops"}']) {
    expect(parseDriveCommand(json)).toBeNull()
  }
  expect(parseDriveCommand('{"volume":0}')).toEqual({ volume: 0 })
  expect(parseDriveCommand('{"emotion":"surprised"}')).toEqual({ emotion: 'surprised' })
  expect(parseDriveCommand('{"stop":true}')).toEqual({ stop: true })
})

describe.each(['dev', 'preview'])('%s local bridge', (mode) => {
  let server: ViteDevServer | PreviewServer
  let origin: string
  let endpoint: string
  const post = (body: string, headers = {}) => fetch(`${origin}/api/drive`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body,
  })

  beforeAll(async () => {
    const listener = { host: '127.0.0.1', port: 0 }
    const config = { configFile: false as const, plugins: [aiBridge()], logLevel: 'silent' as const }
    server = mode === 'dev'
      ? await (await createServer({ ...config, server: { ...listener, watch: null },
          optimizeDeps: { noDiscovery: true } })).listen()
      : await preview({ ...config, preview: listener, build: { outDir: '.' } })
    const address = server.httpServer?.address()
    if (!address || typeof address === 'string') throw new Error('Vite listener missing')
    origin = `http://127.0.0.1:${address.port}`
    endpoint = origin.replace('http:', 'ws:') + '/api/receiver'
  })
  afterAll(async () => { await server?.close() })

  it('requires an enabled receiver and blocks foreign origins', async () => {
    expect((await post('{"volume":1}')).status).toBe(409)
    expect((await post('{"volume":1}', { Origin: 'https://example.org' })).status).toBe(403)
    for (const options of [
      {},
      { origin: 'https://example.org' },
      { origin: 'http://example.org', headers: { host: 'example.org' } },
    ]) {
      const client = new WebSocket(endpoint, options)
      const [error] = await once(client, 'error')
      expect(error.message).toContain('403')
    }
  })

  it('sends commands and unmodified audio only to the newest receiver', async () => {
    const first = new WebSocket(endpoint, { origin })
    await once(first, 'open')
    const replaced = once(first, 'close')
    const client = new WebSocket(endpoint, { origin })
    try {
      await once(client, 'open')
      await replaced
      expect((await post('{}')).status).toBe(400)
      expect((await post('x'.repeat(1025))).status).toBe(413)
      expect((await post('{"volume":1}', { 'Content-Type': 'text/plain' })).status).toBe(415)
      const command = JSON.stringify({ volume: 0.4, emotion: 'happy' })
      const text = once(client, 'message')
      expect((await post(command)).status).toBe(202)
      expect(await text).toEqual([Buffer.from(command), false])

      const audio = Uint8Array.of(0, 255, 193, 10)
      const binary = once(client, 'message')
      const result = await fetch(`${origin}/api/speak`, {
        method: 'POST', body: audio, headers: { 'Content-Type': 'audio/wav' },
      })
      expect(result.status).toBe(202)
      expect(await binary).toEqual([Buffer.from(audio), true])
    } finally {
      first.terminate()
      client.terminate()
    }
  })
})
