// Run after npm run build with SING_BOX pointing to a local sing-box executable.
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import net from 'node:net'
import { mkdirSync, readFileSync } from 'node:fs'
import { randomUUID, randomBytes } from 'node:crypto'
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'

if (!process.env.SING_BOX) throw Error('Set SING_BOX to the sing-box executable')
mkdirSync('.wrangler/tmp', { recursive: true })
const host = '127.0.0.1'
const children = []
const sockets = new Set()
const id = randomUUID()
const target = net.createServer(s => {
  sockets.add(s)
  s.on('error', () => {})
  s.on('close', () => sockets.delete(s))
  if (serverFirst) s.write('hello')
  s.pipe(s)
})
let serverFirst = true
async function listen(s) {
  s.listen(0, host)
  await once(s, 'listening')
  return s.address().port
}
async function start(config) {
  const probe = net.createServer()
  const port = await listen(probe)
  probe.close()
  config.inbounds[0].listen_port = port
  const p = spawn(process.env.SING_BOX, ['run', '-c', 'stdin', '-D', '.wrangler/tmp'],
    { stdio: ['pipe', 'ignore', 'inherit'], windowsHide: true })
  children.push(p)
  p.stdin.end(JSON.stringify(config))
  for (let i = 0; i < 80 && p.exitCode === null; i++) {
    const s = net.connect(port,host)
    try { await once(s,'connect'); return port }
    catch { await sleep(50) }
    finally { s.destroy() }
  }
  throw Error('sing-box startup failed')
}

const port = await listen(target)
const mf = new Miniflare(await convertV4MiniflareOptions({ host, https:true, workers:[{modules: true, scriptPath: 'dist/worker.js',
  compatibilityDate: '2026-04-01',
  bindings: { RELAY_UUID: id, TARGETS: host + ':' + port } }] }))
try {
  const worker = await mf.ready
  const config = JSON.parse(readFileSync('examples/sing-box.json','utf8'))
  const [proxy,edge] = config.outbounds
  assert.equal(config.inbounds[0].listen, host)
  assert.equal(proxy.server, host)
  assert.equal(edge.detour, proxy.tag)
  assert.equal(edge.tls.insecure, undefined)
  const users = [{username:'u', password:'p'}]
  proxy.server_port = await start({
    log: config.log, inbounds: [{type:'socks', listen:host, users}],
    outbounds: [{type:'direct', tag:'local'}],
    route: {rules:[{ip_cidr:[host+'/32'],port:[+worker.port],action:'route',outbound:'local'}, {action:'reject'}]}
  })
  Object.assign(proxy,users[0])
  Object.assign(edge,{server:host,server_port:+worker.port,uuid:id})
  // Miniflare's temporary self-signed certificate, restricted to loopback.
  edge.tls = {enabled:true, insecure:true, server_name:'localhost'}
  config.inbounds[0].users = users
  config.route.rules.splice(0,2,{network:'tcp',ip_cidr:[host+'/32'],port:[port],action:'route',outbound:'edge'})
  const gateway = await start(config)
  for (const mode of ['server','client','server','offline']) {
    serverFirst = mode === 'server'
    if (mode === 'offline') {
      const exited = once(children[0], 'exit')
      children[0].kill()
      await exited
    }
    const s = net.connect(gateway,host)
    s.setTimeout(8000, () => s.destroy(Error('timeout')))
    const stream = s[Symbol.asyncIterator]()
    let buf = Buffer.alloc(0)
    async function read(n) {
      while (buf.length < n) {
        const {value,done} = await stream.next()
        assert(!done, 'unexpected EOF')
        buf = Buffer.concat([buf,value])
      }
      const result = buf.subarray(0,n)
      buf = buf.subarray(n)
      return result
    }
    try {
      s.write(Buffer.from([5,1,2]))
      assert.deepEqual(await read(2),Buffer.from([5,2]))
      s.write(Buffer.from([1,1,117,1,112]))
      assert.deepEqual(await read(2),Buffer.from([1,0]))
      s.write(Buffer.from([5,1,0,1,127,0,0,1,port>>8,port&255]))
      if (mode === 'offline') {
        s.write(Buffer.from('probe'))
        try {
          const response = await read(4)
          if (response[1] === 0) {
            await read(response[3] === 1 ? 6 : 18)
            await read(1)
            assert.fail('unexpected fallback')
          }
        } catch (e) {
          if (e.code !== 'ECONNRESET' && !e.message.includes('unexpected EOF')) throw e
        }
        assert.equal(sockets.size,0)
        console.log('upstream offline: no fallback OK')
        continue
      }
      const response = await read(4)
      assert.equal(response[1],0)
      await read(response[3] === 1 ? 6 : 18)
      if (serverFirst) assert.equal((await read(5)).toString(),'hello')
      const data = randomBytes(65536)
      s.write(data)
      assert.deepEqual(await read(data.length),data)
      console.log(serverFirst ? 'server-first OK' : 'client-first OK')
    } finally { s.destroy() }
    for (let n=0; sockets.size && n<50; n++) await sleep(20)
    assert.equal(sockets.size,0,'target still connected')
  }
} finally {
  for (const p of children) p.kill()
  for (const s of sockets) s.destroy()
  target.close()
  await mf.dispose()
}
