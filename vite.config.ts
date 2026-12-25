import { resolve } from 'node:path'
import stylex from '@stylexjs/unplugin'
import { defineConfig, type Plugin, type PreviewServer, type ViteDevServer } from 'vite'
import { POLICY, serveFolder } from './cli/serve.ts'

/** Serves test projects, opened with ?project=<name>, so the app can be tried without a folder picker. */
function devFolders(): Plugin {
  const roots: Record<string, string> = { 'vue-core': 'fixtures/vue-core', 'code-review-tool': '.', scratch: 'fixtures/scratch' }
  const serve = (server: ViteDevServer | PreviewServer) =>
    void server.middlewares.use('/__folder', async (req, res) => {
      const [, name, ...names] = new URL(req.url!, 'http://localhost').pathname.split('/').map(decodeURIComponent)
      if (!Object.hasOwn(roots, name)) return void res.writeHead(410).end()
      await serveFolder(resolve(server.config.root, roots[name]), names, req, res)
    })
  return { name: 'dev-folders', configureServer: serve, configurePreviewServer: serve }
}

function contentPolicy(): Plugin {
  const attrs = { 'http-equiv': 'Content-Security-Policy', content: POLICY }
  return { name: 'content-policy', apply: 'build', transformIndexHtml: () => [{ tag: 'meta', attrs, injectTo: 'head-prepend' }] }
}

// These support light-dark(), so colours don't need a workaround that breaks outside the root element.
const browsers = { chrome: 130 << 16, firefox: 130 << 16, safari: 18 << 16 }

export default defineConfig({
  // Relative addresses, so the built app works in any folder of a site, such as on GitHub Pages.
  base: './',
  plugins: [stylex.vite({ lightningcssOptions: { targets: browsers } }), devFolders(), contentPolicy()],
  server: { port: 5260, strictPort: true, watch: { ignored: ['**/fixtures/**', '**/crates/**', '**/.review/**'] } },
  // Background tasks follow the policy in their own headers, so the preview sends it as a real host should.
  preview: { port: 5261, strictPort: true, headers: { 'Content-Security-Policy': `${POLICY}; frame-ancestors 'none'`, 'X-Content-Type-Options': 'nosniff' } },
  worker: { format: 'es' },
  build: { target: 'es2023', cssTarget: ['chrome130', 'firefox130', 'safari18'], assetsInlineLimit: 0, modulePreload: { polyfill: false } },
  optimizeDeps: { exclude: ['@typescript/typescript-wasip1-wasm'], entries: ['index.html', 'src/**/*.worker.ts'] },
})
