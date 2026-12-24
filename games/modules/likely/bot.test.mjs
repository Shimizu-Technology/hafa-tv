// How Who's Most Likely To is played by the bots of games/try (its README says how).
// Not a test and never served.

export default {
  length: [150, 300],

  look: view => view.phase,

  choose({ view, me }) {
    if (view.phase !== 'vote' || view.voted) return null
    const open = view.candidates
      .map((id, idx) => (id !== null ? idx : -1))
      .filter(idx => idx >= 0)
    return open.length > 0 ? ['vote', { pick: open[me.pick(open.length)] }] : null
  },

  async press(hand, _action, fields) {
    await hand.tap(`.lk-card[data-pick="${fields.pick}"]`)
  },

  secrets(state) {
    const never = ['votes', 'votedIds', 'choice', 'pick', 'matched', 'crowdPoints'].map(field => ({ field }))
    if (!state.round || state.phase === 'show') return never
    return [
      ...never,
      { field: 'title' },
      { text: state.round.question.title, knows: [] },
    ]
  },

  points(state) {
    return state.phase === 'show' ? {} : null
  },
}
