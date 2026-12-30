// Synthetic gestures for the body bench and thumb controls for the room simulator.

const clamp = (n, low, high) => Math.max(low, Math.min(high, n))

function target(items, lowOnly = false) {
  return items.find(([, kind, , y, left, state]) => !state && kind < 4 && left >= -180 && (!lowOnly || y >= 371))
}

// A pilot sees only the last TV frame. Tests can delay that frame and the separately sampled body poses.
export function pilot(style = 'good', sits = true) {
  let flapAt = -Infinity
  return ({ clock, still, show }) => {
    if (clock < 1 || still || !show[0] || style === 'idle') return { sits }
    const [flight, , items, , hint] = show
    const ms = clock * 1000 / 30
    const fruit = target(items, style === 'low')
    const obstacle = items.find(([, kind, x, y, left, state]) => !state && kind >= 4
      && Math.abs(x - flight[0]) < 111 && Math.abs(y - flight[1]) < 86 && left > -200 && left < 1550)
    const following = fruit && target(items.slice(items.indexOf(fruit) + 1))
    const aim = obstacle ? obstacle[2] + (flight[0] >= obstacle[2] ? 139 : -139) : fruit?.[2] ?? 480
    const practiced = style === 'good'
    const error = aim - flight[0] - flight[2] * (practiced ? 2.8 : 2.5)
    const lean = style === 'wild' || Math.abs(error) < 14 ? 0
      : Math.sign(error) * clamp(0.20 + Math.abs(error) / (practiced ? 250 : 220), 0, practiced ? 0.66 : 0.56)
    if (style === 'low') return { sits, lean }

    const next = fruit && practiced && fruit[4] < 1050 && Math.abs(fruit[3] - flight[1]) < 50
      ? following ?? fruit : fruit
    const height = next && practiced && clock >= 1920 ? clamp(next[3], 318, 370) : next?.[3]
    const flapGap = style === 'wild' ? 1030 : practiced ? 1750 : 1720
    if (ms - flapAt >= flapGap && (style === 'wild' || hint === 1)) flapAt = ms
    const p = (ms - flapAt) / (practiced ? 720 : 900)
    if (p < 1) {
      const angle = 43 + 31 * Math.sin(p * Math.PI)
      return { sits, lean, left: [346, 327 - angle * 2.5], right: [614, 327 - angle * 2.5] }
    }
    const restLow = practiced && hint !== 1 && (clock < 99 || (height > 360 && flight[1] > 380))
    if ((style !== 'wild' && hint === -1) || restLow) return { sits, lean }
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
