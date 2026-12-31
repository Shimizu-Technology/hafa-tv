// Plays live rounds in a test: the room from games/table.mjs, no clock, server or browser. A whole game takes
// milliseconds, and the same seed plays the same game again.
//
//   const t = await startTable({ folder, players: 4 })
//   playLiveGame(t, id => ({ x: 1, y: 0, down: false }))        until the results
//   playLiveRound(t, steer, { seed, onStep })                   one round. Its outcome, or null when it was cut short
//
// steer(id, tick) is each player's thumb, asked 15 times a second as a phone would send it. null is hands off,
// { down: true } the button alone, and { more: [numbers] } extra local input.
// onStep(tick, round) runs after every step, for someone leaving, a Skip, or a look at the world's frames.
// Every frame, scene and note is made and checked on the way, as the server does. round.note(id) is that phone's
// note right now, as JSON.

import { MAX_FRAME_BYTES, STEP_MS, createSlots, openRound } from './world.mjs'

export function playLiveRound(t, steer, { seed = 1, onStep = () => {} } = {}) {
  const { room } = t
  const round = openRound(room.getState(), seed)
  if (!round) throw new Error('This stage has no live round')
  const slots = createSlots()
  const buttons = new Map()
  let shown = 0
  let outcome = null
  let told = null
  round.scene()
  while (outcome === null) {
    const { players } = room.getState()
    const time = round.tick * STEP_MS
    if (round.tick % 2 === 0) {
      for (const { id, connected } of players) {
        const thumb = connected ? steer(id, round.tick) : null
        const count = buttons.get(id) ?? 0
        const button = count + (Boolean(thumb?.down) === (count % 2 === 1) ? 0 : 1)
        buttons.set(id, button)
        const whole = value => (typeof thumb?.x === 'number' ? Math.round(Math.max(-1, Math.min(1, value)) * 100) : null)
        if (connected) slots.put(id, 'test', { n: round.tick + 1, x: whole(thumb?.x), y: whole(thumb?.y ?? 0), button, more: thumb?.more }, time)
      }
    }
    outcome = round.step(slots.read(players, time), room.getState())
    if (round.frame(shown).event !== 'frame') throw new RangeError(`the live frame after step ${shown} is over ${MAX_FRAME_BYTES} bytes`)
    shown = round.tick
    for (const { id } of players) round.note(id)
    onStep(round.tick, round)
    if (room.getState().status !== 'playing' || room.getState().stageNumber !== round.stage) return null
    const news = outcome === null ? round.tell() : null
    if (news === null || news === told) continue
    told = news
    const heard = room.dispatch({ type: 'world', stage: round.stage, told }, room.getState().lastNow)
    if (!heard.ok) throw new Error(heard.code)
  }
  round.scene()
  const now = room.getState().lastNow
  const result = room.dispatch({ type: 'world', stage: round.stage, outcome }, now)
  if (!result.ok) throw new Error(result.code)
  return outcome
}

export function playLiveGame(t, steer, { seed = 1, ...more } = {}) {
  for (let n = 0; t.room.getState().status === 'playing'; n++) {
    if (n > 200) throw new Error('The game never ended')
    if (openRound(t.room.getState(), 0)) playLiveRound(t, steer, { seed: seed * 1000 + n, ...more })
    else t.waitForDeadline()
  }
}
