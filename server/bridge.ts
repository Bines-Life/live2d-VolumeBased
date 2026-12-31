import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import type { Plugin, PreviewServer, ViteDevServer } from 'vite'
import { WebSocket, WebSocketServer } from 'ws'
import {
  audioChannels, controlLimit, parseDriveCommand, pcmBacklogLimit, pcmChannel, pcmFrameLimit,
  replyLimit, validPcmSize, type ModelOperation,
} from '../src/bridge.ts'

const audioLimit = 16 * 1024 * 1024
const commandLimit = 1024
const pcmPrefix = Buffer.from([pcmChannel])
type Role = 'receiver' | 'audio'

function isLocal(req: IncomingMessage, role: 'post' | Role = 'post'): boolean {
  const { host, origin } = req.headers
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '')) return false
  const secure = 'encrypted' in req.socket && req.socket.encrypted
  const port = req.socket.localPort === (secure ? 443 : 80) ? '' : `:${req.socket.localPort}`
  if (!['localhost', '127.0.0.1', '[::1]'].some(name => host === name + port)) return false
  // Browser receivers must prove same origin. The duplex PCM endpoint is for local programs.
  if (origin === undefined) return role !== 'receiver'
  return role !== 'audio' && origin === `${secure ? 'https' : 'http'}://${host}`
}

function reply(res: ServerResponse, status: number, error?: string, result?: object) {
  if (res.destroyed || res.writableEnded) return
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(error ? { error } : result ?? { ok: true }))
}

async function deliver(req: IncomingMessage, res: ServerResponse, channel: number, receiver?: WebSocket) {
  if (!isLocal(req)) return reply(res, 403, '只接受本机同源请求')
  if (req.method !== 'POST') return reply(res, 405, '请使用 POST')
  const audio = channel >= 0
  const mime = req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() ?? ''
  const valid = audio ? mime.startsWith('audio/') || mime === 'application/octet-stream' : mime === 'application/json'
  if (!valid) return reply(res, 415, audio ? '请发送二进制音频' : '请发送 JSON 指令')
  if (receiver?.readyState !== WebSocket.OPEN) return reply(res, 409, '请先在页面开启 AI 接收')

  const limit = audio ? audioLimit : commandLimit
  const chunks: Buffer[] = audio ? [Buffer.from([channel])] : []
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

// Model IDs, bounds and actual render state only exist in the enabled browser.
// Keep requests on that receiver's ordered socket, never on the audio connection.
class ModelRequests {
  private sequence = 0
  private pending = new Map<number, {
    receiver: WebSocket
    finish: (status: number, error?: string, result?: object) => void
  }>()

  async send(req: IncomingMessage, res: ServerResponse, op: ModelOperation, receiver?: WebSocket) {
    if (!isLocal(req)) return reply(res, 403, '只接受本机同源请求')
    const method = op === 'control' ? 'POST' : 'GET'
    if (req.method !== method) return reply(res, 405, '请使用 ' + method)
    if (receiver?.readyState !== WebSocket.OPEN) return reply(res, 409, '请先在页面开启 AI 接收')
    let input: unknown
    if (op === 'control') {
      if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
        return reply(res, 415, '请发送 JSON 指令')
      }
      let size = 0
      const chunks: Buffer[] = []
      if (Number(req.headers['content-length']) > controlLimit) return reply(res, 413, '请求过大')
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        size += chunk.length
        if (size > controlLimit) {
          req.resume()
          return reply(res, 413, '请求过大')
        }
        chunks.push(chunk)
      }
      const json = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
      input = JSON.parse(json, (_, v) => {
        if (typeof v === 'number' && !Number.isFinite(v)) throw new Error('数值无效')
        return v
      })
      if (!input || typeof input !== 'object' || Array.isArray(input) || !Object.keys(input).length) {
        return reply(res, 400, '请发送非空控制对象')
      }
    }
    if (receiver.readyState !== WebSocket.OPEN) return reply(res, 409, '接收端已断开')
    if (this.pending.size >= 32 || receiver.bufferedAmount > audioLimit) return reply(res, 429, '接收端繁忙')
    const rpc = ++this.sequence
    const payload = JSON.stringify({ rpc, op, input })
    const finish = (status: number, error?: string, result?: object) => {
      if (!this.pending.delete(rpc)) return
      clearTimeout(timeout)
      reply(res, status, error, result)
    }
    const timeout = setTimeout(() => finish(504, '舞台响应超时'), 3000)
    this.pending.set(rpc, { receiver, finish })
    res.once('close', () => finish(409, '请求已取消'))
    receiver.send(payload, error => { if (error) finish(409, '接收端已断开') })
  }

  receive(receiver: WebSocket, text: string) {
    let message
    try { message = JSON.parse(text) } catch { return false }
    if (!Number.isSafeInteger(message?.rpc)) return false
    const pending = this.pending.get(message.rpc)
    if (pending?.receiver !== receiver) return true // Late reply to a cancelled request.
    if (typeof message.error === 'string') pending.finish(400, message.error)
    else if (message.result && typeof message.result === 'object') pending.finish(200, undefined, message.result)
    else return false
    return true
  }

  close(receiver: WebSocket) {
    for (const request of this.pending.values()) {
      if (request.receiver === receiver) request.finish(409, '接收端已断开')
    }
  }
}

function attach(server: ViteDevServer | PreviewServer) {
  const http = server.httpServer
  if (!http) return
  const sockets = new WebSocketServer({ noServer: true, maxPayload: replyLimit })
  const requests = new ModelRequests()
  const clients: Partial<Record<Role, WebSocket>> = {}
  http.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (req.url !== '/api/receiver' && req.url !== '/api/audio') return
    const role = req.url === '/api/audio' ? 'audio' : 'receiver'
    if (!isLocal(req, role)) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      return
    }
    sockets.handleUpgrade(req, socket, head, (client) => {
      if (role === 'receiver' && clients.receiver) requests.close(clients.receiver)
      clients[role]?.close(1000)
      clients[role] = client
      client.on('error', () => client.terminate())
      client.on('close', () => {
        requests.close(client)
        if (clients[role] === client) delete clients[role]
      })
      client.on('message', (pcm, binary) => {
        if (clients[role] !== client || client.readyState !== WebSocket.OPEN) return
        if (!binary && role === 'receiver' && requests.receive(client, pcm.toString())) return
        if (Buffer.isBuffer(pcm) && pcm.length > pcmFrameLimit) return client.close(1009, '音频帧过大')
        if (!binary || !Buffer.isBuffer(pcm) || !validPcmSize(pcm.length)) {
          return client.close(1003, '请发送 2 至 16384 字节的 PCM16LE 单声道 16 kHz 二进制帧')
        }
        const target = role === 'audio' ? clients.receiver : clients.audio
        if (target?.readyState !== WebSocket.OPEN) {
          if (role === 'audio') client.close(1008, '请先在页面开启 AI 接收')
          return
        }
        if (target.bufferedAmount + pcm.length > pcmBacklogLimit) {
          return clients.audio?.close(1013, '音频积压超过两秒，请按实时速率收发')
        }
        target.send(role === 'audio' ? Buffer.concat([pcmPrefix, pcm]) : pcm)
      })
    })
  })
  http.once('close', () => {
    for (const client of sockets.clients) client.terminate()
    sockets.close()
  })
  server.middlewares.use((req, res, next) => {
    const op = (['model', 'state', 'control'] as const).find(name => req.url === `/api/${name}`)
    if (op) {
      void requests.send(req, res, op, clients.receiver).catch(() => reply(res, 400, '无效的 JSON 指令'))
      return
    }
    const channel = audioChannels.findIndex(name => req.url === `/api/${name}`)
    if (req.url !== '/api/drive' && channel < 0) return next()
    void deliver(req, res, channel, clients.receiver).catch(() => reply(res, 400, '读取请求失败'))
  })
}

export function aiBridge(): Plugin {
  return { name: 'local-ai-bridge', configureServer: attach, configurePreviewServer: attach }
}
