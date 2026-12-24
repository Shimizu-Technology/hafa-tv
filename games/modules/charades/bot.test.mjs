// Bot adapter for games/try/ harness (never served or installed because of .test.mjs suffix).
// Exports only — running `node --test` on this file does nothing by itself.

async function actPause(page, ms) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const stillActing = await page.locator('.ch-btn-got').count().catch(() => 0)
    if (stillActing === 0) return false
    await new Promise(resolve => setTimeout(resolve, Math.min(300, end - Date.now())))
  }
  return true
}

export default {
  length: [160, 820],

  look: view => view.phase,

  choose({ view, me }) {
    if (!view || view.role !== 'actor') return null
    if (view.phase === 'acting') {
      if (view.passesLeft > 0 && !me.knows() && me.chance(0.35)) {
        return ['pass', {}]
      }
      return ['got-it', {}]
    }
    if (view.phase === 'pick') {
      const guessers = view.guessers || []
      if (guessers.length === 0 || me.chance(0.15)) {
        return ['pick', { guesser: 'everyone' }]
      }
      return ['pick', { guesser: guessers[me.pick(guessers.length)] }]
    }
    return null
  },

  async press(hand, action, fields, view) {
    if (action === 'got-it') {
      const tucked = await hand.page.locator('.ch-card-btn.is-tucked').count().catch(() => 0)
      if (tucked > 0) await hand.tap('.ch-card-btn').catch(() => {})
      await hand.page.locator('.ch-btn-got:not(:disabled)').waitFor({ state: 'visible', timeout: 2_500 }).catch(() => {})
      // Realistic acting beat on subsequent words so a bot doesn't spam 40 words/turn.
      if ((view?.card?.index ?? 1) > 1) {
        const ok = await actPause(hand.page, 4_500)
        if (!ok) return
      }
      await hand.tap('.ch-btn-got')
      return
    }
    if (action === 'pass') {
      await hand.page.locator('.ch-btn-pass:not(:disabled)').waitFor({ state: 'visible', timeout: 2_500 }).catch(() => {})
      await hand.tap('.ch-btn-pass')
      return
    }
    if (action === 'pick') {
      await hand.page.locator('.ch-btn-everyone:not(:disabled)').waitFor({ state: 'visible', timeout: 2_500 }).catch(() => {})
      if (fields.guesser === 'everyone') {
        await hand.tap('.ch-btn-everyone')
        return
      }
      const idx = (view.guessers || []).indexOf(fields.guesser)
      if (idx >= 0) {
        await hand.tap(`.ch-guesser-btn:nth-of-type(${idx + 1})`)
      } else {
        await hand.tap('.ch-btn-everyone')
      }
      return
    }
    if (action === 'undo') {
      if (view.phase === 'pick') {
        await hand.page.locator('.ch-btn-oops:not(:disabled)').waitFor({ state: 'visible', timeout: 2_500 }).catch(() => {})
        await hand.tap('.ch-btn-oops')
      } else {
        await hand.tap('.ch-btn-undo')
      }
    }
  },

  secrets(state) {
    if (!state || state.done || !state.turn) return []
    const { turn } = state
    const entry = word => (/\s/.test(word)
      ? { text: word, knows: [turn.actorId], wholeOnly: true }
      : { text: word, knows: [turn.actorId] })
    if ((turn.phase === 'ready' || turn.phase === 'acting') && turn.current) {
      return [entry(turn.current.word)]
    }
    if (turn.phase === 'pick' && turn.pendingWord) {
      return [entry(turn.pendingWord.word)]
    }
    return []
  },
}
