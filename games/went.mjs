// The signed TV submits whole numbers once per game. These contain no player information.
// The common fields are frame count, median gap and p95 gap, both in ms.
// Storybook adds a light setting. Lantern adds its quality setting, max gap and counts,
// median and p95 for input cues and verdicts.

export const WENT_MAX_BYTES = 160
const MOST = [10_000_000, 250, 250, 4]
// Frame and input timings use wall time, including pauses while the display is suspended.
const GAP_MAX = Number.MAX_SAFE_INTEGER
const LANTERN_MOST = [10000, GAP_MAX, GAP_MAX, 3, GAP_MAX, 10000, GAP_MAX, GAP_MAX, 200, 5000, 5000]
const AGAIN_MS = 3_000 // A page says it once a game. Anything quicker isn't one.

export function createWent({ report, now = () => performance.now() }) {
  let last = -Infinity
  // `game` is what the room says was played, never what the page says. True when a line was written.
  return (game, numbers) => {
    if (typeof game !== 'string' || !/^[a-z][a-z0-9-]{1,19}$/.test(game)) return false
    const shape = game === 'lantern' && numbers?.length === LANTERN_MOST.length ? LANTERN_MOST : MOST
    if (!Array.isArray(numbers) || numbers.length !== shape.length) return false
    if (!numbers.every((n, i) => Number.isInteger(n) && n >= 0 && n <= shape[i])) return false
    if (now() - last < AGAIN_MS) return false
    last = now()
    const [frames, median, p95, light, max, cues, cueMedian, cueP95, verdicts, verdictMedian, verdictP95] = numbers
    const metrics = shape === MOST ? `light=${light}`
      : `quality=${light}:max=${max}:cues=${cues}:cueMedian=${cueMedian}:cueP95=${cueP95}:verdicts=${verdicts}:verdictMedian=${verdictMedian}:verdictP95=${verdictP95}`
    report(`gamesTvWent:${game}:frames=${frames}:median=${median}:p95=${p95}:${metrics}`)
    return true
  }
}

export const gameOf = room => {
  const state = room?.getState()
  return state?.game?.kind ?? state?.lastResult?.game ?? null
}
