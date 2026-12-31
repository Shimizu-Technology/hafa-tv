// How Draw and Guess is played: a face, whatever the word is, in four strokes.

import { answerCommand, guess, tapChoice } from './match.mjs'

const ring = (x, y, size, from = 0, to = 1) => Array.from({ length: 25 }, (_, i) => {
  const angle = (from + (to - from) * i / 24) * Math.PI * 2
  return [x + Math.cos(angle) * size, y + Math.sin(angle) * size]
})
const STROKES = [ring(0.5, 0.5, 0.35), ring(0.38, 0.4, 0.04), ring(0.62, 0.4, 0.04), ring(0.5, 0.52, 0.18, 0.05, 0.45)]

const drawing = state => state.stage === 'draw-watch' || state.stage === 'draw-guess'

export default {
  length: players => [players * 14, players * 74],

  choose({ view, state, me }) {
    if (view.role === 'drawer') {
      return drawing(state) && view.canvas.lineCount < STROKES.length
        ? ['draw-batch', { stroke: view.canvas.lineCount, seq: view.canvas.expectedSeq }]
        : null
    }
    return view.stage === 'draw-guess' && view.role === 'guesser' ? guess(view, state.turn.answerIndex, me) : null
  },
  press: (hand, action, fields) => (action === 'answer'
    ? tapChoice(hand, fields)
    : hand.drag('.draw-canvas, .far-canvas', STROKES[fields.stroke], 700)),
  commands: {
    ...answerCommand,
    'draw-batch': ({ stroke, seq }) => ({
      type: 'draw-batch', seq,
      ops: [{ op: 'start', color: 0, points: STROKES[stroke].map(point => point.map(part => Math.round(part * 1_000))) }, { op: 'end' }],
    }),
  },

  secrets({ stage, turn }) {
    if (stage === 'reveal') return []
    const knows = [turn.drawerId]
    return [
      { field: 'answerIndex' }, { field: 'correct' }, { field: 'roundPoints' }, { field: 'promptWord' }, { field: 'promptKey' },
      { field: 'prompt', knows },
      // Once people can guess, the picture is one of their four choices.
      ...(stage === 'draw-guess' ? [] : [{ text: turn.promptKey, knows }]),
    ]
  },

  points(state) {
    const { turn, stage, packKind } = state
    if (packKind !== 'kids') return undefined
    if (stage !== 'reveal') return null
    if (turn.skipReason === 'host-skipped') return {}
    const due = Object.fromEntries(Object.entries(turn.responses)
      .filter(([, { selectedChoice }]) => selectedChoice === turn.answerIndex)
      .map(([id, { fadedChoices }]) => [id, [10, 6, 3, 1][fadedChoices.length]]))
    // Nobody is paid for an empty canvas, also not when the drawer left.
    return Object.keys(due).length > 0 && turn.hasDrawn ? { ...due, [turn.drawerId]: 10 } : due
  },
}
