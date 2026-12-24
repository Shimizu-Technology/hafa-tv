// How Fake Answer is played by the bots of games/try (its README says how). Not a test and never served.

const OWN = [
  'a very small hat', 'Uncle’s truck', 'karaoke', 'flip flops', 'two angry chickens', 'the last cookie', 'red rice',
  'a lost sandal', 'Grandma', 'spaghetti', 'SPAM', 'a wet sock', 'more snacks', 'my cousin', 'a singing crab', 'nap time',
]

export default {
  length: [120, 540],

  look: view => (view.phase === 'show' ? view.step.beat : view.phase),

  choose({ view, state, me }) {
    if (view.phase === 'write') {
      if (view.mine !== null) return null
      if (view.ready) return ['pick', { n: me.pick(3) }]
      // Now and then somebody writes what's right, hears that it's too close and thinks again.
      return ['write', { text: me.chance(0.08) ? state.questions[state.q].answer : OWN[me.pick(OWN.length)] }]
    }
    if (view.phase !== 'choose' || view.choice !== null) return null
    const open = view.cards.map((_, n) => n).filter(n => n !== view.own && !view.cards[n].hidden)
    const real = open.filter(n => state.cards[n].real)
    const pool = me.knows() && me.chance(0.5) && real.length > 0 ? real : open
    return pool.length > 0 ? ['choose', { card: pool[me.pick(pool.length)] }] : null
  },

  async press(hand, action, fields) {
    if (action === 'write') {
      await hand.write('.fake-input', fields.text)
      await hand.tap('.fake-send')
    } else {
      await hand.tap(`.fake-card >> nth=${fields.n ?? fields.card}`)
    }
  },

  secrets(state) {
    const none = ['real', 'by', 'ours', 'gain', 'gains', 'decoys', 'accept'].map(field => ({ field }))
    if (state.phase === 'choose') return none
    if (state.phase !== 'write') return []
    // An answer that shares a word with its question or with a ready-made fake can't be looked for:
    // "throwing them off cliffs" beside "knitting them hats".
    const { answer, question, decoys } = state.questions[state.q]
    const open = [question, ...decoys].join(' ').toLowerCase()
    const isOpen = answer.toLowerCase().split(' ').some(word => open.includes(word))
    return isOpen ? none : [...none, { text: answer, knows: [] }]
  },

  points(state) {
    if (state.phase !== 'show' || state.steps[state.step].beat !== 'real') return null
    const times = state.q === state.questions.length - 1 ? 2 : 1
    const due = {}
    const give = (id, n) => { due[id] = (due[id] ?? 0) + n * times }
    for (const [id, n] of Object.entries(state.counts ? state.votes : {})) {
      if (state.cards[n].real) give(id, 2)
      else if (!state.cards[n].hidden) state.cards[n].by.forEach(writer => give(writer, 1))
    }
    return due
  },
}
