import { EventEmitter, once } from 'node:events'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createServer, preview, type PreviewServer, type ViteDevServer } from 'vite'
import { WebSocket } from 'ws'
import { aiBridge } from '../server/bridge'
import { connectBridge, parseDriveCommand } from '../src/bridge'

it('only accepts nonempty, bounded AI commands', () => {
  for (const json of ['oops', '[]', '{}', 'null', '{"volume":-1}', '{"volume":1.1}', '{"volume":"1"}',
    '{"listen":"0"}', '{"listen":2}', '{"emotion":"unknown"}', '{"stop":false}', '{"volume":1,"url":"oops"}']) {
    expect(parseDriveCommand(json)).toBeNull()
  }
  expect(parseDriveCommand('{"volume":0}')).toEqual({ volume: 0 })
  expect(parseDriveCommand('{"listen":1,"volume":0.3}')).toEqual({ listen: 1, volume: 0.3 })
  expect(parseDriveCommand('{"emotion":"surprised"}')).toEqual({ emotion: 'surprised' })
  expect(parseDriveCommand('{"stop":true}')).toEqual({ stop: true })
})

describe.each(['dev', 'preview'])('%s local bridge', (mode) => {
  let server: ViteDevServer | PreviewServer
  let origin: string
  let endpoint: string
  let audioUrl: string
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
    audioUrl = origin.replace('http:', 'ws:') + '/api/audio'
  })
  afterAll(async () => { await server?.close() })

  it('correlates model replies, blocks untrusted requests and cancels outstanding reads', async () => {
    expect((await fetch(origin + '/api/state', { headers: { Origin: 'https://example.org' } })).status).toBe(403)
    expect((await fetch(origin + '/api/control')).status).toBe(405)
    const receiver = new WebSocket(endpoint, { origin })
    await once(receiver, 'open')
    try {
      const control = (body: string) => fetch(origin + '/api/control', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
      })
      expect((await control('{}')).status).toBe(400)
      expect((await control('{"transform":{"rotation":1e400}}')).status).toBe(400)
      expect((await control('x'.repeat(32769))).status).toBe(413)
      const queries = new Map<string, number>()
      const received = new Promise<void>(resolve => {
        receiver.on('message', raw => {
          const { rpc, op } = JSON.parse(raw.toString())
          queries.set(op, rpc)
          if (queries.size === 2) resolve()
        })
      })
      const model = fetch(origin + '/api/model')
      const patch = control('{"parts":{"hat":1}}')
      await received
      receiver.send(JSON.stringify({ rpc: queries.get('control'), error: '模型不支持' }))
      receiver.send(JSON.stringify({ rpc: queries.get('model'), result: { data: 'x'.repeat(24000) } }))
      expect((await patch).status).toBe(400)
      expect((await (await model).json()).data).toHaveLength(24000)
      const read = fetch(origin + '/api/state')
      await once(receiver, 'message')
      receiver.close()
      expect((await read).status).toBe(409)
    } finally {
      receiver.terminate()
    }
  })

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
    for (const options of [{ origin }, { origin: 'null' }, { headers: { host: 'example.org' } }]) {
      const client = new WebSocket(audioUrl, options)
      const [error] = await once(client, 'error')
      expect(error.message).toContain('403')
    }
    const peer = new WebSocket(audioUrl)
    await once(peer, 'open')
    const closed = once(peer, 'close')
    peer.send(Buffer.alloc(2))
    const [code, reason] = await closed
    expect(code).toBe(1008)
    expect(reason.toString()).toContain('开启 AI 接收')
  })

  it('sends commands and channel-prefixed audio only to the newest receiver', async () => {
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
      const command = JSON.stringify({ volume: 0.4, listen: 0.9, emotion: 'happy' })
      const text = once(client, 'message')
      expect((await post(command)).status).toBe(202)
      expect(await text).toEqual([Buffer.from(command), false])

      const audio = Uint8Array.of(0, 255, 193, 10)
      for (const [index, channel] of ['speak', 'listen'].entries()) {
        const binary = once(client, 'message')
        const result = await fetch(`${origin}/api/${channel}`, {
          method: 'POST', body: audio, headers: { 'Content-Type': 'audio/wav' },
        })
        expect(result.status).toBe(202)
        expect(await binary).toEqual([Buffer.from([index, ...audio]), true])
      }
    } finally {
      first.terminate()
      client.terminate()
    }
  })

  it('decodes both file channels and streams duplex PCM with the newest local client', async () => {
    vi.stubGlobal('window', { location: { href: origin } })
    vi.stubGlobal('WebSocket', class extends WebSocket {
      constructor(url: URL) { super(url, { origin }) }
    })
    const events = new EventEmitter()
    const connection = connectBridge(message => events.emit('data', message), state => events.emit(state))
    const first = new WebSocket(audioUrl)
    let peer: WebSocket | undefined
    try {
      await Promise.all([once(events, 'connected'), once(first, 'open')])
      const replaced = once(first, 'close')
      peer = new WebSocket(audioUrl)
      await Promise.all([replaced, once(peer, 'open')])
      const sample = Uint8Array.of(0, 128, 255, 127)
      for (const channel of ['speak', 'listen']) {
        const received = once(events, 'data')
        await fetch(`${origin}/api/${channel}`, {
          method: 'POST', body: sample, headers: { 'Content-Type': 'application/octet-stream' },
        })
        const [message] = await received
        expect(message.channel).toBe(channel)
        expect(new Uint8Array(await message.audio.arrayBuffer())).toEqual(sample)
      }
      const frame = once(peer, 'message')
      const output = once(events, 'data')
      connection.sendInput(new ArrayBuffer(16 * 1024 + 2))
      connection.sendInput(new ArrayBuffer(3))
      connection.sendInput(sample.buffer)
      peer.send(sample)
      expect(await frame).toEqual([Buffer.from(sample), true])
      const [message] = await output
      expect(message.channel).toBe('pcm')
      expect(new Uint8Array(message.pcm)).toEqual(sample)
    } finally {
      connection.close()
      first.terminate()
      peer?.terminate()
      vi.unstubAllGlobals()
    }
  })

  it('adds prefix 2 to PCM playback and tolerates short bursts but bounds backpressure', async () => {
    const client = new WebSocket(endpoint, { origin })
    const peer = new WebSocket(audioUrl)
    const backlog = vi.spyOn(WebSocket.prototype, 'bufferedAmount', 'get')
    try {
      await Promise.all([once(client, 'open'), once(peer, 'open')])
      backlog.mockReturnValue(20_000)
      const packet = once(client, 'message')
      peer.send(Buffer.alloc(16 * 1024))
      expect(await packet).toEqual([Buffer.concat([Buffer.from([2]), Buffer.alloc(16 * 1024)]), true])
      backlog.mockReturnValue(64_000)
      const closed = once(peer, 'close')
      peer.send(Buffer.alloc(2))
      expect((await closed)[0]).toBe(1013)
    } finally {
      backlog.mockRestore()
      client.terminate()
      peer.terminate()
    }
  })

  it('rejects text, empty, odd and oversized PCM frames on both endpoints', async () => {
    for (const url of [audioUrl, endpoint]) {
      for (const frame of ['text', Buffer.alloc(0), Buffer.alloc(3), Buffer.alloc(16 * 1024 + 2)]) {
        const client = new WebSocket(url, url === endpoint ? { origin } : {})
        await once(client, 'open')
        const closed = once(client, 'close')
        client.send(frame)
        expect((await closed)[0]).toBe(frame.length > 16 * 1024 ? 1009 : 1003)
      }
    }
  })
})
