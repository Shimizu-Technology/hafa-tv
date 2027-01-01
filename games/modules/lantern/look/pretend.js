// Pretend data for the studio: fifteen seconds of Market Pier with every move in it, in the shape the live game sends (run.mjs, show()).
const TABLE = [[0, 11], [16, 13], [34, 16], [52, 18], [60, 19]]
export function distanceAt(seconds) {
  let sum = 0
  for (let i = 1; i < TABLE.length; i++) {
    const [a, va] = TABLE[i - 1], [b, vb] = TABLE[i], t = Math.min(seconds, b) - a
    if (t <= 0) break
    sum += va * t + (vb - va) * t * t / (2 * (b - a))
  }
  return sum
}
const open = 0, block = 1, jump = 2, duck = 3
// at, left, middle, right, lane of the reward, a spark
export const ROWS = [
  [2.3, jump, jump, jump, 1, 1], [4.0, open, block, open, 0, 0], [5.6, duck, duck, duck, 0, 1], [7.3, block, open, open, 2, 0], [8.7, open, open, block, 1, 0],
  [10.9, open, block, open, 2, 0], [13.2, jump, jump, jump, 1, 0], [15.0, duck, duck, duck, 1, 1], [16.9, block, open, block, 1, 0], [19.0, open, jump, open, 1, 1],
].map(([at, l, m, r, reward, spark], i) => ({ id: i + 1, at: at * 1000, lanes: [l, m, r], reward, spark }))

// What the runner does, as the camera would tell it: lane changes, jumps, ducks, raised arms, and one mistake.
const LANES = [[0, 1], [3.45, 0], [6.75, 1], [9.9, 1]], JUMPS = [2.08, 12.98], DUCKS = [[5.28, 5.98], [14.7, 15.4]], FLARE = [8.95, 9.75], HIT = 10.9
const INTENTS = [[2.07, 3], [3.40, 1], [5.26, 4], [6.70, 2], [8.90, 5], [12.97, 3], [14.68, 4]]
const last = (list, t) => list.reduce((found, one) => t >= one[0] ? one : found, list[0])

export function frameAt(ms, { clean = false, people = 1, only = null } = {}) {
  const t = ms / 1000, hurt = !clean && t >= HIT + 0.03
  const cleared = ROWS.filter(row => row.at + 110 < ms).length, sparks = Math.min(2, ROWS.filter(row => row.spark && row.at + 110 < ms).length), flared = t > FLARE[0] + 0.3
  const streak = hurt ? ROWS.filter(row => row.at + 110 < ms && row.at > HIT * 1000).length : cleared
  const rows = (only ? [{ id: 1, at: 4400, lanes: { rail: [jump, jump, jump], beam: [duck, duck, duck], stack: [open, block, open] }[only], reward: 0, spark: 1 }] : ROWS).filter(row => row.at > ms - 840 && row.at < ms + 6400).slice(0, 5).map(row => {
    const done = row.at + 110 < ms, miss = !clean && Math.abs(row.at / 1000 - HIT) < 0.01 && ms > row.at + 25
    return [row.id, row.at, ...row.lanes, row.reward, row.spark, 0, miss ? 2 : done ? 1 : 0, done && row.spark ? 2 : 0, Math.round(distanceAt(row.at / 1000) * 100), row.id, 0, 0]
  })
  const runner = [hurt ? 2 : 3, cleared * 140, streak, last(LANES, t)[1], DUCKS.some(([a, b]) => t >= a && t < b) ? 1 : 0, flared ? 0 : sparks, flared && !hurt ? 1 : 0, 0, 0, rows, JUMPS.filter(at => t >= at).length, 0, null]
  // The second runner keeps to the right-hand lane and never gets hurt.
  const second = people > 1 ? runner.map((one, i) => i === 0 ? 3 : i === 3 ? 2 : one) : null
  return [0, Math.round(distanceAt(Math.max(0, t)) * 100), second ? [runner, second] : [runner], ms]
}
export function intentsBetween(a, b) { return INTENTS.filter(([t]) => t * 1000 > a && t * 1000 <= b).map(([, code]) => code) }

// One picture as the TV page would hand it to a painter.
export function pictureAt(ms, at = ms, options) {
  const tick = 1000 / 30, a = Math.floor(ms / tick) * tick, from = frameAt(a, options), to = frameAt(a + tick, options)
  return { from, to, newest: to, mix: (ms - a) / tick, ms, at, isStill: false }
}
