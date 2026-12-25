/** How long a glide takes to cover about two thirds of what's left, in milliseconds. */
const PACE = 55

/** Where a glide is after `elapsed` milliseconds. It slows as it arrives, and ends exactly on the goal. */
export function glide(at: number, goal: number, elapsed: number) {
  const next = goal + (at - goal) * Math.exp(-elapsed / PACE)
  return Math.abs(goal - next) < 0.5 ? goal : next
}
