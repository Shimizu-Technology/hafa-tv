// Synthetic gestures for the body bench and thumb controls for the room simulator.

const clamp = (n, low, high) => Math.max(low, Math.min(high, n))

function target(items, lowOnly = false) {
  return items.find(([, kind, , y, left, state]) => !state && kind < 4 && left >= -180 && (!lowOnly || y >= 371))
}

// A pilot sees only the last TV frame. Tests can delay that frame and the separately sampled body poses.
export function pilot(style = 'good', sits = true) {
  let flapAt = -Infinity
  let rested = false
  return ({ clock, still, show }) => {
    if (clock < 1 || still || !show[0] || style === 'idle') return { sits }
    const [flight, , items, , hint] = show
    const ms = clock * 1000 / 30
    const fruit = target(items, style === 'low')
    const obstacle = items.find(([, kind, x, y, left, state]) => !state && kind >= 4
      && Math.abs(x - flight[0]) < 111 && Math.abs(y - flight[1]) < 86 && left > -200 && left < 1550)
    const aim = obstacle ? obstacle[2] + (flight[0] >= obstacle[2] ? 139 : -139) : fruit?.[2] ?? 480
    const error = aim - flight[0] - flight[2] * (style === 'good' ? 5.0 : 2.5)
    const lean = style === 'wild' || Math.abs(error) < 14 ? 0
      : Math.sign(error) * clamp(0.20 + Math.abs(error) / (style === 'good' ? 162 : 220), 0, style === 'beginner' ? 0.56 : 0.84)
    if (style === 'low') return { sits, lean }

    const next = fruit && style === 'good' && fruit[4] < 1050 && Math.abs(fruit[3] - flight[1]) < 50
      ? target(items.slice(items.indexOf(fruit) + 1)) ?? fruit : fruit
    const depth = next ? next[3] - flight[1] : 0
    const until = next?.[4] ?? Infinity
    const nextHigh = style === 'beginner' ? hint === 1 : depth < -33 && until < 2900
    if (ms - flapAt >= (style === 'beginner' ? 1720 : 1030) && (style === 'wild' || nextHigh)) flapAt = ms
    const p = (ms - flapAt) / 900
    if (p < 1) {
      rested = false
      const angle = 43 + 31 * Math.sin(p * Math.PI)
      return { sits, lean, left: [346, 327 - angle * 2.5], right: [614, 327 - angle * 2.5] }
    }
    if (style === 'good' && ((!next && flight[1] > 355) ||
      (until < 3000 && (depth > (rested ? 7 : 33) || (flight[1] > 397 && next?.[3] > 388))))) {
      rested = true
      return { sits, lean }
    }
    if (style === 'beginner' && hint === -1) return { sits, lean }
    rested = false
    return { sits, lean, left: [340, 202], right: [620, 202] }
  }
}

export default {
  length: [80, 620],
  pace: { camera: [2, 9], rest: [5, 12] },
  person: () => pilot(),
  choose({ view, me }) {
    if (view.step === 'camera') return view.cameraId === null ? ['thumb', {}] : null
    if (view.step !== 'rest' || view.last || view.waitMs > 0) return null
    return me.chance(0.5) ? [view.body.role === 'thumb' ? 'again' : 'thumb', {}] : null
  },
  async press(hand, action) {
    const button = hand.page.locator('.game-bat button', { hasText: action === 'again' ? 'Play again' : /my thumb|My turn/ })
    await hand.tap(button).catch(async error => { if (await button.count() > 0) throw error })
  },
  steer({ frame, state, id }) {
    if (state?.step !== 'play' || state.thumb !== id || frame?.[0] !== 2) return null
    const [flight, , items, , hint] = frame[4]
    const fruit = target(items)
    const x = clamp(((fruit?.[2] ?? 480) - flight[0] - flight[2] * 2.8) / 180, -0.55, 0.55)
    const clock = frame[1][0]
    const down = hint === 1 && clock % 101 < 6
    return { x, y: hint === -1 ? 0.6 : 0, down }
  },
}
