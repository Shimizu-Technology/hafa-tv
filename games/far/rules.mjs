// What a guest from far away may say, and how much of it. The messenger looks at it first, then the relay, and the game
// server a third time, each for itself. So nothing in here may need a home, or even Node.

export const EVENING_MS = 3 * 60 * 60_000
export const MAX_GUESTS = 4
export const MAX_KNOCKS = 3
export const KNOCK_MS = 2 * 60_000
export const GONE_MS = 5 * 60_000 // A guest whose line stays away for so long gives the seat back.
export const MAX_PLACE_LETTERS = 20
export const MAX_SAID_BYTES = 1024
export const MAX_DRAWN_BYTES = 4 * 1024
export const MAX_SAID_A_SECOND = 25
export const MAX_SAID_AT_ONCE = 75 // A line that stops for a moment brings everything together. Over time it's never more.
// From everybody together who isn't in: knocks, and whatever else. More than that isn't looked at and gets no answer.
export const MAX_OUTSIDE_A_SECOND = 2
export const MAX_OUTSIDE_AT_ONCE = 20
export const MAX_BACK_A_SECOND = 0.5 // How often a guest who's in can come back. Everybody at home sees each time.
export const MAX_BACK_AT_ONCE = 5
export const WAVES = Object.freeze(['wave', 'heart', 'laugh', 'star'])
export const WAVE_GAP_MS = 1_000
export const WAVE_ON_TV_MS = 3_000
export const MAX_WAVES_ON_TV = 3
export const HELLO_MS = 4_000 // How long a name stands big on the TV when somebody comes in.
export const HELLO_LEAST_MS = 2_500 // With less than that nobody has read it, and it comes again.
export const HELLO_AGAIN_MS = 10 * 60_000 // Who left and is back sooner was only away for a moment.

export const KEY = /^[0-9a-f]{32}$/

// What a guest can say to the room, with exactly these fields. The room looks at what's in them.
export const SAYS = Object.freeze({
  'set-name': ['name'],
  answer: ['stage', 'choice'],
  'draw-batch': ['stage', 'seq', 'ops'],
  'draw-clear': ['stage'],
  act: ['stage', 'action', 'fields'],
  leave: [],
})

export const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export const isWhole = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max
export const hasExactly = (value, names) =>
  isObject(value) && Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name))
export const bytes = value => new TextEncoder().encode(JSON.stringify(value)).length

export function readThumb(said) {
  if (!hasExactly(said, ['round', 'n', 'x', 'y', 'button'])) return null
  const { round, n, x, y, button } = said
  const thumb = (x === null && y === null) || (isWhole(x, -100, 100) && isWhole(y, -100, 100))
  return thumb && isWhole(round, 1, Infinity) && isWhole(n, 1, Infinity) && isWhole(button, 0, Infinity) ? { round, n, x, y, button } : null
}

export function readDo(said) {
  if (!isObject(said) || typeof said.type !== 'string' || !Object.hasOwn(SAYS, said.type)) return null
  if (!hasExactly(said, ['n', 'type', ...SAYS[said.type]]) || !isWhole(said.n, 0, Infinity)) return null
  const { n, ...command } = said
  return { n, command }
}

// So many at once, and so many a second over time. A clock that goes back gives nothing and takes nothing.
export function createLimit(atOnce, aSecond, now) {
  let used = 0
  let at = now()
  return {
    // Is there room for one more? Then it's counted.
    take() {
      const time = now()
      used = Math.max(0, used - Math.max(0, time - at) * aSecond / 1_000)
      at = time
      if (used + 1 > atOnce) return false
      used += 1
      return true
    },
  }
}

// Is this something a guest's page says at all? The room still decides what it's worth.
export function isSaid(m) {
  if (!isObject(m) || Object.keys(m).length !== 1) return false
  const most = m.do?.type === 'draw-batch' ? MAX_DRAWN_BYTES : MAX_SAID_BYTES
  if (bytes(m) > most) return false
  if (Object.hasOwn(m, 'knock')) {
    const { knock } = m
    return hasExactly(knock, ['name', 'place', 'zone', 'avatar']) && typeof knock.name === 'string' &&
      [knock.place, knock.zone, knock.avatar].every(value => value === null || typeof value === 'string')
  }
  if (Object.hasOwn(m, 'thumb')) return readThumb(m.thumb) !== null
  if (Object.hasOwn(m, 'wave')) return WAVES.includes(m.wave)
  return Object.hasOwn(m, 'do') && readDo(m.do) !== null
}
