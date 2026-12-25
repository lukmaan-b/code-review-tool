import * as stylex from '@stylexjs/stylex'
import { useState } from 'preact/hooks'
import { hiddenKinds, hideKinds, kinds } from '../state.ts'
import { motion } from './motion.ts'
import { Button, Icon, useDismiss } from './parts.tsx'
import { color } from './tokens.stylex.ts'

/** Chooses which kinds of files the list shows, from the kinds that are there. */
export function KindsMenu() {
  const [open, setOpen] = useState(false)
  const ref = useDismiss(open, () => setOpen(false))
  const { counts } = kinds.value
  const hidden = hiddenKinds.value
  const missing = counts.reduce((n, [kind, files]) => n + (hidden.has(kind) ? files : 0), 0)
  const toggle = (kind: string) => {
    const next = new Set(hidden)
    if (!next.delete(kind)) next.add(kind)
    hideKinds(next)
  }
  const summary = missing ? `${missing} ${missing === 1 ? 'file' : 'files'} hidden` : 'Nothing hidden'
  return (
    <div ref={ref} {...stylex.attrs(s.wrap)}>
      <Button look={[s.trigger, missing > 0 && s.on]} aria-label={`Kinds of files. ${summary}`} title={summary} aria-haspopup="true" aria-expanded={open} disabled={!counts.length} onClick={() => setOpen(!open)}>
        <Icon name="filter" />
      </Button>
      {open && (
        <div role="group" aria-label="Kinds of files" {...stylex.attrs(s.menu, motion.drop)}>
          <div {...stylex.attrs(s.scroll)}>
            {counts.map(([kind, files]) => (
              <Button key={kind} role="checkbox" aria-checked={!hidden.has(kind)} look={[s.kind, hidden.has(kind) && s.quiet]} onClick={() => toggle(kind)}>
                <span {...stylex.attrs(s.check, hidden.has(kind) && s.unchecked)}>
                  <Icon name="check" />
                </span>
                <span {...stylex.attrs(s.name)}>{kind}</span>
                <span {...stylex.attrs(s.quiet)}>{files}</span>
              </Button>
            ))}
          </div>
          <div {...stylex.attrs(s.foot)}>
            <span aria-live="polite" {...stylex.attrs(s.quiet)}>
              {summary}
            </span>
            {hidden.size > 0 && (
              <Button look={s.all} onClick={() => hideKinds(new Set())}>
                Show all
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

const s = stylex.create({
  wrap: { position: 'absolute', top: 3, right: 3 },
  trigger: { height: 24, paddingInline: 6, color: color.quiet },
  on: { color: color.accent },
  menu: { position: 'absolute', left: 0, top: 30, zIndex: 20, width: 250, padding: 6, borderWidth: 1, borderStyle: 'solid', borderColor: color.line, borderRadius: 12, backgroundColor: color.raised, boxShadow: '0 8px 28px #00000026' },
  scroll: { maxHeight: 'min(420px, 60vh)', overflowY: 'auto', scrollbarWidth: 'thin' },
  kind: { width: '100%', height: 30, paddingInline: 10, gap: 9, textAlign: 'start' },
  check: { display: 'flex', color: color.accent },
  unchecked: { visibility: 'hidden' },
  name: { flexGrow: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' },
  quiet: { color: color.quiet, fontVariantNumeric: 'tabular-nums' },
  foot: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', height: 32, marginTop: 6, paddingInlineStart: 10, borderTopWidth: 1, borderTopStyle: 'solid', borderTopColor: color.line, fontSize: 12 },
  all: { height: 24, fontSize: 12, color: color.accent },
})
