// THE LIST of what may leave the house while somebody plays from far away. It's the only one. What isn't named here
// stays at home, and so does everything new, until somebody writes it in here.
//
// Every game has an entry in GAMES. Without one a game stays at home, and list.test.mjs fails and says so.
//
//   AT_HOME                a game nobody can play from far away. It doesn't start while such a guest is in, and
//                          nothing of it leaves
//   { tv, phone, ... }     a game they can play:
//     tv        the panel on the TV, for everybody who's far away
//     phone     the panel on the guest's own phone, for nobody else
//     replies   what only the one who tapped gets to hear
//     scene     only for a live game: the whole picture. Its frames are nothing but numbers
//     note      true: the numbers a live game tells one phone alone may go to theirs
//     stays     names the game has that stay at home on purpose, as `tv.x`, `phone.x` or `replies.x`. Only the test
//               reads them, so that a new name can't be forgotten
//
// A game with family photos, or with somebody in front of a camera, always stays at home, whatever is written here.
//
// Names of people never stand in a panel: a game doesn't know them. They come from `players`, `standings` and
// `drawer`, all of them through person() in shapes.mjs.

import { RIVAL_NAMES } from '../rivals.mjs'
import { byPlayer, flag, list, number, numbers, oneOf, person, player, playerOr, text, words } from './shapes.mjs'

export const AT_HOME = null

const RIVAL = oneOf(...RIVAL_NAMES) // A computer player's name.

// ---- Around every game

const SEAT = { avatar: text, colorSlot: number, score: number, isHost: flag }

const AROUND = { status: text, stage: text, stageNumber: number, game: text, title: text, timeLeftMs: number, durationMs: number }

export const SCREEN = {
  ...AROUND,
  seatsMax: number,
  players: list(person({ ...SEAT, connected: flag, away: flag })),
}

export const RESULTS = {
  packKind: text,
  endReason: text,
  endMessage: text,
  standings: list(person({ ...SEAT, place: number, note: text })),
  moment: { text, title: text, ids: list(player) },
  againstComputer: flag,
}

export const HOW_TO = {
  goal: text,
  waiting: flag,
  thumb: text,
  pictures: list({ src: text, size: number, x: number, y: number, move: text, later: flag }),
}

// The guest's own phone.
export const PHONE = {
  ...AROUND,
  you: person({ ...SEAT, connected: flag, away: flag }),
  thumb: text,
}

export const PHONE_RESULTS = { ownPlace: number, score: number }

// What stays at home of the views in room.mjs, on purpose.
export const STAYS = Object.freeze([
  'tv.viewer', 'tv.code', 'tv.setup', 'tv.packs', 'tv.packId',
  'tv.canSkip', 'tv.ready', 'tv.leaving', 'tv.leavingInMs', 'tv.choosing', // What the remote can do, and what the TV shows then.
  'tv.paused', 'phone.paused', // All they see of it is the plain picture that says so (pictures.mjs).
  'tv.phone', 'phone.leaving', // Whether anybody at home is still there.
  'tv.doing', // A line on the TV. A page for guests from far away may want it one day.
  'tv.house', 'phone.house', // The camera is the house's own. Nobody far away hears of it.
  // Who lives in the house, which of its phones is whose, and the screen before a game. It's theirs alone.
  'tv.people', 'tv.before', 'tv.players[].person', 'tv.players[].phone', 'phone.people', 'phone.before', 'phone.you.person', 'phone.you.remote',
  'phone.viewer', 'phone.setup', 'phone.packs', 'phone.packId', 'phone.you.little', 'phone.little', 'phone.takenAvatars',
  'phone.players', 'phone.canStartMatch', 'phone.canStartDraw', 'phone.waitingForHost', 'phone.message', 'phone.canSkip',
  'phone.standings', 'phone.moment', 'phone.againstComputer', 'phone.endReason', 'phone.endMessage', 'phone.packKind', // The TV's has them.
])

// ---- The two older games, which have no panel: these stand beside `players`

const CHOICES = list({ index: number, key: text, word: text })
const PROGRESS = list({ playerId: player, eligible: flag, done: flag })
const POINTS = list({ playerId: player, points: number })
const ANSWERED = { accepted: flag, finished: flag, faded: flag, choice: number, duplicate: flag }
const OWN_ANSWER = {
  packKind: text, role: text, message: text, choices: CHOICES, finished: flag, fadedChoices: list(number), selectedChoice: number,
  answerIndex: number, word: text, ownPoints: number, score: number,
}
const REVEAL = { answerIndex: number, choices: CHOICES, word: text, roundPoints: POINTS }

const DRAWING = {
  revision: number, lastSeq: number, size: number, colorCount: number, pointCount: number, maxPoints: number, lineCount: number,
  maxLines: number, full: flag, lines: list({ color: number, points: numbers }),
}

// The lines on their way to the TV, as events.
export const DRAW = {
  stageNumber: number, seq: number, ops: list({ op: text, color: number, points: numbers }), pointCount: number, lineCount: number, full: flag,
}
export const CLEAR = { stageNumber: number, revision: number }

// ---- The games

const VOTES = list({ id: player, n: number })
const COUNTS = list({ id: player, count: number })
const REVEALED = { seq: number, word: text, picture: text, outcome: text, guesserId: playerOr('everyone'), showMs: number }

const DRAW_TURN = { packKind: text, turnNumber: number, totalTurns: number, drawTimeLeftMs: number, drawDurationMs: number, skipped: flag, skipReason: text }
const STEP = { n: number, beat: text, fell: list(player), gone: number, text, by: list(player), ours: flag, counts: flag }
const TOLD = {
  votes: VOTES, accused: player, level: flag, imposter: player, caught: flag, words: list(text), word: text, named: text,
  gained: byPlayer(number), missing: number, why: text,
}
const TURN = {
  phase: text, pill: text, actorId: player, nextActorId: player, turnNumber: number, totalTurns: number, durationMs: number,
  clockLeftMs: number, passesLeft: number, familyTotal: number, turnScore: number, reveal: REVEALED,
}
const QUESTION = {
  phase: text, pill: text, round: number, total: number, question: text, candidates: list(player), votedCount: number, voterCount: number,
  durationMs: number, counts: COUNTS, title: text, winners: list(player), hadVotes: flag,
}

export const GAMES = Object.freeze({
  match: {
    tv: { packKind: text, questionNumber: number, totalQuestions: number, preloadKey: text, promptKey: text, playerProgress: PROGRESS, ...REVEAL },
    phone: { ...OWN_ANSWER, questionNumber: number, totalQuestions: number },
    replies: ANSWERED,
    stays: [],
  },

  draw: {
    tv: { ...DRAW_TURN, drawerId: player, playerProgress: PROGRESS, message: text, promptKey: text, correctPlayerIds: list(player), ...REVEAL },
    phone: {
      ...DRAW_TURN, ...OWN_ANSWER,
      drawer: person({ avatar: text }),
      prompt: { key: text, word: text },
      canvas: {
        revision: number, expectedSeq: number, size: number, colorCount: number, pointCount: number, maxPoints: number, lineCount: number,
        maxLines: number, full: flag, message: text,
      },
    },
    replies: { ...ANSWERED, expectedSeq: number, pointsAdded: number, cleared: flag, revision: number },
    drawing: DRAWING, // Goes by itself, once, to a page that has just come.
    stays: ['tv.drawing', 'phone.canSkipDrawing'],
  },

  fake: {
    tv: {
      phase: text, pill: text, double: flag, question: text, durationMs: number, done: list(player),
      cards: list({ text, hidden: flag }), step: { ...STEP, gains: byPlayer(number) }, gains: byPlayer(number), nextDouble: flag,
    },
    phone: {
      phase: text, pill: text, double: flag, question: text, durationMs: number, waiting: list(player), mine: text, ready: list(text),
      cards: list({ text, hidden: flag }), own: number, choice: number, step: { ...STEP, mine: flag, gain: number }, gain: number, nextDouble: flag,
    },
    replies: { idea: words(30), close: flag },
    stays: ['phone.canHide'], // Only the one with the crown takes a card away.
  },

  imposter: {
    tv: {
      stage: text, pill: text, durationMs: number, group: text, ids: list(player), first: flag, done: list(player), at: player, next: player,
      lap: number, laps: number, lines: list({ id: player, text }), ready: number, need: number, ...TOLD,
    },
    phone: {
      stage: text, pill: text, durationMs: number, group: text, card: { top: text, big: text, low: text, picture: text, pad: text }, looked: flag,
      at: player, next: player, said: flag, ready: number, need: number, entries: list({ entry: number, id: player }), chosen: number,
      pictures: list(text), ...TOLD,
    },
    replies: {},
    stays: [],
  },

  charades: {
    tv: { ...TURN, goal: text },
    phone: {
      ...TURN, role: text, little: flag, card: { word: text, picture: text, index: number }, undo: { word: text, showMs: number },
      doneWord: text, donePicture: text, guessers: list(player),
    },
    replies: { outcome: text, guesserId: playerOr('everyone'), passesLeft: number },
    stays: [],
  },

  likely: { tv: QUESTION, phone: { ...QUESTION, voted: flag }, replies: { voted: flag }, stays: [] },

  splash: {
    tv: {
      step: text, crabs: list({ id: player, slot: number, name: RIVAL }), round: number, double: flag, shares: list(number), points: byPlayer(number),
      against: list(number), solo: player, pill: text,
    },
    phone: { step: text, slot: number, double: flag, share: number, points: number, first: flag, best: number, pill: text },
    replies: {},
    scene: { columns: number, floor: text },
    stays: [],
  },

  coconut: {
    tv: {
      step: text, half: number, together: flag, baskets: list({ id: player, slot: number, name: RIVAL }), alone: flag, against: list(number), solo: player,
      wave: number, last: flag, fall: number, caught: list(number), had: list(number), before: number, load: number, goal: number, stars: number,
      titles: list({ id: player, title: text, note: text, slot: number }), points: byPlayer(number), pill: text,
    },
    phone: {
      step: text, slot: number, together: flag, caught: number, golden: number, total: number, first: flag, title: text, note: text, pill: text,
    },
    replies: {},
    scene: {},
    stays: [],
  },

  // Not from far away yet: these need more than a list before it's fair or works at all.
  ball: AT_HOME,
  bat: AT_HOME,
  boom: AT_HOME,
  bowling: AT_HOME,
  bubbles: AT_HOME, // It takes a camera in front of this TV, as `pier` does.
  canoe: AT_HOME,
  crab: AT_HOME, // It takes a camera in front of this TV.
  dance: AT_HOME, // It takes a camera in front of this TV.
  eels: AT_HOME,
  golf: AT_HOME,
  keeper: AT_HOME,
  lantern: AT_HOME, // It takes a camera in front of this TV.
  leaks: AT_HOME, // It takes a camera in front of this TV.
  mix: AT_HOME, // It takes a camera in front of this TV.
  pier: AT_HOME, // It takes a camera in front of this TV.
  quick: AT_HOME,
  quickdraw: AT_HOME,
  reef: AT_HOME,
  shapes: AT_HOME,
  silly: AT_HOME,
  splat: AT_HOME, // It takes a camera in front of this TV.
  sumo: AT_HOME,

  // Family photos.
  photo: AT_HOME,
  foggy: AT_HOME, // And a camera too.
  year: AT_HOME,
})

const listOf = kind => (Object.hasOwn(GAMES, kind) ? GAMES[kind] : AT_HOME)

// The entry of a game of the room, or null when it stays at home. A game with a camera always does, as one with photos.
export const entryOf = game => (game && !game.needs?.includes('photos') && !game.body ? listOf(game.id) : AT_HOME)
