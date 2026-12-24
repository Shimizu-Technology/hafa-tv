// How Imposter is played by the bots of games/try/. It ends in .test.mjs so it's never served or installed.

const HIDDEN = ['look', 'clue', 'talk', 'vote', 'count']
const letters = text => text.toLowerCase().split(/[^\p{L}\p{N}'-]+/u)

// "Beach ball" is one of the words from "In the beach bag", which everyone may read, and `card` and `room` are
// names in every view. What's left of the word, "ball", must still not be seen.
function hiddenPart({ group, word }) {
  const open = [...letters(group), 'card', 'room']
  // The harness looks for halves of long words too: "breadfruit" from "Fruit" becomes "bread".
  const rest = part => open.reduce((left, name) => (left.length >= 8 && name.length >= 4 ? left.replace(name, '') : left), part)
  return letters(word).filter(part => !open.includes(part)).map(rest).join(' ')
}

// What somebody makes up their mind about once, however often they're asked.
const minds = new WeakMap()
function once(me, about, share) {
  if (minds.get(me)?.about !== about) minds.set(me, { about, yes: me.chance(share) })
  return minds.get(me).yes
}

export default {
  // No `length`: these bots press at once or not at all, and a clue out loud takes 4 to 13 seconds.
  // rules.test.mjs plays with those and checks the length.

  look: view => view.stage,

  // Most clues come quickly, some take all the time there is, and most people talk to the end.
  choose({ view, state, id, me }) {
    switch (view.stage) {
      case 'look': return view.looked ? null : ['look', {}]
      case 'clue': return view.at === id && once(me, `clue ${state.n} ${state.turn}`, 0.7) ? ['done', {}] : null
      case 'talk': return !view.said && once(me, `talk ${state.n}`, 0.25) ? ['ready', {}] : null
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
      found.push({ text: hiddenPart(state.deck[state.n - 1]), knows: state.who.filter(id => id !== state.imposter) })
    }
    return found
  },

  points(state) {
    if (state.stage !== 'result') return null
    const here = state.who.filter(id => !state.gone.includes(id))
    // What the count showed stands, also when somebody leaves after it.
    const caught = state.accused === state.imposter
    if (!caught) return { [state.imposter]: 3 }
    const others = Object.fromEntries(here.filter(id => id !== state.imposter).map(id => [id, 2]))
    return state.named === state.deck[state.n - 1].word && here.includes(state.imposter) ? { ...others, [state.imposter]: 1 } : others
  },
}
