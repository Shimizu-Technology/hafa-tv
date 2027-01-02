// The levels: their courses, how hard they are for made-up players, and who is on which one.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { DEFAULT_AVATARS } from '../../packs.mjs'
import { createRoom } from '../../room.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import { MODULES_DIR, loadModule } from '../../modules.mjs'
import { FAR_MS, GRID_MS, LAST_LEVEL, isFair, levelCourse, levelOf } from './levels.mjs'
import { measure, playRun } from './players.test.mjs'
import world from './world.js'
import { LAST_GATE_MS, MOVE, STAGES } from './tuning.mjs'

const LEVELS = Array.from({ length: LAST_LEVEL }, (_, i) => i + 1)
const MORE = [13, 14, 15, 20, 33, 50, 99] // They go on without an end.
const KINDS = [0, 1, 2]
const lanes = rows => JSON.stringify(rows.map(({ at, lanes }) => [at, lanes]))

test('a body can do every level, also the kinder ones and Gentle, and all gates are in time with the music', () => {
  for (const n of [...LEVELS, ...MORE]) for (const gentle of [false, true]) for (const kind of KINDS) {
    const rows = levelCourse(n, { gentle, kind }), name = `level ${n}, ${gentle ? 'Gentle' : 'Regular'}, kind ${kind}`
    assert.ok(isFair(rows, { gentle }), name)
    assert.equal(new Set(rows.map(({ id }) => id)).size, rows.length, name)
    assert.ok(rows.at(-1).at <= LAST_GATE_MS, name)
    // The breath between two places is where the music has it.
    for (const [place, from] of STAGES.entries()) {
      const own = rows.filter(row => row.place === place), before = rows.findLast(row => row.place === place - 1)
      assert.ok(own.length > 2 && (!before || before.at < from && own[0].at - before.at >= 2_500), `${name}: gates of place ${place}`)
    }
    // What the scenery has at a time of its own isn't on the grid: the forks, the arch, the water and the last gate before a road rejoins.
    const loose = rows.filter(row => row.at % GRID_MS !== 0)
    assert.deepEqual(loose.filter(row => !row.wave && row.high <= 0 && row.type !== 'fork' && row.type !== 'road').map(({ at, type }) => [at, type]), [], name)
    assert.deepEqual(rows.filter(row => row.wave).map(row => [row.wave, row.at]), [[1, 37_900], [2, 40_000]], name)
    assert.equal(rows.find(row => row.archAt).archAt, 36_500, name)
    for (const row of rows.filter(row => row.spark)) assert.ok(row.lanes[row.reward] !== MOVE.block && row.reward >= 0, `${name}: a spark nobody can get`)
  }
})

test('a level is the same every time, and no two are the same: other gates at other times', () => {
  // Somebody's best belongs to a course. Whoever changes one on purpose writes the new ones here, and measures them: evidence/p30.9.
  const marks = gentle => LEVELS.map(n => createHash('sha256').update(lanes(levelCourse(n, { gentle }))).digest('hex').slice(0, 6)).join(' ')
  assert.equal(marks(false), 'e46f1c 84c075 636ac3 0173ea dc01a8 016d4d bf9aff 2e986e 946798 cd5b3a 817d87 a8b47a')
  assert.equal(marks(true), '933fee 41b154 efdf2a dc7044 24b136 040e24 615d6b 4aa31d eca823 bee093 28ab6b 8a93e7')
  const all = [...LEVELS, ...MORE]
  assert.equal(new Set(all.map(n => lanes(levelCourse(n)))).size, all.length)
  assert.equal(new Set(all.map(n => levelCourse(n).map(({ at }) => at).join())).size, all.length)
})

test('one new thing at a time: no level before has it, and the first one of it comes first and costs nothing', () => {
  const has = {
    barrel: rows => rows.some(row => row.roller), squeeze: rows => rows.some(row => row.type === 'squeeze'),
    both: rows => rows.some(row => row.type === 'both'), mixed: rows => rows.some(row => row.type === 'mixed'),
    fork: rows => rows.some(row => row.type === 'road' && row.lanes.slice(0, 2).includes(MOVE.block) && row.lanes[2] !== MOVE.open),
    storm: rows => rows.some(row => row.wave === 2 && row.lanes[1] === MOVE.block),
    quick: rows => rows.some((row, i) => i > 0 && row.at - rows[i - 1].at === 1_250),
  }
  const news = LEVELS.map(n => levelOf(n).news)
  assert.equal(new Set(news.filter(Boolean)).size, news.filter(Boolean).length)
  for (const n of LEVELS) {
    const level = levelOf(n), rows = levelCourse(n)
    if (['barrel', 'squeeze', 'both', 'mixed', 'mist', 'quick'].includes(level.news)) {
      assert.equal(rows[0].free, true, `level ${n}`)
      if (!['mist', 'quick'].includes(level.news)) assert.equal(rows[0].type, level.news)
      if (level.news !== 'quick') assert.ok(rows[1].at - rows[0].at >= 2_500, 'time to look at it')
    }
    if (level.news === 'storm') assert.equal(rows.find(row => row.wave === 2).free, true)
    assert.ok(rows.filter(row => row.free).length <= 1)
    assert.ok(!rows.some(row => row.free && row.spark))
    if (!has[level.news] || level.news === 'fork') continue
    assert.ok(has[level.news](rows), `level ${n} has ${level.news}`)
    for (let before = 1; before < n; before++) assert.ok(!has[level.news](levelCourse(before)), `level ${before} has ${level.news} already`)
  }
  assert.deepEqual(LEVELS.filter(n => levelOf(n).sight < FAR_MS), [10, 11, 12])
})

test('the first gate of something new takes no lantern', () => {
  for (const n of [2, 3, 4, 9]) {
    const { rows } = playRun({ who: 'still', options: { pace: 'standard', level: n } })
    assert.equal(rows[0].free, true)
    assert.notEqual(rows[0].status, 1, `level ${n}`)
    assert.ok(rows.some(row => row.status === 2), 'and later ones do')
  }
})

test('each level is a little harder than the last, and a kinder one is easier', t => {
  const RUNS = 160, home = (who, level, more = {}) => measure(who, { pace: 'standard', level, ...more }, RUNS).home
  const adult = LEVELS.map(n => home('adult', n)), good = LEVELS.map(n => home('good', n))
  t.diagnostic(JSON.stringify({ adult, good }))
  assert.ok(adult[0] >= 0.7, 'somebody who has never played gets home within about two tries')
  assert.ok(good.slice(0, 9).every(share => share >= 0.8))
  for (const n of [9, 10, 11]) assert.ok(adult[n] <= 0.33 && good[n] >= 0.5 && good[n] > 2 * adult[n], `level ${n + 1} is for good players`)
  // Few runs, so neighbours may be the wrong way round by a little. Two levels on it's always harder.
  for (let i = 1; i < adult.length; i++) assert.ok(adult[i - 1] - adult[i] <= 0.22 && adult[i] - adult[i - 1] <= 0.07, `level ${i} to ${i + 1}: ${adult[i - 1]} to ${adult[i]}`)
  for (let i = 3; i < adult.length; i++) assert.ok(adult[i] < adult[i - 3])
  for (const n of [8, 10, 12]) assert.ok(home('adult', n, { kind: 2 }) >= home('adult', n) + 0.1, `level ${n}, kinder`)
  for (const n of [1, 5, 9]) assert.ok(measure('child', { pace: 'easy', level: n }, RUNS).home >= 0.75, `a small child on Gentle, level ${n}`)
  for (const n of [13, 20, 33]) assert.ok(home('good', n) >= 0.3, `level ${n} can be done`)
})

// ---- Who is on which one. The real room, and a run is over when the test says so.

const lantern = await loadModule(`${MODULES_DIR}/lantern`, 'lantern')
const PACK = { id: 'table', kind: 'kids', entries: Array.from({ length: 12 }, (_, i) => ({ key: `item-${i}` })) }
const NAMES = ['Kai', 'Lani', 'Tano']
const PEOPLE = NAMES.map((name, n) => ({ person: `h${n}`, name, avatar: DEFAULT_AVATARS[n], colorSlot: n, little: false }))
const far = level => ({ lantern: { standard: { level, lost: [level, 0], best: [] } } })

function evening({ comes = ['h0'], ...given } = {}) {
  let now = 1_000
  const told = []
  const room = createRoom({ now, random: mulberry32(3), packs: [PACK], modules: [lantern], people: PEOPLE, ...given })
  const must = command => {
    const result = room.dispatch(command, now)
    assert.ok(result.ok, `${command.type}: ${result.code}`)
    told.push(...result.events.filter(({ type }) => type === 'progress'))
    return result
  }
  const state = () => room.getState(), stage = () => state().stageNumber
  const t = {
    told, must, state,
    tv: () => room.view({ role: 'tv' }, now),
    comes: (...all) => all.forEach(person => must(person === 'guest' ? { type: 'operator-guest' } : { type: 'operator-in', person })),
    sets: (key, value) => must({ type: 'set-up', game: 'lantern', key, value }),
    shown: key => t.tv().setup.options.find(row => row.key === key),
    begins() {
      must({ type: 'choose', game: 'lantern' })
      must({ type: 'operator-start', game: 'lantern', stage: stage() })
      must({ type: 'house-act', stage: stage(), action: 'camera', fields: { on: 'yes' } })
      t.runs()
    },
    // Six turns are a game, and after it the same people begin another.
    runs() {
      for (let i = 0; i < 6 && state().game?.state.step !== 'play'; i++) {
        if (state().status === 'playing') must({ type: 'operator-skip', stage: stage() })
        else t.begins()
      }
    },
    // How a run ends, one for each who ran.
    ends(...runners) {
      const all = runners.map((one, seat) => ({ seat, score: 1000, distance: 400, delivered: false, left: false, unseen: false, ...one }))
      must({ type: 'world', stage: stage(), outcome: { why: 'done', quiet: false, result: { score: 1000, each: all.map(({ score }) => score), runners: all } } })
    },
    stops: () => must({ type: 'operator-stop', game: 'lantern', stage: stage() }),
    on: () => state().game.state.options.run,
    line: () => t.tv().panel.line,
  }
  must({ type: 'house-camera', camera: { rev: 'abcdefgh', name: 'iPad', doing: 'ready' } })
  must({ type: 'choose', game: 'lantern' })
  t.comes(...comes)
  return t
}
const HOME = { delivered: true, score: 3000 }

test('home opens the next level, which begins by itself, and a lost one is on again', () => {
  const t = evening()
  t.begins()
  assert.deepEqual([t.on(), t.tv().panel.level, t.tv().panel.pill], [{ level: 1, kind: 0 }, 1, 'Level 1'])
  t.ends(HOME)
  assert.deepEqual([t.line(), t.tv().panel.level, t.tv().panel.levelNext], ['Level 1 done! Next: level 2.', 1, 2])
  t.runs()
  assert.deepEqual([t.on(), t.tv().panel.news, t.tv().panel.pill], [{ level: 2, kind: 0 }, 'barrel', 'Level 2'])
  t.ends({})
  assert.equal(t.line(), 'Lantern out! Next: level 2 again.')
  t.runs()
  assert.equal(t.on().level, 2)
})

test('after three lost runs it is a little kinder, after five once more, nobody is told, and after one at home it is whole again', () => {
  const t = evening(), kinds = []
  t.begins()
  const quiet = JSON.stringify(t.tv().panel)
  for (let i = 0; i < 6; i++) { kinds.push(t.on().kind); t.ends({}); t.runs() }
  assert.deepEqual(kinds, [0, 0, 0, 1, 1, 2])
  assert.deepEqual([t.on(), Object.keys(t.tv().panel)], [{ level: 1, kind: 2 }, Object.keys(JSON.parse(quiet))])
  assert.ok(!/"run"|"kind"|kinder/.test(JSON.stringify(t.tv().panel)))
  t.ends(HOME)
  t.runs()
  assert.deepEqual(t.on(), { level: 2, kind: 0 })
  t.stops()
  t.sets('level', 'level-1')
  t.begins()
  assert.deepEqual(t.on(), { level: 1, kind: 0 }, 'the first one too')
})

test('whoever the camera lost, or who left, has not lost the level', () => {
  const t = evening()
  t.begins()
  for (let i = 0; i < 4; i++) { t.ends(i % 2 ? { unseen: true } : { left: true }); t.runs() }
  assert.deepEqual(t.on(), { level: 1, kind: 0 })
})

test('everybody of the house has a level of their own from one evening to the next, a guest begins at 1, and no name is told', () => {
  const t = evening({ progress: { h0: far(6), house: far(3) } })
  t.begins()
  assert.equal(t.on().level, 6)
  t.ends(HOME)
  assert.deepEqual(t.told, [{ type: 'progress', game: 'lantern', progress: { h0: { standard: { level: 7, lost: [6, 0], best: [0, 0, 0, 0, 0, 3000] } } } }])
  t.stops()
  t.must({ type: 'operator-out', person: 'h0' })
  t.comes('guest')
  t.begins()
  assert.equal(t.on().level, 1, 'not the one of whoever played before, nor the house’s')
  t.ends(HOME)
  assert.equal(t.told.length, 1, 'nothing of a guest is kept')
  t.runs()
  assert.equal(t.on().level, 2, 'but this evening they go on')
  assert.ok(!JSON.stringify([t.told, t.tv().panel]).includes('Kai'))
  assert.ok(!JSON.stringify(t.tv()).includes('"progress"'))
})

test('a house that never said who plays has one progress for all', () => {
  const t = evening({ comes: [], progress: { house: far(4) } })
  t.begins()
  assert.equal(t.on().level, 4)
  t.ends(HOME)
  assert.deepEqual(Object.keys(t.told[0].progress), ['house'])
})

test('two side by side play the level of the one who is less far, and one of them at home opens the next for both', () => {
  const t = evening({ comes: ['h0', 'h1'], progress: { h0: far(8), h1: far(3) } })
  assert.equal(t.shown('people').value, 'two')
  t.begins()
  assert.equal(t.on().level, 3)
  t.ends(HOME, {})
  assert.deepEqual(Object.entries(t.told[0].progress).map(([who, { standard }]) => [who, standard.level]), [['h0', 8], ['h1', 4]])
  t.runs()
  assert.equal(t.on().level, 4)
})

test('with turns the sentence is about who has just run, and the next level is the one of who comes now', () => {
  const t = evening({ comes: ['h0', 'h1'], progress: { h0: far(4), h1: far(2) } })
  t.sets('people', 'one')
  t.begins()
  assert.equal(t.on().level, 4)
  t.ends(HOME)
  assert.deepEqual([t.line(), t.tv().panel.levelNext], ['Level 4 done! Next: level 5.', 2])
  t.runs()
  assert.equal(t.on().level, 2)
  t.ends({})
  assert.deepEqual([t.line(), t.tv().panel.levelNext], ['Lantern out! Next: level 2 again.', 5])
})

test('Gentle counts apart: a child there is not on the level of the same place on Regular', () => {
  const t = evening({ progress: { h0: far(5) } })
  t.sets('pace', 'easy')
  t.begins()
  assert.equal(t.on().level, 1)
  t.ends(HOME)
  const { easy, standard } = t.told[0].progress.h0
  assert.deepEqual([easy.level, standard.level], [2, 5])
})

test('any level somebody has reached can be chosen, no other is shown, and after that it goes on from there', () => {
  const t = evening({ progress: { h0: far(4) } })
  assert.deepEqual(t.shown('level').values.map(({ label }) => label), ['Go on', '1', '2', '3', '4'])
  assert.deepEqual(t.shown('pace').values.map(({ label }) => label), ['Gentle', 'Regular'])
  t.sets('level', 'level-2')
  t.begins()
  assert.equal(t.on().level, 2)
  t.ends(HOME)
  assert.equal(t.told[0].progress.h0.standard.level, 4, 'what they had reached stays')
  t.runs()
  assert.equal(t.on().level, 3)
  t.stops()
  assert.equal(t.shown('level').value, 'next')
  t.begins()
  assert.equal(t.on().level, 4)
})

test('a level that was chosen goes with whoever had reached it', () => {
  const t = evening({ comes: ['h0'], progress: { h0: far(9), h1: far(2) } })
  t.sets('level', 'level-8')
  t.comes('h1')
  assert.equal(t.shown('level').value, 'level-8')
  t.must({ type: 'operator-out', person: 'h0' })
  assert.deepEqual([t.shown('level').value, t.shown('level').values.length], ['next', 3])
  t.sets('level', 'level-2')
  t.sets('pace', 'easy')
  assert.equal(t.shown('level'), undefined, 'nothing to choose from at level 1')
  t.begins()
  assert.equal(t.on().level, 1)
})

test('the best of a level is there again the next time it is played', () => {
  const t = evening()
  t.begins()
  t.ends({ ...HOME, score: 2500 })
  t.stops()
  t.sets('level', 'level-1')
  t.begins()
  assert.equal(t.tv().panel.levelBest, 2500)
  t.ends({ score: 400 })
  assert.equal(t.tv().panel.levelBest, 2500)
  assert.equal(t.told.at(-1).progress.h0.standard.best[0], 2500)
})

test('after the last one they go on, and the course for measuring counts nothing', () => {
  const t = evening({ progress: { h0: far(LAST_LEVEL) } })
  t.begins()
  t.ends(HOME)
  t.runs()
  assert.equal(t.on().level, LAST_LEVEL + 1)
  t.stops()
  const before = t.told.length
  t.sets('level', 'fixed')
  t.begins()
  assert.equal(t.on(), undefined)
  t.ends(HOME)
  assert.equal(t.told.length, before)
  assert.equal(t.line(), 'Lantern delivered!')
})

test('the way is never built again in the middle of a game: every level is on the same road, and Gentle keeps its own', () => {
  for (const [pace, wanted] of [['standard', 'standard'], ['easy', 'easy']]) {
    const t = evening({ progress: { h0: { lantern: { [pace]: { level: 6, lost: [6, 0], best: [] } } } } })
    t.sets('pace', pace)
    t.begins()
    for (let i = 0; i < 4; i++) { assert.equal(t.tv().panel.pace, wanted); t.ends(HOME); assert.equal(t.tv().panel.pace, wanted); t.runs() }
    assert.equal(t.on().level, 10)
  }
})

test('the TV says the level and what is new before the run, and after it what comes next', () => {
  const { level, card } = world.HafaLanternWorld
  const t = evening({ progress: { h0: far(2) } })
  t.begins()
  assert.deepEqual({ ...level(t.tv().panel) }, { name: 'Level 2', news: 'New: The barrel rolls to your lane' })
  t.ends(HOME)
  const home = card(t.tv().panel, { ...HOME, endedAt: 60_000, distance: 907 }, 3000)
  assert.deepEqual([home.title, home.best, home.line, home.again], ['Level 2 done!', 'New best on level 2!', 'Level 3 is open!', 'Both hands up for level 3'])
  t.runs()
  t.ends({})
  const lost = card(t.tv().panel, { delivered: false, endedAt: 20_000, distance: 200, score: 100 }, 100)
  assert.deepEqual([lost.title, lost.again], ['', 'Both hands up for level 3'])
  assert.match(lost.line, /^\d+ m to the storm$/)
  for (const n of LEVELS) { const said = level({ level: n, news: levelOf(n).news }); assert.ok(said.name === `Level ${n}` && (levelOf(n).news === null) === !said.news, `level ${n}: ${said.news}`) }
  // A whole game is six turns. After the last one nobody is asked to lift their hands.
  while (!t.tv().panel.last) { t.runs(); t.ends({}) }
  assert.equal(card(t.tv().panel, { delivered: false, endedAt: 20_000, distance: 200, score: 100 }, 100).again, 'Next time: level 3')
})
