import { serve } from '../core/rpc.ts'
import { highlight } from './lezer.ts'

const api = {
  highlight,
  /** Its own download, for when a Markdown file is first shown as a page. */
  markdown: async (text: string) => (await import('../markdown/parse.ts')).parse(text),
}
export type HighlightWorker = typeof api
serve(api, { oneAtATime: true })
