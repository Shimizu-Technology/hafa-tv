// How Picture Match-Up is played. An older game, so it has its own command instead of `act`.

export const guess = (view, right, me) => {
  const open = view.choices.map(({ index }) => index).filter(i => !view.fadedChoices.includes(i))
  if (me.knows() && open.includes(right)) return ['answer', { choice: right }]
  return ['answer', { choice: open[me.pick(open.length)] }]
}
export const answerCommand = { answer: ({ choice }) => ({ type: 'answer', choice }) }
export const tapChoice = (hand, { choice }) => hand.tap(`.choice-grid .choice-card:nth-child(${choice + 1})`)

export default {
  length: [55, 300],

  choose: ({ view, state, me }) =>
    (view.stage === 'question' && view.role === 'guesser' ? guess(view, state.question.answerIndex, me) : null),
  press: (hand, _action, fields) => tapChoice(hand, fields),
  commands: answerCommand,

  secrets: state => (state.stage === 'reveal' ? [] : [
    { field: 'answerIndex' }, { field: 'correct' }, { field: 'roundPoints' }, { field: 'promptWord' },
    { field: 'promptKey', tv: true }, { field: 'preloadKey', tv: true }, // The TV shows this picture.
  ]),

  // 10, 6, 3 or 1 for the first to the fourth try, from what each person had already got wrong.
  // Undefined with the other packs: there it depends on how fast somebody was, and that isn't worked out here.
  points: state => (state.packKind !== 'kids' ? undefined : state.stage === 'reveal'
    ? Object.fromEntries(Object.entries(state.question.responses).map(([id, { selectedChoice, fadedChoices }]) =>
      [id, selectedChoice === state.question.answerIndex ? [10, 6, 3, 1][fadedChoices.length] : 0]))
    : null),
}
