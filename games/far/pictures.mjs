// What somebody far away gets to see, made from what the TV and a phone at home get, by the list in list.mjs and by
// nothing else. A game that isn't on it shows only who's there, and so does one that stands still.

import { isHowTo } from '../how-to.mjs'
import { CLEAR, DRAW, HOW_TO, PHONE, PHONE_RESULTS, RESULTS, SCREEN, entryOf } from './list.mjs'
import { isFar } from './seat.mjs'
import { copy } from './shapes.mjs'

// The game that's on, or the one whose results are shown.
const gameOf = state => state.games.get(state.game?.kind ?? state.lastResult?.game) ?? null
const FRAME = /^\{"r":\d+,"t":\d+,"f":\[[-+\d.,e[\]]*\]\}$/

// Whose name may leave: their own, of everybody who's far away. Of those at home only when it's said for this evening, and
// never one from the list of the house: nobody said that for somebody else.
export const nameFor = (state, showNames) => id => {
  const seat = state.players.find(player => player.id === id)
  return seat && ((showNames && !seat.person) || isFar(seat)) ? seat.name : null
}

// around: the shape for every stage. results: what comes with it in the results. part: the game's own.
function shapeFor(state, around, results, part) {
  if (state.status === 'results') return { ...around, ...results }
  if (state.status !== 'playing') return around
  if (isHowTo(state)) return { ...around, ...HOW_TO }
  return gameOf(state).manifest ? { ...around, panel: part } : { ...around, ...part }
}

function pass(state, view, around, results, side, who) {
  const game = gameOf(state)
  if (game === null) return copy(around, view, who)
  const entry = entryOf(game)
  if (entry !== null && !state.pause) return copy(shapeFor(state, around, results, entry[side]), view, who)
  const { you, players, seatsMax, stageNumber } = around
  return { ...copy({ ...(you ? { you } : { players, seatsMax }), stageNumber }, view, who), status: entry === null ? 'home' : 'paused' }
}

export const screenFrom = (state, tvView, who) => pass(state, tvView, SCREEN, RESULTS, 'tv', who)
export const phoneFrom = (state, phoneView, who) => pass(state, phoneView, PHONE, PHONE_RESULTS, 'phone', who)

// The whole drawing, for a page that has just come. Later lines come one by one.
export function drawingFrom(state, tvView) {
  const shape = state.status === 'playing' ? entryOf(gameOf(state))?.drawing : null
  return shape && tvView.drawing ? copy(shape, tvView.drawing) : null
}

const onList = state => state.status === 'playing' && entryOf(gameOf(state)) !== null
export const lineFrom = (state, event) => (onList(state) ? copy(DRAW, event) : null)
export const clearFrom = (state, event) => (onList(state) ? copy(CLEAR, event) : null)

export const isShown = state => onList(state) && !isHowTo(state) && !state.pause

// A picture of a live round, as JSON. A frame is a list of numbers, or it doesn't leave.
export function pictureFrom(state, event, json) {
  const shape = isShown(state) ? entryOf(gameOf(state)).scene : null
  if (!shape) return null
  if (event === 'frame') return FRAME.test(json) ? json : null
  const { r, t, f, s } = JSON.parse(json)
  const picture = JSON.stringify({ r, t, f })
  return FRAME.test(picture) ? `${picture.slice(0, -1)},"s":${JSON.stringify(copy(shape, s))}}` : null
}

// What a live round tells one phone alone, as JSON: the round, and whole numbers in a list or null. Only of a game whose entry says so.
const NOTE = /^\{"r":\d+,"n":(null|\[-?\d+(,-?\d+)*\])\}$/
export const noteFrom = (state, json) => (isShown(state) && entryOf(gameOf(state)).note === true && NOTE.test(json) ? json : null)

// What only the one who tapped gets to hear. Of a refusal nothing but its short code.
export function replyFrom(game, type, result) {
  if (!result.ok) return { ok: false, code: result.code }
  const shape = type === 'set-name' || type === 'leave' ? {} : entryOf(game)?.replies ?? {}
  const said = type === 'act' ? result.reply?.reply : result.reply
  const reply = said ? copy(shape, said) : {}
  return { ok: true, ...(Object.keys(reply).length > 0 ? { reply } : {}) }
}
