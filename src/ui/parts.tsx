import * as stylex from '@stylexjs/stylex'
import type { ComponentChildren, ComponentType, JSX } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { motion } from './motion.ts'
import { color } from './tokens.stylex.ts'

type ButtonProps = Omit<JSX.IntrinsicElements['button'], 'style' | 'class'> & { pressed?: boolean; look?: stylex.StyleXStyles }

export function Button({ pressed, look, ...rest }: ButtonProps) {
  return <button type="button" aria-pressed={pressed} {...rest} {...stylex.attrs(s.button, motion.tint, pressed && s.pressed, look)} />
}

const ICONS = {
  back: 'M10 3 5 8l5 5',
  forward: 'm6 3 5 5-5 5',
  filter: 'M2.5 4h11M4.5 8h7M6.5 12h3',
  check: 'm3.5 8.5 3 3 6-7',
  close: 'M4 4l8 8M12 4l-8 8',
  down: 'm4 6 4 4 4-4',
  deeper: 'M8 3v10M4 9l4 4 4-4',
  shallower: 'M8 13V3M4 7l4-4 4 4',
  page: 'M3.5 2h9v12h-9zM6 5.500h4M6 8h4M6 10.500h2',
  code: 'm5.500 4.500-3.500 3.500 3.500 3.500M10.500 4.500l3.500 3.500-3.500 3.500',
  graph: 'M2 6.5h4v3H2zM10 2h4v3h-4zM10 11h4v3h-4zM6 8h2M8 3.5V12.5M8 3.5h2M8 12.5h2',
  comment: 'M2.5 3h11v8h-6L4.500 13.500V11h-2z',
} as const
export function Icon({ name }: { name: keyof typeof ICONS }) {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true" {...stylex.attrs(s.icon)}>
      <path d={ICONS[name]} stroke-linejoin="round" stroke-linecap="round" />
    </svg>
  )
}

/** A part that's only downloaded when it's first shown. */
export function later<P extends object>(load: () => Promise<ComponentType<P>>, failed: (e: unknown) => void) {
  let Part: ComponentType<P> | undefined
  return (props: P) => {
    const [, setLoaded] = useState(!!Part)
    useEffect(() => {
      if (!Part)
        load().then(p => {
          Part = p
          setLoaded(true)
        }, failed)
    }, [])
    return Part ? <Part {...props} /> : null
  }
}

/** A list of equal rows that only creates the ones on screen. */
export function VirtualList<T>(props: {
  items: T[]
  row: number
  render: (item: T, index: number) => ComponentChildren
  keyOf: (item: T) => string
  /** Scrolled into view when another item becomes active, but not when the same one moves. */
  active?: number
  /** Names the list being shown. Changing to another list scrolls to the active item again. */
  listKey?: string
  onEnd?: () => void
  label: string
}) {
  const { items, row, render, keyOf, active = -1, listKey = '', onEnd, label } = props
  const ref = useRef<HTMLDivElement>(null)
  const [view, setView] = useState({ top: 0, height: 800 })
  useEffect(() => {
    const e = ref.current!
    const update = () => setView({ top: e.scrollTop, height: e.clientHeight })
    const size = new ResizeObserver(update)
    size.observe(e)
    e.addEventListener('scroll', update, { passive: true })
    return () => size.disconnect()
  }, [])
  const activeKey = items[active] === undefined ? null : `${listKey}:${keyOf(items[active])}`
  const lastActive = useRef<string | null>(null)
  useEffect(() => {
    const e = ref.current!
    if (activeKey === null || activeKey === lastActive.current) return
    lastActive.current = activeKey
    const y = active * row
    if (y < e.scrollTop) e.scrollTop = y
    else if (y + row > e.scrollTop + e.clientHeight) e.scrollTop = y + row - e.clientHeight
  }, [activeKey])
  const first = Math.max(0, Math.floor(view.top / row) - 8)
  const last = Math.min(items.length, Math.ceil((view.top + view.height) / row) + 8)
  useEffect(() => {
    if (last === items.length && items.length) onEnd?.()
  }, [last, items.length])
  return (
    <div ref={ref} role="group" aria-label={label} {...stylex.attrs(s.list)}>
      <div {...stylex.attrs(s.inner(items.length * row))}>
        {items.slice(first, last).map((item, i) => (
          <div key={keyOf(item)} {...stylex.attrs(s.item((first + i) * row, row))}>
            {render(item, first + i)}
          </div>
        ))}
      </div>
    </div>
  )
}

/** Calls back on Escape or a press outside the element. */
export function useDismiss(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const press = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && close()
    const key = (e: KeyboardEvent) => e.key === 'Escape' && close()
    addEventListener('pointerdown', press)
    addEventListener('keydown', key)
    return () => {
      removeEventListener('pointerdown', press)
      removeEventListener('keydown', key)
    }
  }, [open])
  return ref
}

const s = stylex.create({
  button: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    height: 28,
    paddingInline: 8,
    borderWidth: 0,
    borderRadius: 6,
    backgroundColor: { default: 'transparent', ':hover': color.hover },
    color: { default: 'inherit', ':disabled': color.strong },
    cursor: { default: 'pointer', ':disabled': 'default' },
    whiteSpace: 'nowrap',
    outlineOffset: -2,
    outlineWidth: { default: 0, ':focus-visible': 2 }, outlineStyle: 'solid', outlineColor: color.accent,
  },
  pressed: { backgroundColor: color.selected },
  icon: { flexShrink: 0 },
  list: { flexGrow: 1, minHeight: 0, overflowY: 'auto', contain: 'strict', scrollbarWidth: 'thin' },
  inner: (height: number) => ({ position: 'relative', height }),
  item: (top: number, height: number) => ({ position: 'absolute', insetInline: 0, top: 0, transform: `translateY(${top}px)`, height }),
})
