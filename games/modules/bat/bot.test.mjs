// Synthetic gestures for the body bench and thumb controls for the room simulator.

function target(items) {
  return items.find(([, kind, , , left, state]) => !state && kind < 4 && left >= -200)
}

function play({ clock, still, show }) {
  if (clock < 1 || still || !show[0]) return { sits: true }
  const [flight, , items] = show
  const fruit = target(items)
  const obstacle = items.find(([, kind, x, , left, state]) => !state && kind >= 4 && Math.abs(x - flight[0]) < 125 && left > -180 && left < 2100)
  const aim = obstacle ? obstacle[2] + (obstacle[2] >= 480 ? -150 : 150) : fruit?.[2] ?? 480
  const lean = Math.max(-0.65, Math.min(0.65, (aim - flight[0] - flight[2] * 2.8) / 105))
  const time = clock / 30
  const push = time >= 25.15 && time < 28.05 ? time - 25.15 : time >= 47.4 && time < 50.3 ? time - 47.4 : null
  if (push === null) return { sits: true, lean }
  const dy = Math.sin(push * 2 * Math.PI / 1.12) * 27
  return { sits: true, lean, left: [346, 207 - dy], right: [614, 207 - dy] }
}

export default {
  length: [80, 620],
  pace: { camera: [2, 9], rest: [5, 12] },
  person: () => play,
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
    const [flight, , items] = frame[4]
    const fruit = target(items)
    const x = Math.max(-0.7, Math.min(0.7, ((fruit?.[2] ?? 480) - flight[0] - flight[2] * 2.8) / 100))
    const clock = frame[1][0]
    const down = [756, 792, 1422, 1458].some(at => clock >= at && clock < at + 5)
    return { x, y: 0, down }
  },
}
