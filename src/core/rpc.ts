/** Calls methods on an object in a worker as if it were local. */
type Methods<T> = { [K in keyof T]: T[K] extends (...a: infer A) => infer R ? (...a: A | [...A, AbortSignal]) => Promise<Awaited<R>> : never }

interface Request {
  id: number
  method: string
  args: unknown[]
}
type Reply = { id: number; value: unknown } | { id: number; error: string }

/**
 * Unfinished calls whose `AbortSignal` (passed last) fires are dropped before they start.
 * When `end` fires, the worker is stopped and its unfinished calls are rejected with the signal's reason.
 */
export function connect<T extends object>(worker: Worker | MessagePort, end?: AbortSignal): Methods<T> {
  let next = 0
  let answered = false
  /** Why no more calls can be made. */
  let dead: unknown
  const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: unknown) => void }>()
  const rejectAll = (reason: unknown) => {
    for (const call of waiting.values()) call.reject(reason)
    waiting.clear()
  }
  worker.onmessage = ({ data }: MessageEvent<Reply>) => {
    answered = true
    const call = waiting.get(data.id)
    waiting.delete(data.id)
    if (!call) return
    if ('error' in data) call.reject(new Error(data.error))
    else call.resolve(data.value)
  }
  worker.onmessageerror = () => rejectAll(new Error('A background task sent an answer that couldn’t be read'))
  if ('onerror' in worker)
    worker.onerror = e => {
      const error = new Error(e.message || 'A background task failed to load')
      // Without a single answer it never started, and later calls would wait for ever.
      if (!answered) dead = error
      rejectAll(error)
    }
  end?.addEventListener('abort', () => {
    dead = end.reason
    rejectAll(dead)
    if ('terminate' in worker) worker.terminate()
    else worker.close()
  })
  return new Proxy({} as Methods<T>, {
    get: (_, method: string) =>
      (...args: unknown[]) => {
        const signal = args.at(-1) instanceof AbortSignal ? (args.pop() as AbortSignal) : undefined
        return new Promise((resolve, reject) => {
          if (signal?.aborted) return reject(signal.reason)
          if (dead) return reject(dead)
          const id = next++
          const ports = args.filter(a => a instanceof MessagePort)
          worker.postMessage({ id, method, args } satisfies Request, ports)
          waiting.set(id, { resolve, reject })
          signal?.addEventListener('abort', () => {
            if (!waiting.delete(id)) return
            worker.postMessage({ cancel: id })
            reject(signal.reason)
          })
        })
      },
  })
}

/**
 * Serves an object's methods to `connect`. With `oneAtATime`, calls wait their turn and can be cancelled meanwhile,
 * which suits work that keeps the thread busy.
 */
export function serve(target: object, { oneAtATime = false, port }: { oneAtATime?: boolean; port?: MessagePort } = {}) {
  const line = port ?? (globalThis as unknown as MessagePort)
  const queue: Request[] = []
  const channel = new MessageChannel()
  let busy = false

  async function run({ id, method, args }: Request) {
    try {
      const value = await (target as Record<string, (...a: unknown[]) => unknown>)[method](...args)
      line.postMessage({ id, value } satisfies Reply, { transfer: buffers(value) })
    } catch (e) {
      line.postMessage({ id, error: e instanceof Error ? e.message : String(e) } satisfies Reply)
    }
  }
  // Going through a message lets cancellations that already arrived be handled between calls.
  channel.port1.onmessage = async () => {
    const next = queue.shift()
    if (next) {
      await run(next)
      channel.port2.postMessage(0)
    } else busy = false
  }
  line.onmessage = ({ data }: MessageEvent<Request | { cancel: number }>) => {
    if ('cancel' in data) {
      const at = queue.findIndex(r => r.id === data.cancel)
      if (at >= 0) queue.splice(at, 1)
    } else if (!oneAtATime) run(data)
    else {
      queue.push(data)
      if (!busy) {
        busy = true
        channel.port2.postMessage(0)
      }
    }
  }
}

function buffers(value: unknown): ArrayBuffer[] {
  if (!value || typeof value !== 'object') return []
  return Object.values(value).flatMap(v => (ArrayBuffer.isView(v) ? [v.buffer as ArrayBuffer] : []))
}
