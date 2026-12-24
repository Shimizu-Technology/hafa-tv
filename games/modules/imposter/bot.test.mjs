// How Imposter is played by the bots of games/try/. It ends in .test.mjs so it's never served or installed.

const HIDDEN = ['look', 'clue', 'talk', 'vote', 'count']

export default {
  length: [300, 540], // Seconds. 95 of 100 games must take this long.

  look: view => view.stage,

  // Asked about eight times a second, so a small chance is how long people talk before they press.
  choose({ view, state, id, me }) {
    switch (view.stage) {
      case 'look': return view.looked ? null : ['look', {}]
      case 'clue': return view.at === id && me.chance(0.02) ? ['done', {}] : null
      case 'talk': return !view.said && me.chance(0.003) ? ['ready', {}] : null
      case 'vote': {
        if (view.chosen !== -1) return null
        const truth = view.entries.filter(entry => entry.id === state.imposter)
        // Knowing the answer isn't knowing who it is: people see through the imposter about half as often.
        const pool = truth.length > 0 && me.knows() && me.chance(0.5) ? truth : view.entries
        return ['vote', { entry: pool[me.pick(pool.length)].entry }]
      }
      case 'guess': return view.imposter === id ? ['name', { entry: me.pick(view.words.length) }] : null
      default: return null
    }
  },

  async press(hand, action, fields, view) {
    if (action === 'look') await hand.hold('.imp-card', 1_500)
    else if (action === 'vote') await hand.tap(hand.page.locator('.imp-vote').nth(view.entries.findIndex(({ entry }) => entry === fields.entry)))
    else if (action === 'name') await hand.tap(hand.page.locator('.imp-choice').nth(fields.entry))
    else await hand.tap('.imp-main')
  },

  secrets(state) {
    const found = []
    if (HIDDEN.includes(state.stage)) found.push({ field: 'imposter' }, { field: 'caught' }, { field: 'been' })
    if (HIDDEN.slice(0, -1).includes(state.stage)) found.push({ field: 'votes' }, { field: 'accused' })
    // From the guess on, the word stands among nine others on every screen.
    if ([...HIDDEN, 'reveal'].includes(state.stage)) {
      found.push({ text: state.deck[state.n - 1].word, knows: state.who.filter(id => id !== state.imposter) })
    }
    return found
  },

  points(state) {
    if (state.stage !== 'result') return null
    const here = state.who.filter(id => !state.gone.includes(id))
    const votes = here.map(id => Object.values(state.votes).filter(vote => vote === id).length)
    const most = Math.max(...votes)
    const caught = most > 0 && votes.filter(n => n === most).length === 1 && here[votes.indexOf(most)] === state.imposter
    if (!caught) return { [state.imposter]: 3 }
    const others = Object.fromEntries(here.filter(id => id !== state.imposter).map(id => [id, 2]))
    return state.named === state.deck[state.n - 1].word ? { ...others, [state.imposter]: 1 } : others
  },
}
