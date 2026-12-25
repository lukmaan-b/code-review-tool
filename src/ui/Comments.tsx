import * as stylex from '@stylexjs/stylex'
import { useEffect, useRef, useState } from 'preact/hooks'
import type { Message, Thread } from '../core/contracts.ts'
import { fail, openPath, reply, resolveThread, setScope, threads } from '../state.ts'
import { Button, Icon, useDismiss } from './parts.tsx'
import { motion } from './motion.ts'
import { color } from './tokens.stylex.ts'

export function ThreadView({ thread, moved, right }: { thread: Thread; moved: boolean; right: boolean }) {
  const [open, setOpen] = useState(!thread.resolved)
  useEffect(() => setOpen(!thread.resolved), [thread.resolved])
  if (!open)
    return (
      <div {...stylex.attrs(s.holder, motion.fade, right && s.right)}>
        <Button look={s.closed} onClick={() => setOpen(true)}>
          <Icon name="comment" /> Resolved: {thread.messages[0]?.text.slice(0, 60)}
        </Button>
      </div>
    )
  return (
    <div {...stylex.attrs(s.holder, motion.fade, right && s.right)}>
      <div {...stylex.attrs(s.card)}>
        {moved && <p {...stylex.attrs(s.note)}>The line this was about has changed.</p>}
        {thread.messages.map((m, i) => (
          <MessageView key={i} message={m} />
        ))}
        <Composer
          label="Reply"
          send={text => reply(thread.id, text)}
          extra={
            <Button onClick={() => resolveThread(thread.id, !thread.resolved).catch(fail)} look={s.quiet}>
              {thread.resolved ? 'Reopen' : 'Resolve'}
            </Button>
          }
        />
      </div>
    </div>
  )
}

function MessageView({ message: { author, text, link } }: { message: Message }) {
  const show = async () => {
    await setScope({ kind: 'working' })
    openPath(link!.path, link!.line === undefined ? undefined : link!.line - 1)
  }
  return (
    <div {...stylex.attrs(s.message)}>
      <div {...stylex.attrs(s.author)}>{author}</div>
      <div {...stylex.attrs(s.text)}>{text}</div>
      {link && typeof link.path === 'string' && (
        <button type="button" onClick={show} {...stylex.attrs(s.link)}>
          See the change
        </button>
      )}
    </div>
  )
}

export function NewComment({ right, send, cancel }: { right: boolean; send: (text: string) => Promise<void>; cancel: () => void }) {
  return (
    <div {...stylex.attrs(s.holder, motion.fade, right && s.right)}>
      <div {...stylex.attrs(s.card)}>
        <Composer
          label="Comment"
          focus
          send={send}
          cancel={cancel}
          extra={
            <Button onClick={cancel} look={s.quiet}>
              Cancel
            </Button>
          }
        />
      </div>
    </div>
  )
}

function Composer(props: { label: string; focus?: boolean; send: (text: string) => Promise<void>; cancel?: () => void; extra: preact.ComponentChildren }) {
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const box = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (props.focus) box.current!.focus({ preventScroll: true })
  }, [])
  const send = async () => {
    if (!text.trim() || busy) return
    setBusy(true)
    try {
      await props.send(text.trim())
      setText('')
      setError('')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
    setBusy(false)
  }
  return (
    <div>
      <textarea
        ref={box}
        rows={Math.min(8, text.split('\n').length)}
        placeholder={props.label}
        aria-label={props.label}
        value={text}
        onInput={e => setText(e.currentTarget.value)}
        onKeyDown={e => {
          if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
            e.preventDefault()
            send()
          } else if (e.key === 'Escape') props.cancel?.()
        }}
        {...stylex.attrs(s.input)}
      />
      {error && <p role="alert" {...stylex.attrs(s.error)}>{error}</p>}
      <div {...stylex.attrs(s.actions)}>
        <Button onClick={send} look={text.trim() ? undefined : s.quiet}>
          {busy ? 'Saving' : 'Send'}
        </Button>
        {props.extra}
      </div>
    </div>
  )
}

/** Every open thread, and the way to hand them to an AI tool. */
export function CommentsMenu() {
  const [open, setOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const ref = useDismiss(open, () => setOpen(false))
  const active = threads.value.filter(t => !t.resolved)
  const copy = async () => {
    try {
      const { instructions } = await import('../comments/instructions.ts')
      await navigator.clipboard.writeText(instructions(threads.value))
    } catch (e) {
      return fail(e)
    }
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }
  return (
    <div ref={ref} {...stylex.attrs(s.wrap)}>
      <Button aria-expanded={open} aria-haspopup="true" onClick={() => setOpen(!open)}>
        <Icon name="comment" /> {active.length}
        <span {...stylex.attrs(s.hidden)}> open comments</span>
      </Button>
      {open && (
        <div {...stylex.attrs(s.menu, motion.drop)}>
          <div {...stylex.attrs(s.scroll)}>
            {!active.length && <p {...stylex.attrs(s.note, s.empty)}>{threads.value.length ? 'Every comment is resolved.' : 'Click a line number to write a comment.'}</p>}
            {active.map(t => {
              const last = t.messages.at(-1)
              return (
                <Button
                  key={t.id}
                  look={s.entry}
                  onClick={() => {
                    setOpen(false)
                    openPath(t.path, t.line - 1)
                  }}
                >
                  <span {...stylex.attrs(s.where)}>{t.path.split('/').at(-1)}:{t.line}</span>
                  <span {...stylex.attrs(s.last)}>
                    {last?.author}: {last?.text}
                  </span>
                </Button>
              )
            })}
          </div>
          <Button onClick={copy} look={s.copy}>
            {copied ? 'Copied. Paste it to your AI tool' : 'Copy instructions for your AI tool'}
          </Button>
        </div>
      )}
    </div>
  )
}

const s = stylex.create({
  holder: { position: 'sticky', left: 0, width: 'min(620px, 100%)', paddingBlock: 6, paddingInlineStart: 'calc(var(--gutter) - 12px)', paddingInlineEnd: 12, whiteSpace: 'normal' },
  /** Side by side, comments on the new code sit under the new column. */
  right: { position: 'relative', marginInlineStart: '50%', width: 'min(620px, 50%)' },
  card: { padding: 12, borderWidth: 1, borderStyle: 'solid', borderColor: color.line, borderRadius: 8, backgroundColor: color.raised, fontSize: 13, lineHeight: 1.5 },
  closed: { color: color.quiet, fontSize: 12, maxWidth: '100%', overflow: 'hidden' },
  message: { marginBottom: 10 },
  author: { fontWeight: 600 },
  text: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' },
  link: { padding: 0, borderWidth: 0, backgroundColor: 'transparent', color: color.accent, cursor: 'pointer', textDecorationLine: { default: 'none', ':hover': 'underline' } },
  input: {
    display: 'block',
    width: '100%',
    resize: 'none',
    paddingBlock: 6,
    paddingInline: 10,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: { default: color.line, ':focus': color.accent },
    borderRadius: 6,
    backgroundColor: 'transparent',
    outlineStyle: 'none',
  },
  actions: { display: 'flex', gap: 4, marginTop: 6, marginInlineStart: -8 },
  quiet: { color: color.quiet },
  note: { margin: 0, marginBottom: 8, color: color.quiet, fontSize: 12 },
  empty: { padding: 8 },
  error: { marginBlock: 6, color: color.removedText },
  wrap: { position: 'relative' },
  menu: { position: 'absolute', right: 0, top: 34, zIndex: 20, width: 360, padding: 6, borderWidth: 1, borderStyle: 'solid', borderColor: color.line, borderRadius: 12, backgroundColor: color.raised, boxShadow: '0 8px 28px #00000026' },
  scroll: { maxHeight: 320, overflowY: 'auto' },
  entry: { flexDirection: 'column', alignItems: 'flex-start', gap: 0, width: '100%', height: 'auto', paddingBlock: 6, textAlign: 'start' },
  where: { fontSize: 12, color: color.quiet },
  last: { maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis' },
  copy: { width: '100%', color: color.accent },
  hidden: { position: 'absolute', width: 1, height: 1, overflow: 'hidden', clipPath: 'inset(50%)' },
})
