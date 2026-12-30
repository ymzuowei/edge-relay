// Adapted from vfarid/v2ray-worker/src/vless.ts (Vahid Farid, GPLv3).
type Config = { id: Uint8Array, targets: Set<string> }
const hostPattern = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/

export function credentials(uuid?: string, list?: string): Config | undefined {
  if (!uuid || !/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(uuid) || !list) return
  const targets = new Set(list.toLowerCase().split(',').map(s => s.trim()))
  for (const target of targets) {
    const [host, port, extra] = target.split(':')
    if (extra !== undefined || !hostPattern.test(host) || !/^[1-9]\d{0,4}$/.test(port) || +port > 65535) return
  }
  return { id: Uint8Array.from(uuid.replaceAll('-', '').match(/../g)!, s => parseInt(s, 16)), targets }
}

// VLESS v0, no add-ons, TCP only. Incomplete headers need another frame.
export function parse(data: Uint8Array, config: Config) {
  if (data.length < 18) return
  let mismatch = data[0] | data[17]
  for (let i = 0; i < 16; i++) mismatch |= data[i + 1] ^ config.id[i]
  if (mismatch) throw Error()
  if (data.length < 23) return
  if (data[18] !== 1) throw Error()
  const port = data[19] * 256 + data[20]
  const kind = data[21]
  if (kind !== 1 && kind !== 2) throw Error()
  const end = kind === 1 ? 26 : 23 + data[22]
  if (data.length < end) return
  const hostname = kind === 1 ? data.subarray(22, end).join('.')
    : new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data.subarray(23, end)).toLowerCase()
  if (!config.targets.has(hostname + ':' + port)) throw Error()
  return { hostname, port, end }
}

const limit = 1024 * 1024
export function relay(ws: WebSocket, config: Config, dial: (address: SocketAddress) => Socket) {
  let socket: Socket | undefined
  let writer: WritableStreamDefaultWriter<Uint8Array> | undefined
  let stopped = false
  let queued = 0
  let frames = 0
  let prefix = new Uint8Array()
  let chain = Promise.resolve()
  const timer = setTimeout(() => stop(1008), 10000)

  function stop(code: number) {
    if (stopped) return
    stopped = true
    clearTimeout(timer)
    try { ws.close(code) } catch {}
    writer?.releaseLock()
    void socket?.close().catch(() => {})
  }

  async function downstream(tcp: Socket) {
    const reader = tcp.readable.getReader()
    try {
      while (!stopped) {
        const { done, value } = await reader.read()
        if (done) break
        if (ws.readyState !== 1 || ws.bufferedAmount > limit) return stop(1013)
        ws.send(value)
      }
    } finally {
      reader.releaseLock()
    }
    stop(1000)
  }

  async function write(data: Uint8Array) {
    if (stopped) return
    if (!socket) {
      // Only copy header bytes when the request spans messages.
      const prior = prefix.length
      if (prior) {
        const joined = new Uint8Array(Math.min(278, prior + data.length))
        joined.set(prefix)
        joined.set(data.subarray(0, joined.length - prior), prior)
        prefix = joined
      }
      let header
      try { header = parse(prior ? prefix : data, config) }
      catch { return stop(1008) }
      if (!header) {
        if (!prior) prefix = data.slice()
        return
      }
      data = data.subarray(header.end - prior)
      socket = dial({ hostname: header.hostname, port: header.port })
      void socket.closed.catch(() => stop(1011))
      await socket.opened
      if (stopped) return
      clearTimeout(timer)
      writer = socket.writable.getWriter()
      ws.send(new Uint8Array([0, 0]))
      void downstream(socket).catch(() => stop(1011))
    }
    if (data.length) await writer!.write(data)
  }

  ws.addEventListener('message', ({ data }) => {
    if (stopped) return
    if (!(data instanceof ArrayBuffer)) return stop(1003)
    if (!data.byteLength) return
    if (queued + data.byteLength > limit || frames >= 256) return stop(1013)
    queued += data.byteLength
    frames++
    chain = chain.then(() => write(new Uint8Array(data))).catch(() => stop(1011)).finally(() => {
      queued -= data.byteLength
      frames--
    })
  })
  ws.addEventListener('close', () => stop(1000))
  ws.addEventListener('error', () => stop(1011))
}
