import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import type { Plugin, PreviewServer, ViteDevServer } from 'vite'
import { WebSocket, WebSocketServer } from 'ws'
import { parseDriveCommand } from '../src/bridge.ts'

const audioLimit = 16 * 1024 * 1024
const commandLimit = 1024

function isLocal(req: IncomingMessage, requireOrigin = false): boolean {
  const { host, origin } = req.headers
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '')) return false
  const secure = 'encrypted' in req.socket && req.socket.encrypted
  const port = req.socket.localPort === (secure ? 443 : 80) ? '' : `:${req.socket.localPort}`
  if (!['localhost', '127.0.0.1', '[::1]'].some(name => host === name + port)) return false
  // Local CLI clients omit Origin. Browser receivers must always prove same origin.
  return origin === `${secure ? 'https' : 'http'}://${host}` || (!requireOrigin && origin === undefined)
}

function reply(res: ServerResponse, status: number, error?: string) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(error ? { error } : { ok: true }))
}

async function deliver(req: IncomingMessage, res: ServerResponse, receiver?: WebSocket) {
  if (!isLocal(req)) return reply(res, 403, '只接受本机同源请求')
  if (req.method !== 'POST') return reply(res, 405, '请使用 POST')
  const audio = req.url === '/api/speak'
  const mime = req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() ?? ''
  const valid = audio ? mime.startsWith('audio/') || mime === 'application/octet-stream' : mime === 'application/json'
  if (!valid) return reply(res, 415, audio ? '请发送二进制音频' : '请发送 JSON 指令')
  if (receiver?.readyState !== WebSocket.OPEN) return reply(res, 409, '请先在页面开启 AI 接收')

  const limit = audio ? audioLimit : commandLimit
  const chunks: Buffer[] = []
  let size = 0
  if (Number(req.headers['content-length']) > limit) return reply(res, 413, '请求过大')
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > limit) {
      req.resume()
      return reply(res, 413, '请求过大')
    }
    chunks.push(chunk)
  }
  const payload = Buffer.concat(chunks)
  if (!size || (!audio && !parseDriveCommand(payload.toString()))) return reply(res, 400, '内容为空或指令无效')
  if (receiver.readyState !== WebSocket.OPEN) return reply(res, 409, '接收端已断开')
  if (receiver.bufferedAmount > audioLimit) return reply(res, 429, '接收端繁忙')
  receiver.send(payload, { binary: audio })
  reply(res, 202)
}

function attach(server: ViteDevServer | PreviewServer) {
  const http = server.httpServer
  if (!http) return
  const sockets = new WebSocketServer({ noServer: true, maxPayload: commandLimit })
  let receiver: WebSocket | undefined
  http.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (req.url !== '/api/receiver') return
    if (!isLocal(req, true)) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      return
    }
    sockets.handleUpgrade(req, socket, head, (client) => {
      // Only the most recently enabled page plays incoming TTS.
      receiver?.close(1000)
      receiver = client
      client.on('error', () => client.terminate())
      client.on('close', () => {
        if (receiver === client) receiver = undefined
      })
    })
  })
  http.once('close', () => {
    for (const client of sockets.clients) client.terminate()
    sockets.close()
  })
  server.middlewares.use((req, res, next) => {
    if (req.url !== '/api/drive' && req.url !== '/api/speak') return next()
    void deliver(req, res, receiver).catch(() => reply(res, 400, '读取请求失败'))
  })
}

export function aiBridge(): Plugin {
  return { name: 'local-ai-bridge', configureServer: attach, configurePreviewServer: attach }
}
