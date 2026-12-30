/*! EdgeRelay, adapted from vfarid/v2ray-worker, Copyright 2024 Vahid Farid, GPLv3 */
import { connect } from 'cloudflare:sockets'
import { credentials, relay } from './vless.ts'

interface Env {
  RELAY_UUID?: string
  TARGETS?: string
}

export default {
  fetch(request: Request, env: Env): Response {
    const url = new URL(request.url)
    if (url.protocol !== 'https:' || url.pathname !== '/vless-ws' ||
        request.method !== 'GET' || request.headers.get('Upgrade')?.toLowerCase() !== 'websocket' ||
        request.headers.has('Sec-WebSocket-Protocol')) {
      return new Response(null, { status: 404 })
    }
    const config = credentials(env.RELAY_UUID, env.TARGETS)
    if (!config) return new Response(null, { status: 503 })

    const [client, server] = Object.values(new WebSocketPair())
    server.binaryType = 'arraybuffer'
    server.accept()
    relay(server, config, connect)
    return new Response(null, { status: 101, webSocket: client })
  }
}
