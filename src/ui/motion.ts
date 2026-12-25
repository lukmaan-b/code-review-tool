import * as stylex from '@stylexjs/stylex'

// Short, and only for things that appear or change place, so nothing waits for them.
// Moves use `translate`, because a scale would upset the code view's measurements.
const fade = stylex.keyframes({ from: { opacity: 0 } })
const drop = stylex.keyframes({ from: { opacity: 0, translate: '0 -6px' } })
const rise = stylex.keyframes({ from: { opacity: 0, translate: '0 8px' } })
const slide = stylex.keyframes({ from: { opacity: 0, translate: '24px 0' } })
const EASE = 'cubic-bezier(0.2, 0, 0, 1)'

export const motion = stylex.create({
  fade: { animationName: fade, animationDuration: '140ms', animationTimingFunction: 'ease-out' },
  drop: { animationName: drop, animationDuration: '140ms', animationTimingFunction: EASE },
  rise: { animationName: rise, animationDuration: '180ms', animationTimingFunction: EASE },
  slide: { animationName: slide, animationDuration: '220ms', animationTimingFunction: EASE },
  tint: { transitionProperty: 'background-color, color', transitionDuration: '100ms' },
  turn: { transitionProperty: 'rotate', transitionDuration: '140ms', transitionTimingFunction: EASE },
})

export const lessMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches
