// How a game went on the TV, as its page says once at the end: four whole numbers, and nothing about anybody.
//
//   [pictures painted, the middle gap between two, the gap that 95 of 100 are under (both in ms), how much lighter the scene got]
//
// games/storybook/stage.js counts them. The service writes one line of it.

export const WENT_MAX_BYTES = 64
const MOST = [10_000_000, 250, 250, 4]
const AGAIN_MS = 3_000 // A page says it once a game. Anything quicker isn't one.

export function createWent({ report, now = () => performance.now() }) {
  let last = -Infinity
  // `game` is what the room says was played, never what the page says. True when a line was written.
  return (game, numbers) => {
    if (typeof game !== 'string' || !/^[a-z][a-z0-9-]{1,19}$/.test(game)) return false
    if (!Array.isArray(numbers) || numbers.length !== MOST.length) return false
    if (!numbers.every((n, i) => Number.isInteger(n) && n >= 0 && n <= MOST[i])) return false
    if (now() - last < AGAIN_MS) return false
    last = now()
    const [frames, median, p95, light] = numbers
    report(`gamesTvWent:${game}:frames=${frames}:median=${median}:p95=${p95}:light=${light}`)
    return true
  }
}

export const gameOf = room => {
  const state = room?.getState()
  return state?.game?.kind ?? state?.lastResult?.game ?? null
}
