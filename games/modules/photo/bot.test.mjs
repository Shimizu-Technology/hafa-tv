// How Photo Reveal is played by the bots of games/try (its README says how).
// Kept inside games/modules/photo/ (named *.test.mjs so the loader never serves or installs it)
// and does nothing on import so `node --test` opens it cleanly.

import { LITTLE_POINTS, POINTS } from './rules.mjs'

// Realistic chance of recognizing the photo and tapping at each blur step (0 = blurriest .. 3 = clearest blur),
// by bot personality. People wait until they feel sure enough to lock in their one pick.
const TAP_CHANCE = {
  good:    [0.08, 0.34, 0.72, 0.98],
  normal:  [0.04, 0.20, 0.56, 0.94],
  slow:    [0.00, 0.06, 0.28, 0.86],
  wanders: [0.02, 0.16, 0.44, 0.88],
  little:  [0.05, 0.24, 0.58, 0.94],
}

// Accuracy when a player taps at step 0..3 (blind-ish at step 0, nearly certain by step 3).
const RIGHT_AT_STEP = {
  good:    [0.45, 0.84, 0.95, 0.99],
  normal:  [0.32, 0.66, 0.88, 0.98],
  slow:    [0.28, 0.58, 0.82, 0.96],
  wanders: [0.30, 0.62, 0.84, 0.96],
  little:  [0.55, 0.76, 0.90, 0.98],
}

export default {
  // Seconds (95% band at normal setting = 8 photos):
  // 2:00-4:00 (120-240 s) for 1-2 players; 2:15-4:00 (135-240 s) for 3-8 players.
  length: players => (players <= 2 ? [120, 240] : [135, 240]),

  look: view => (view.phase === 'blur' ? `blur-${view.photoStep}` : view.phase),

  choose({ view, state, me }) {
    if (view.phase !== 'blur' || view.picked !== null) return null
    const step = view.photoStep ?? 0
    const profile = TAP_CHANCE[me.typeName] ?? TAP_CHANCE.normal
    if (!me.chance(profile[step] ?? 0.9)) return null

    const round = state.roundData
    if (!round) return null
    const rightIndex = view.choices.findIndex(
      label => label.normalize('NFC').trim().toLowerCase() === round.name.normalize('NFC').trim().toLowerCase(),
    )
    const accuracy = (RIGHT_AT_STEP[me.typeName] ?? RIGHT_AT_STEP.normal)[step] ?? 0.85
    if (rightIndex !== -1 && me.chance(accuracy)) {
      return ['pick', { choice: rightIndex }]
    }
    const wrong = view.choices.map((_, i) => i).filter(i => i !== rightIndex)
    const pool = wrong.length > 0 ? wrong : view.choices.map((_, i) => i)
    return ['pick', { choice: pool[me.pick(pool.length)] }]
  },

  async press(hand, _action, fields) {
    await hand.tap(`.photo-choice >> nth=${fields.choice}`)
  },

  secrets(state) {
    if (state.phase !== 'blur' || !state.roundData) return []
    return [
      // The answer name must never reach the TV or non-playing latecomers before reveal.
      { text: state.roundData.name, knows: state.roundData.who, tv: false },
      // No field marking the right choice or leaking metadata may appear on any screen before reveal.
      { field: 'rightIndex' },
      { field: 'right' },
      { field: 'correct' },
      { field: 'name' },
      { field: 'kind' },
      { field: 'year' },
      { field: 'winners' },
      { field: 'roundPoints' },
    ]
  },

  points(state) {
    if (state.phase !== 'reveal' || !state.roundData) return null
    const round = state.roundData
    if (round.skipped) return {}
    const due = {}
    for (const id of round.who) {
      const ans = round.answers[id]
      if (!ans || !ans.right) continue
      const ladder = round.little.includes(id) ? LITTLE_POINTS : POINTS
      due[id] = ladder[ans.step]
    }
    return due
  },
}
