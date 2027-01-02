// Who is on which level, from one evening to the next. The real room, and a round is over when the test says so. What's shared with Lantern Run is in
// ../../levels.mjs, and its tests are in ../lantern/levels.test.mjs too.
import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModule, MODULES_DIR } from '../../modules.mjs'
import { DEFAULT_AVATARS } from '../../packs.mjs'
import { createRoom } from '../../room.mjs'
import { helloThen, newCamera, openCamera, playBodyRound } from '../../test-body.mjs'
import { startTable } from '../../table.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import { playRound } from '../../test-shape-people.mjs'
import bot from './bot.test.mjs'
import { BONK, PENDING, PERFECT, SINK, THROUGH, hasLost } from './rules.mjs'
import { ENOUGH, KINDER, LEVELS } from './tuning.mjs'

const shapes = await loadModule(`${MODULES_DIR}/shapes`, 'shapes'), lantern = await loadModule(`${MODULES_DIR}/lantern`, 'lantern')
const PACK = { id: 'table', kind: 'kids', entries: Array.from({ length: 12 }, (_, i) => ({ key: `item-${i}` })) }
const PEOPLE = ['Kai', 'Lani'].map((name, n) => ({ person: `h${n}`, name, avatar: DEFAULT_AVATARS[n], colorSlot: n, little: false }))
const at = (level, lost = 0) => ({ level, lost: [level, lost] }), far = (level, lost) => ({ shapes: { standard: at(level, lost) } })

// How a round went for one of them: so many walls with each outcome.
const walls = (...outcomes) => outcomes.flatMap(([outcome, times]) => Array.from({ length: times }, () => [0, outcome, 0, null, 2_000]))
const DONE = walls([BONK, 3], [THROUGH, 7]), LOST = walls([THROUGH, 6], [BONK, 4])
const UNSEEN = walls([SINK, 10]), BLINKED = walls([THROUGH, 5], [SINK, 2], [BONK, 3]), WALKED_OUT = walls([BONK, 5], [SINK, 5]), CLOSED = walls([BONK, 6])

function evening({ comes = ['h0'], ...given } = {}) {
  const told = [], now = 1_000
  const room = createRoom({ now, random: mulberry32(3), packs: [PACK], modules: [lantern, shapes], people: PEOPLE, ...given })
  const must = command => {
    const result = room.dispatch(command, now)
    assert.ok(result.ok, `${command.type}: ${result.code}`)
    told.push(...result.events.filter(({ type }) => type === 'progress').map(({ game, progress }) => { assert.equal(game, 'shapes'); return progress }))
  }
  const state = () => room.getState(), stage = () => state().stageNumber
  const t = {
    told, must, state,
    panel: () => room.view({ role: 'tv' }, now).panel,
    shown: key => room.view({ role: 'tv' }, now).setup.options.find(row => row.key === key),
    sets: (key, value) => must({ type: 'set-up', game: 'shapes', key, value }),
    begins() {
      must({ type: 'choose', game: 'shapes' })
      must({ type: 'operator-start', game: 'shapes', stage: stage() })
      must({ type: 'house-act', stage: stage(), action: 'camera', fields: { on: 'yes' } })
      t.runs()
      return t.on()
    },
    runs() {
      for (let i = 0; i < 6 && state().game?.state.step !== 'play'; i++) {
        if (state().status === 'playing') must({ type: 'operator-skip', stage: stage() })
        else t.begins()
      }
      return t.on()
    },
    ends(...all) {
      const each = [0, 1].map(i => (all[i] ?? []).filter(([, outcome]) => outcome >= THROUGH).length)
      must({ type: 'world', stage: stage(), outcome: { why: 'done', quiet: false, result: { score: each[0] + each[1], each, perfect: 0, bonks: 0, walls: all, late: 0, pace: state().game.state.options.pace,
        level: t.on().level, isDone: Math.max(...each) >= ENOUGH, times: all.map(() => 0) } } })
    },
    stops: () => must({ type: 'operator-stop', game: 'shapes', stage: stage() }),
    on: () => state().game.state.options.run,
  }
  must({ type: 'house-camera', camera: { rev: 'abcdefgh', name: 'iPad', doing: 'ready' } })
  must({ type: 'choose', game: 'shapes' })
  for (const person of comes) must(person === 'guest' ? { type: 'operator-guest' } : { type: 'operator-in', person })
  return t
}

test('a level that is done is kept for who played it, and the next evening begins after it', () => {
  const t = evening()
  assert.deepEqual([t.begins(), t.panel().level, t.panel().pill], [{ level: 1, kind: 0 }, 1, 'Level 1'])
  t.ends(DONE)
  assert.deepEqual(t.told, [{ h0: { standard: { level: 2, lost: [1, 0] } } }])
  assert.deepEqual([t.panel().level, t.panel().levelNext, t.panel().pill, t.panel().line], [1, 2, 'Level 1', 'Level 1 is done! Level 2 is open.'])
  assert.equal(t.runs().level, 2)
  const next = evening({ progress: { h0: { shapes: t.told[0].h0 }, house: far(5) } })
  assert.equal(next.begins().level, 2)
  assert.equal(evening({ comes: ['h1'], progress: { h0: far(6) } }).begins().level, 1, 'not for somebody else')
})

test('where nobody said who plays it is the house’s, and nothing of a guest is kept', () => {
  const t = evening({ comes: [], progress: { house: far(4) } })
  assert.equal(t.begins().level, 4)
  t.ends(DONE)
  assert.deepEqual(t.told, [{ house: { standard: { level: 5, lost: [4, 0] } } }])
  const guest = evening({ comes: ['guest'], progress: { house: far(4) } })
  assert.equal(guest.begins().level, 1)
  guest.ends(DONE)
  assert.deepEqual([guest.told, guest.runs().level], [[], 2], 'but this evening they go on')
})

test('two play the level of the one who is less far, and one who is through opens the next for both', () => {
  const t = evening({ comes: ['h0', 'h1'], progress: { h0: far(8), h1: far(3) } })
  assert.equal(t.begins().level, 3)
  t.ends(DONE, LOST)
  assert.deepEqual(Object.entries(t.told[0]).map(([who, { standard }]) => [who, standard.level]), [['h0', 8], ['h1', 4]])
  assert.equal(t.runs().level, 4)
})

test('with turns everybody is on their own level, and the sign says the one of who comes now', () => {
  const t = evening({ comes: ['h0', 'h1'], progress: { h0: far(4), h1: far(2) } })
  t.sets('people', 'one')
  assert.equal(t.begins().level, 4)
  t.ends(DONE)
  assert.deepEqual([t.panel().level, t.panel().levelNext, t.runs().level], [4, 2, 2])
})

test('a lost round takes no level away, and after a few it is a little kinder, also the next evening, until it is done', () => {
  const t = evening({ progress: { h0: far(6) } }), kinds = []
  t.begins()
  for (let i = 0; i <= KINDER.losses; i++) { kinds.push(t.on()); t.ends(LOST); t.runs() }
  assert.deepEqual(kinds, [0, 0, 0, 1].map(kind => ({ level: 6, kind })))
  assert.deepEqual(t.told.at(-1), { h0: { standard: at(6, KINDER.losses + 1) } })
  const next = evening({ progress: { h0: far(6, KINDER.losses) } })
  assert.deepEqual(next.begins(), { level: 6, kind: 1 })
  next.ends(DONE)
  assert.deepEqual(next.runs(), { level: 7, kind: 0 })
})

test('whoever the camera lost, or who left early, has not lost the level, and what they had done by then counts', () => {
  for (const [name, how] of Object.entries({ UNSEEN, BLINKED, WALKED_OUT, CLOSED, nothing: [] })) {
    const t = evening({ progress: { h0: far(6, 2) } })
    t.begins()
    t.ends(how)
    assert.deepEqual([t.told, t.runs()], [[{ h0: { standard: at(6, 2) } }], { level: 6, kind: 0 }], name)
  }
  const two = evening({ comes: ['h0', 'h1'], progress: { h0: far(6, 1), h1: far(6, 1) } })
  two.begins()
  two.ends(LOST, UNSEEN)
  assert.deepEqual(two.told, [{ h0: { standard: at(6, 2) }, h1: { standard: at(6, 1) } }], 'each for themselves')
  const t = evening()
  t.begins()
  t.ends(walls([PERFECT, 7], [PENDING, 1]))
  assert.equal(t.told[0].h0.standard.level, 2)
  const left = evening({ progress: { h0: far(6, 2) } })
  left.begins()
  left.stops()
  assert.deepEqual(left.told, [])
})

test('made people who do not get there have lost it, and nobody who was through has', () => {
  let lost = 0
  for (const [kind, level] of [['child of 5', 1], ['adult, first evening', 6], ['grandparent of 85, seated', 1], ['adult, good at it', 12]]) for (let seed = 1; seed <= 12; seed++) {
    const [log] = playRound([kind], { seed, level }), isDone = log.filter(([, outcome]) => outcome >= THROUGH).length >= ENOUGH
    assert.equal(hasLost(log), !isDone, `${kind}, level ${level}, ${seed}`)
    lost += Number(!isDone)
  }
  assert.ok(lost > 8 && lost < 40, lost)
})

test('before a real camera: standing there loses the level, walking out or never being there does not', async () => {
  const pose = bot.person(0, 1), t = await startTable({ folder: new URL('.', import.meta.url), players: 1 }), camera = newCamera({ count: 1 }), lost = []
  openCamera(t)
  for (const plays of [() => ({}), now => (now.show?.[0] > 4 ? null : {}), pose]) {
    playBodyRound(t, { a: helloThen(pose), camera }) // The hello, and later the rest: both arms up for another one.
    playBodyRound(t, { a: helloThen(plays), camera })
    lost.push(t.room.getState().progress.house.shapes.standard)
    if (t.state().step === 'camera') openCamera(t)
  }
  assert.deepEqual(lost, [{ level: 1, lost: [1, 1] }, { level: 1, lost: [1, 1] }, { level: 2, lost: [1, 0] }])
})

test('Gentle counts apart, and Regular and Fast are one', () => {
  const t = evening({ progress: { h0: far(5) } })
  t.sets('pace', 'easy')
  assert.equal(t.begins().level, 1)
  t.ends(DONE)
  assert.deepEqual(t.told[0].h0, { easy: { level: 2, lost: [1, 0] }, standard: at(5) })
  t.stops()
  t.sets('pace', 'fast')
  assert.equal(t.begins().level, 5)
  t.ends(DONE)
  assert.deepEqual([t.told[1].h0.standard.level, t.told[1].h0.easy.level], [6, 2])
})

test('any level somebody has reached can be chosen, in the same words as in Lantern Run, and after that it goes on from there', () => {
  const rowOf = ({ manifest }) => { const { hidden, ...row } = manifest.options.find(({ key }) => key === 'level'); return { ...row, values: row.values.filter(({ value }) => value !== 'fixed') } }
  assert.deepEqual(rowOf(shapes), rowOf(lantern))
  assert.equal(rowOf(shapes).values.length, LEVELS.length + 1)
  assert.equal(evening().shown('level'), undefined, 'nothing to choose from at level 1')
  const t = evening({ progress: { h0: far(4), h1: far(9) } })
  assert.deepEqual(t.shown('level').values.map(({ label }) => label), ['Go on', '1', '2', '3', '4'])
  t.sets('level', 'level-2')
  assert.equal(t.begins().level, 2)
  t.ends(DONE)
  assert.equal(t.told[0].h0.standard.level, 4, 'what they had reached stays')
  assert.equal(t.runs().level, 3)
  t.stops()
  assert.equal(t.shown('level').value, 'next')
  assert.equal(t.begins().level, 4)
})

test('two may choose a level that only one of them has reached', () => {
  const t = evening({ comes: ['h0', 'h1'], progress: { h0: far(8), h1: far(2) } })
  t.sets('level', 'level-7')
  assert.equal(t.begins().level, 7)
  t.ends(LOST, DONE)
  assert.deepEqual(Object.values(t.told[0]).map(({ standard }) => standard.level), [8, 8])
  assert.equal(t.runs().level, 8)
})

test('after the last one it goes on, and a name is nowhere', () => {
  const t = evening({ progress: { h0: far(LEVELS.length) } })
  t.begins()
  t.ends(DONE)
  assert.equal(t.runs().level, LEVELS.length + 1)
  assert.ok(!JSON.stringify([t.told, t.panel()]).includes('Kai') && !JSON.stringify(t.panel()).includes('"lost":['))
})
