import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { connect, serve } from '../src/core/rpc.ts'

// `serve` keeps a channel open for as long as its worker lives, which would keep this process alive.
const channels: MessageChannel[] = []
const Real = MessageChannel
globalThis.MessageChannel = class extends Real {
  constructor() {
    super()
    channels.push(this)
  }
}
after(() => channels.forEach(c => c.port1.close()))

type Handler = ((e: { data: unknown }) => void) | null
/** A worker that never starts, until a test makes it do something. */
class FakeWorker {
  onmessage: Handler = null
  onmessageerror: Handler = null
  onerror: ((e: { message?: string }) => void) | null = null
  sent: { id: number; method: string }[] = []
  stopped = false
  postMessage(m: { id: number; method: string }) {
    this.sent.push(m)
  }
  terminate() {
    this.stopped = true
  }
}
interface Api {
  add(a: number, b: number): number
  fail(): void
}
const fake = (end?: AbortSignal) => {
  const worker = new FakeWorker()
  return { worker, api: connect<Api>(worker as unknown as Worker, end) }
}

test('answers and errors come back, and a cancelled call never runs', async () => {
  const { port1, port2 } = new MessageChannel()
  const ran: number[] = []
  const target = {
    add: async (a: number, b: number) => (ran.push(a), await new Promise(r => setTimeout(r, 5)), a + b),
    fail: () => { throw new Error('no') },
  }
  serve(target, { oneAtATime: true, port: port2 })
  const end = new AbortController()
  const api = connect<Api>(port1, end.signal)
  const cancel = new AbortController()
  const first = api.add(1, 2)
  const second = api.add(3, 4, cancel.signal)
  cancel.abort()
  await assert.rejects(second, { name: 'AbortError' })
  assert.equal(await first, 3)
  await assert.rejects(api.fail(), /no/)
  assert.deepEqual(ran, [1])
  end.abort()
})

test('a worker that never started fails calls made later too', async () => {
  const { worker, api } = fake()
  const waiting = api.add(1, 2)
  worker.onerror!({})
  await assert.rejects(waiting, /failed to load/)
  await assert.rejects(api.add(1, 2), /failed to load/)
})

test('a worker that has answered keeps going after an error', async () => {
  const { worker, api } = fake()
  const first = api.add(1, 2)
  worker.onmessage!({ data: { id: worker.sent[0].id, value: 3 } })
  assert.equal(await first, 3)
  worker.onerror!({ message: 'odd' })
  const second = api.add(1, 2)
  worker.onmessage!({ data: { id: worker.sent[1].id, value: 3 } })
  assert.equal(await second, 3)
})

test('ending stops the worker and rejects what was waiting', async () => {
  const end = new AbortController()
  const { worker, api } = fake(end.signal)
  const waiting = api.add(1, 2)
  end.abort()
  await assert.rejects(waiting, { name: 'AbortError' })
  await assert.rejects(api.add(1, 2), { name: 'AbortError' })
  assert.equal(worker.stopped, true)
})
