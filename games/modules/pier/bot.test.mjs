// How people play Pier Run with a thumb, for the harness in games/try. No tests in here.
//
// They know only what the TV shows, and they're late.

const FIELDS = 6
const [LOG, BRANCH] = [1, 2]

// How often they do nothing at all, the same with something that's easy to see coming, and how far off their moment
// is, in steps of 1/30 s.
const HOW = {
  good: { miss: 0.03, off: 3 },
  normal: { miss: 0.12, off: 6 },
  wanders: { miss: 0.14, off: 6 },
  slow: { miss: 0.24, off: 9 },
  little: { miss: 0.35, off: 11 },
}
const PRESS = 4

export default {
  length: [80, 660],
  button: '.pier-jump',
  pace: { camera: [2, 9], meet: [1, 2], run: [1, 2], rest: [5, 12] },

  choose({ view, me }) {
    if (view.step === 'camera') return view.cameraId === null ? ['thumb', {}] : null
    if (view.step !== 'rest' || view.last) return null
    // The phone counts this down by itself.
    if (me.breath?.run !== view.run) me.breath = { run: view.run, until: Date.now() + view.waitMs + 400 }
    if (Date.now() < me.breath.until) return null
    if (view.role === 'thumb') return me.chance(0.7) ? ['again', {}] : null
    return me.chance(0.2) ? [view.cameraId === null ? 'thumb' : 'again', {}] : null
  },

  async press(hand, action) {
    const button = hand.page.locator('.game-pier button', { hasText: action === 'again' ? 'Run again' : /with my thumb|My turn/ })
    // Somebody else may have been quicker: then it's gone from this phone.
    await hand.tap(button).catch(async error => { if (await button.count() > 0) throw error })
  },

  steer({ frame, state, id, me }) {
    if (state?.step !== 'run' || state.thumb !== id || frame?.[0] !== 2) return null
    const [clock] = frame[1]
    const things = frame[3]
    const how = HOW[me.typeName] ?? HOW.normal
    const thumb = { x: 0, y: 0, down: false }
    if (me.run !== state.run) Object.assign(me, { run: state.run, plans: new Map() })
    for (let i = 0; i < things.length; i += FIELDS) {
      const [n, kind, block, at] = things.slice(i, i + FIELDS)
      if (!me.plans.has(n)) me.plans.set(n, { miss: me.chance(how.miss), off: me.pick(how.off * 2 + 1) - how.off })
      const { miss, off } = me.plans.get(n)
      if (miss) continue
      const until = at + off - clock
      if (kind === LOG && until <= 7 && until > 7 - PRESS) thumb.down = true
      if (kind === BRANCH && until <= 14 && until > -8) thumb.y = 0.75
      if (kind > BRANCH && until <= 22 && until > -8) thumb.x = -block * 0.75
    }
    return thumb
  },
}
