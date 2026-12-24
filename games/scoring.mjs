// Shared scoring, grace-window and standings helpers for Picture Match-Up and Draw and Guess.
//
// Rules:
// - Answer acceptance deadline = displayEndsAt + 750 ms on the server's monotonic clock.
// - Kids' pack: 10, 6, 3 or 1 points for 1st to 4th try; no speed bonus.
// - Word packs: 10 + ceil(5 * clampedTimeLeft / fullTime), clamped to 0..fullTime -> 10..15 points.
// - Drawing: 10 points to the drawer if at least one guesser gets it right.
// - Standings: sorted by score descending, then joining order; equal scores share a place (1, 1, 3).

export const ANSWER_GRACE_MS = 750
export const KIDS_TRY_POINTS = Object.freeze([10, 6, 3, 1])
export const WORD_BASE_POINTS = 10
export const WORD_MAX_BONUS = 5
export const DRAWER_POINTS = 10
export const MAX_IDLE_ROUNDS = 3

export function scoreKidsAnswer(priorWrongTries) {
  if (!Number.isInteger(priorWrongTries) || priorWrongTries < 0 || priorWrongTries >= KIDS_TRY_POINTS.length) {
    throw new RangeError(`Invalid wrong try count: ${priorWrongTries}`)
  }
  return KIDS_TRY_POINTS[priorWrongTries]
}

export function scoreWordAnswer(now, displayEndsAt, fullDurationMs) {
  if (!Number.isFinite(fullDurationMs) || fullDurationMs <= 0) {
    throw new RangeError(`Invalid fullDurationMs: ${fullDurationMs}`)
  }
  const rawLeft = displayEndsAt - now
  const clampedLeft = Math.max(0, Math.min(fullDurationMs, rawLeft))
  const bonus = Math.ceil((WORD_MAX_BONUS * clampedLeft) / fullDurationMs)
  return WORD_BASE_POINTS + bonus
}

export function computeStandings(players, hostId) {
  const sorted = [...players].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    return a.joinedOrder - b.joinedOrder
  })
  const standings = []
  for (let i = 0; i < sorted.length; i++) {
    const player = sorted[i]
    const place = i > 0 && sorted[i - 1].score === player.score
      ? standings[i - 1].place
      : i + 1
    standings.push({
      place,
      id: player.id,
      avatar: player.avatar,
      colorSlot: player.colorSlot,
      name: player.name,
      score: player.score,
      isHost: player.id === hostId,
    })
  }
  return standings
}
