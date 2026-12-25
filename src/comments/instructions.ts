import type { Thread } from '../core/contracts.ts'

/** What to paste into an AI tool so it can take part in the comments. */
export function instructions(threads: Thread[]) {
  const waiting = threads.filter(t => !t.resolved && t.messages.at(-1)?.author === 'You').length
  return `Please handle my code review comments in .review/comments.json${waiting ? ` (${waiting} waiting for you)` : ''}.

The file looks like this:
{ "threads": [{ "id": "a1", "path": "src/file.ts", "line": 12, "messages": [{ "author": "You", "text": "…" }] }] }

- For each thread that isn't resolved and whose last message is from "You": make the change or answer the question, then add a message to that thread with your name as "author". If you changed code, add "link": { "path": "src/file.ts", "line": 12 } to the message.
- To raise something yourself, add a new thread with a unique "id", the "path", the 1-based "line", and "lineText" set to that line's text.
- Read the file again just before you write it. Keep every existing thread and message, and keep it valid JSON.`
}
