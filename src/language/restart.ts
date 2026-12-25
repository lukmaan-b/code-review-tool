/** A crash inside the compiler leaves it unusable, unlike an ordinary error. */
const crashed = (e: unknown) => e instanceof WebAssembly.RuntimeError || (e instanceof Error && /reactor is unusable/.test(e.message))

/** Calls a provider, starting a new one and trying once more if it crashes. */
export function restarting<T extends object>(create: () => Promise<T>) {
  let provider = create()
  return {
    ready: () => provider,
    async call(method: string, args: unknown[]) {
      for (let attempt = 1; ; attempt++) {
        try {
          return await ((await provider) as Record<string, (...a: unknown[]) => unknown>)[method](...args)
        } catch (e) {
          if (!crashed(e)) throw e
          console.error(`TypeScript crashed in ${method}`, args[0], e)
          provider = create()
          if (attempt === 2) throw new Error('TypeScript crashed on that symbol. It has restarted, so other symbols still work.')
        }
      }
    },
  }
}
