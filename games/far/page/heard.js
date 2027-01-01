// Is this a line from the house that the page can show? Looked at whole, before anything on the page changes: what isn't
// one is left out, and the game that's on stays as it is. Which lines there are is at the top of games/far/evening.mjs.

export const MOST_LETTERS = 1_000_000 // A full drawing is a fraction of it. Longer than this isn't even read.

export const isPlain = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const text = value => typeof value === 'string'
const number = value => typeof value === 'number' && Number.isFinite(value)
const maybe = fits => value => value === undefined || value === null || fits(value)
const flag = value => typeof value === 'boolean'
const list = fits => value => Array.isArray(value) && value.every(fits)
const has = shape => value => isPlain(value) && Object.entries(shape).every(([name, fits]) => fits(value[name]))

const PERSON = { id: text, avatar: text, name: maybe(text), score: maybe(number) }
const PICTURE = { src: text, size: number, x: number, y: number, move: text }
const AROUND = {
  status: value => ['lobby', 'home', 'paused', 'playing', 'results'].includes(value),
  stageNumber: number, stage: maybe(text), game: maybe(text), title: maybe(text), goal: maybe(text), word: maybe(text), panel: maybe(isPlain),
  timeLeftMs: maybe(number), durationMs: maybe(number), drawTimeLeftMs: maybe(number), drawDurationMs: maybe(number),
  answerIndex: maybe(number), choices: maybe(list(has({ index: number, key: maybe(text), word: maybe(text) }))), pictures: maybe(list(has(PICTURE))),
}
const isAround = has(AROUND)
const isOn = has({ game: text, stage: text })
// Only the two older games have no panel. Somebody who came late has none on their own phone: null.
const hasPanel = ({ game, stage, panel }, isLate = false) => (stage === 'how-to' || ['match', 'draw'].includes(game) ? panel === undefined
  : isPlain(panel) ? Object.keys(panel).length > 0 : isLate && panel === null)
const isScreen = has({
  againstComputer: maybe(flag), players: list(has(PERSON)), moment: maybe(has({ text: maybe(text), title: maybe(text), ids: maybe(list(text)) })),
})
const isMe = has({
  you: has(PERSON), role: maybe(text), thumb: maybe(text), fadedChoices: maybe(list(number)), ownPoints: maybe(number), drawer: maybe(has(PERSON)),
  prompt: maybe(has({ key: maybe(text), word: maybe(text) })), canvas: maybe(has({ revision: number, expectedSeq: number })),
})
const isFrame = has({ r: number, t: number, f: value => Array.isArray(value) })
const points = list(list(number))

const KINDS = {
  in: value => value === true,
  out: value => value === true || text(value),
  wait: text,
  screen: value => isAround(value) && isScreen(value) && (value.status !== 'playing' || isOn(value)) &&
    (value.status !== 'playing' || hasPanel(value)) && (value.stage !== 'how-to' || Array.isArray(value.pictures)) && (value.status !== 'results' || list(has(PERSON))(value.standings)),
  me: value => isAround(value) && isMe(value) && (value.status !== 'playing' || (isOn(value) && hasPanel(value, true))) && (value.role !== 'drawer' || isPlain(value.prompt)),
  scene: value => isFrame(value) && isPlain(value.s),
  frame: isFrame,
  note: has({ r: number, n: value => value === null || Array.isArray(value) }),
  drawing: has({ revision: number, lastSeq: number, lines: list(has({ color: number, points })) }),
  draw: has({ seq: number, ops: list(has({ op: text, color: maybe(number), points: maybe(points) })) }),
  clear: has({ revision: number }),
  wave: has({ id: text, what: text }),
}

export function isHeard(message) {
  if (!isPlain(message)) return false
  const [kind, ...more] = Object.keys(message)
  return more.length === 0 && Object.hasOwn(KINDS, kind) && KINDS[kind](message[kind])
}
