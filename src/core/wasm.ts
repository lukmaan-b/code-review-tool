/** Downloads and compiles WebAssembly, also from a host that sends it with the wrong content type. */
export async function loadWasm(url: string | URL): Promise<WebAssembly.Module> {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Part of the app couldn’t be downloaded (${response.status})`)
  if (/^application\/wasm/i.test(response.headers.get('content-type') ?? '')) return WebAssembly.compileStreaming(response)
  return WebAssembly.compile(await response.arrayBuffer())
}
