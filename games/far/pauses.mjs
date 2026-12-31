// When somebody from far away may show up on the TV at home, by the step a game is in on the TV:
//
//   waves    a wave, heart, laugh or star may rise there: between rounds, and in games of turns. Never over a question,
//            a drawing that's being guessed or a live round
//   hello    after so many ms in that step also the big "Isa is here!". null: not in this one
//
// A step that isn't in here has neither, and so does a game that isn't. Then the hello waits for the next one that has,
// at the latest for the results. pauses.test.mjs plays every game and looks at each step.

const NOTHING = Object.freeze({ waves: false, hello: null })
const WAVES = Object.freeze({ waves: true, hello: null })
const HELLO = Object.freeze({ waves: true, hello: 0 })
const HELLO_LATER = Object.freeze({ waves: true, hello: 2_500 }) // First everybody sees who it was.

export const PAUSES = Object.freeze({
  match: { 'get-ready': WAVES, reveal: HELLO },
  draw: { ready: WAVES, reveal: HELLO_LATER },
  fake: { show: WAVES, board: HELLO },
  imposter: { look: WAVES, clue: WAVES, talk: WAVES, count: WAVES, reveal: WAVES, result: HELLO_LATER, dropped: HELLO_LATER, wait: HELLO },
  charades: { ready: WAVES, acting: WAVES, pick: WAVES, 'turn-reveal': HELLO },
  likely: { intro: WAVES, tally: WAVES, show: HELLO_LATER },
  splash: { ready: WAVES, fill: WAVES, count: HELLO },
  coconut: { ready: WAVES, tally: WAVES, count: HELLO, titles: HELLO_LATER },
})

// The step a game is in, from what the TV has.
export const stepOf = ({ panel, stage }) => (panel ? panel.phase ?? panel.step ?? panel.stage : stage)

export function pauseOf(tvView) {
  const { status, stage, game } = tvView
  if (status === 'lobby') return HELLO
  if (status === 'results') return HELLO_LATER
  if (status !== 'playing') return NOTHING
  if (!Object.hasOwn(PAUSES, game)) return NOTHING
  if (stage === 'how-to') return WAVES // It's there to be read, and not for long.
  return PAUSES[game][stepOf(tvView)] ?? NOTHING
}
