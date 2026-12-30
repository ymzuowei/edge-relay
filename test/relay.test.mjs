import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setImmediate } from 'node:timers/promises'
import { credentials, parse, relay } from '../src/vless.ts'

const id = randomUUID()
const cfg = credentials(id, '192.0.2.10:10002,login.example.invalid:10001')
const head = [0, ...cfg.id, 0, 1, 39]
const ip = [...head, 18, 1, 192, 0, 2, 10]
const name = [...head, 17, 2, 21, ...Buffer.from('login.example.invalid')]

test('fail closed for missing or invalid secrets and non-exact destinations', () => {
  for (const list of [undefined, '', '*:80', 'a:0', 'a:65536','a:80:90']) {
    assert.equal(credentials(id,list),undefined)
  }
  assert.equal(credentials('invalid','a:80'),undefined)
  for (const index of [0,1,17,18,20,21,25]) {
    const bad = Uint8Array.from(ip)
    bad[index] ^= 1
    assert.throws(() => parse(bad,cfg))
  }
  for (const command of [2,3]) assert.throws(() => parse(Uint8Array.from(ip).with(18,command),cfg))
  assert.equal(parse(Uint8Array.from(name),cfg).hostname,'login.example.invalid')
})

function pair() {
  const ws = new EventTarget()
  const sent = [], writes = [], closed = []
  let calls = 0, releases = 0
  Object.assign(ws, {readyState:1, send: b => sent.push([...b]), close: c => closed.push(c)})
  const send = bytes => ws.dispatchEvent(new MessageEvent('message',{data:Uint8Array.from(bytes).buffer}))
  relay(ws,cfg, () => {
    calls++
    return {opened:Promise.resolve(), closed:new Promise(()=>{}),
      readable:new ReadableStream(), writable:new WritableStream({
        async write(b) { await setImmediate(); writes.push([...b]) }
      }), async close() { releases++ }}
  })
  return {ws,send,sent,writes,closed,counts:()=>[calls,releases]}
}

test('split header, ordered first payload, single response and idempotent close', async () => {
  const p = pair()
  for (const b of name.slice(0,-1)) p.send([b])
  p.send([name.at(-1),0,255])
  p.send([128])
  for (let i=0;i<4;i++) await setImmediate()
  assert.deepEqual(p.sent,[[0,0]])
  assert.deepEqual(p.writes,[[0,255],[128]])
  p.ws.dispatchEvent(new Event('close'))
  p.ws.dispatchEvent(new Event('error'))
  assert.deepEqual(p.counts(),[1,1])
  assert.deepEqual(p.closed,[1000])
})

test('no dial for wrong credentials or queue overflow', async () => {
  const p = pair()
  p.send(Uint8Array.from(ip).with(1,ip[1]^1))
  await setImmediate()
  assert.deepEqual(p.closed,[1008])
  assert.deepEqual(p.counts(),[0,0])
  const q = pair()
  q.send(ip)
  q.send(new Uint8Array(1024*1024))
  await setImmediate()
  assert.deepEqual(q.closed,[1013])
  assert.deepEqual(q.counts(),[0,0])
})
