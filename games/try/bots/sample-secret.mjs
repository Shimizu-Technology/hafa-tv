// How Secret Clue is played. This is the one to copy: see games/try/README.md.

const CLUES = ['wet', 'big and blue', 'at the beach', 'on your feet', 'very old', 'made of wood', 'it moves', 'stripes']

export default {
  length: [15, 160], // Seconds. 95 of 100 games must take this long.

  look: view => view.step,

  choose({ view, state, me }) {
    if (view.step === 'write') return view.clue === null ? ['write', { text: CLUES[me.pick(CLUES.length)] }] : null
    if (view.step !== 'vote' || view.vote !== null) return null
    const open = view.entries.map((_, i) => i).filter(i => i !== view.mine && view.entries[i].text !== null)
    const truth = open.filter(i => state.entries[i].by === state.knower)
    const pool = me.knows() && truth.length > 0 ? truth : open
    return pool.length > 0 ? ['vote', { entry: pool[me.pick(pool.length)] }] : null
  },

  async press(hand, action, fields) {
    if (action === 'write') {
      await hand.write('.secret-form input', fields.text)
      await hand.tap('.secret-form button')
    } else {
      await hand.tap(`.secret-row:nth-of-type(${fields.entry + 1}) .secret-entry`)
    }
  },

  secrets(state) {
    if (state.step !== 'write' && state.step !== 'vote') return []
    return [
      { text: state.words[state.round - 1], knows: [state.knower] },
      { field: 'by' }, { field: 'knower' }, { field: 'right' },
    ]
  },

  // What the round that was just shown should have given, worked out again from scratch.
  points(state) {
    if (state.step !== 'show') return null
    const right = Object.entries(state.votes).filter(([, entry]) => state.entries[entry].by === state.knower)
    const due = Object.fromEntries(right.map(([id]) => [id, 2]))
    return right.length > 0 ? { ...due, [state.knower]: 2 } : due
  },
}
