// Harness bot for Guess the Year (`games/try/`). Named *.test.mjs so the module loader
// never serves or installs it. Exports only — running `node --test` on it does nothing.

const BAND_SIZE = 5
const LITTLE_MAX_POINTS = 3
const SOLO_CLOSE_DIFF = 3

function clamp(n, lo, hi) {
  return Math.max(lo, Math.min(hi, n))
}

export default {
  // No `length` here because `games/try/simulate.mjs` has 0.6–2.5 s bot think times rather than
  // human photo-inspection + wheel-dialing times; realistic human-paced 2,000-game length checks
  // are run in the game's simulation report.

  look: view => view.step,

  choose({ view, state, me }) {
    if (!view || view.step !== 'guess' || view.guessOffset !== null) return null
    const current = state.deck[state.round - 1]
    if (!current) return null
    const minYear = view.minYear
    const maxYear = view.minYear + view.span
    let picked
    if (me.knows()) {
      const spread = me.typeName === 'good' ? 1 : 3
      picked = current.year + me.pick(spread * 2 + 1) - spread
    } else {
      picked = current.year + me.pick(17) - 8
    }
    picked = clamp(picked, minYear, maxYear)
    if (view.band) {
      picked = minYear + Math.floor((picked - minYear) / BAND_SIZE) * BAND_SIZE
    }
    return ['guess', { year: picked }]
  },

  async press(hand, action, fields, view) {
    if (action !== 'guess') return
    const minYear = view.minYear
    const target = view.band
      ? minYear + Math.floor((fields.year - minYear) / BAND_SIZE) * BAND_SIZE
      : fields.year
    await hand.tap(`.year-tick[data-year="${target}"]`)
    await hand.tap('.year-lock-btn')
  },

  secrets(state) {
    if (state.step !== 'ready' && state.step !== 'guess') return []
    const fields = ['caption', 'guesses', 'closestIds', 'roundPoints', 'deck', 'reserve'].map(field => ({ field }))
    if (state.step === 'ready') {
      return [
        ...fields,
        { field: 'year' },
        ...state.deck.map(photo => ({ text: photo.name, knows: [] })),
      ]
    }
    const current = state.deck[state.round - 1]
    if (!current) return fields
    return [
      ...fields,
      { field: 'year' },
      { text: current.name, knows: [] },
      { text: String(current.year), knows: [] },
    ]
  },

  // Recomputes round points from scratch when `show` begins.
  points(state) {
    if (state.step !== 'show') return null
    if (state.skipped) return {}
    const current = state.deck[state.round - 1]
    if (!current) return {}
    const ids = Object.keys(state.guesses)
    if (ids.length === 0) return {}
    const solo = state.players.length === 1
    const littleSet = new Set(state.little)
    const diffs = ids.map(id => {
      const { year, bandEnd } = state.guesses[id]
      const eff = clamp(current.year, year, bandEnd)
      return { id, diff: Math.abs(eff - current.year) }
    })
    const best = Math.min(...diffs.map(d => d.diff))
    const due = {}
    for (const { id, diff } of diffs) {
      const base = Math.max(0, 5 - diff)
      const closest = solo ? diff <= SOLO_CLOSE_DIFF : diff === best
      const raw = solo ? base : (closest ? Math.max(base, 2) : base)
      const pts = littleSet.has(id) ? Math.min(LITTLE_MAX_POINTS, raw) : raw
      if (pts > 0) due[id] = pts
    }
    return due
  },
}
