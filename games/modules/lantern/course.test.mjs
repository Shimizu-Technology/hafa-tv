import assert from 'node:assert/strict'
import test from 'node:test'
import { openRound } from '../../live/world.mjs'
import { startTable } from '../../table.mjs'
import { openCamera } from '../../test-body.mjs'
import { course, eveningPhrase, EVENING_LENGTH, verifyCourse } from './course.mjs'
import { measurePhrases, race } from './replay.test.mjs'
import { LAST_GATE_MS, MOVE, STAGES, TIERS } from './tuning.mjs'

const folder = new URL('.', import.meta.url)
const layouts = seed => STAGES.map((_, place) => eveningPhrase(seed, place).index)
const sameCount = (a, b) => a.filter((phrase, place) => phrase === b[place]).length

test('Tonight cycles through five distinct, reachable phrases per place at every pace', () => {
  assert.equal(new Set(Array.from({ length: EVENING_LENGTH }, (_, seed) => layouts(seed).join(','))).size, EVENING_LENGTH)
  for (const tier of TIERS) {
    const choices = STAGES.map(() => new Map())
    const totals = []
    for (let seed = 0; seed < EVENING_LENGTH; seed++) {
      const phrases = STAGES.map((_, place) => course(seed, tier, place))
      const rows = phrases.flat()
      assert.ok(verifyCourse(rows, tier), `${tier}, card ${seed}`)
      assert.ok(rows.at(-1).at <= LAST_GATE_MS)
      assert.deepEqual(rows.filter(row => row.wave).map(row => [row.wave, row.at]), [[1, 37_900], [2, 40_000]])
      assert.equal(rows.find(row => row.archAt).archAt, 36_500)
      for (const [place, phrase] of phrases.entries()) {
        const { index, name, difficulty } = eveningPhrase(seed, place)
        assert.ok(name && difficulty[tier] > 0)
        choices[place].set(index, JSON.stringify(phrase.map(row => [row.at, row.lanes])))
        const sparkCounts = tier === 'easy' ? [2, 3, 2, 2] : [2, 2, 1, 3]
        const sparks = phrase.filter(row => row.spark)
        assert.equal(sparks.length, sparkCounts[place])
        assert.ok(sparks.every(row => row.reward >= 0 && row.lanes[row.reward] !== MOVE.block))
        if (tier !== 'easy' && place === 1) {
          assert.deepEqual(sparks.map(row => row.lanes[2]), [MOVE.duck, MOVE.jump], 'follow the high-road cue')
        }
        if (tier !== 'easy' && place === 3) {
          assert.ok(sparks.some(row => row.phrase <= 4 && row.reward === 2 && row.lanes[2] === MOVE.jump), 'jump for a high-road spark')
        }
      }
      totals.push(STAGES.reduce((sum, _, place) => sum + eveningPhrase(seed, place).difficulty[tier], 0))
      assert.ok(sameCount(layouts(seed), layouts(seed + 1)) <= 1, `cards ${seed} and ${seed + 1}`)
      assert.deepEqual(course(seed, tier, 1), course(seed + EVENING_LENGTH, tier, 1))
    }
    for (const place of choices) assert.equal(new Set(place.values()).size, 5, tier)
    assert.ok(Math.max(...totals) - Math.min(...totals) <= totals.reduce((a, b) => a + b) / totals.length * 0.22,
      `${tier} total expected hits per 100 runs: ${totals.join(', ')}`)
  }
})

test('Tonight advances through camera retries and a fresh start in the same room', async () => {
  const table = await startTable({ folder, players: 1, options: { course: 'evening', people: 'two' } })
  openCamera(table)
  assert.ok(table.skip().ok)
  const first = table.state().options.seed

  function inspectRound() {
    const live = openRound(table.room.getState(), 99)
    const data = JSON.parse(live.scene().json).f[4][2]
    assert.equal(data.length, 2)
    assert.deepEqual(data[0][9], data[1][9], 'both camera seats have the same opening')
  }
  inspectRound()
  assert.ok(table.skip().ok)
  table.wait(700)
  assert.ok(table.act('p1', 'again').ok)
  assert.equal(table.state().options.seed, first + 1)
  assert.ok(sameCount(layouts(first), layouts(first + 1)) <= 1)
  inspectRound()

  const now = table.room.getState().lastNow
  assert.ok(table.room.dispatch({ type: 'operator-stop', game: 'lantern', stage: table.room.getState().stageNumber }, now).ok)
  table.again()
  openCamera(table)
  assert.ok(table.skip().ok)
  assert.equal(table.state().options.seed, first + 2)
  inspectRound()
})

for (const [tier, profile, minimum, maximum] of [['easy', 'clumsy', 30, 34], ['standard', 'ordinary', 20, 24], ['fast', 'ordinary', 15, 21]]) {
  test(`${tier} evening phrases share a difficulty band and the last place raises pressure`, t => {
    const totals = measurePhrases(tier)
    for (const [place, phrases] of totals.entries()) {
      const risks = phrases.map(({ hits, runs }) => hits * 100 / runs)
      const mean = risks.reduce((sum, risk) => sum + risk, 0) / risks.length
      for (const [index, risk] of risks.entries()) {
        const seed = Array.from({ length: EVENING_LENGTH }, (_, card) => card).find(card => eveningPhrase(card, place).index === index)
        const phrase = eveningPhrase(seed, place)
        assert.equal(phrase.difficulty[tier], Math.round(risk), phrase.name)
        assert.ok(risk >= mean * 0.5 && risk <= mean * 1.6, `${phrase.name}: ${risk.toFixed(1)} vs ${mean.toFixed(1)} per 100 runs`)
      }
      t.diagnostic(`place ${place + 1}: ${risks.map(risk => risk.toFixed(1)).join(', ')} hits per 100 runs`)
    }
    const risk = places => {
      const picked = places.flatMap(place => totals[place])
      return picked.reduce((sum, phrase) => sum + phrase.hits, 0) / picked.reduce((sum, phrase) => sum + phrase.runs, 0)
    }
    assert.ok(risk([3]) > risk([0, 1]), 'the final phrase is harder than the opening two')
    for (const start of [1, 61]) {
      const runs = Array.from({ length: 36 }, (_, n) => race({
        tier, profile, strategy: tier === 'easy' ? 'plan' : 'natural', seed: n + start, fixed: false,
      }).results[0])
      const finished = runs.filter(result => result.delivered).length
      t.diagnostic(`${finished}/36 ${profile} deliveries on seeds ${start}–${start + 35}`)
      assert.ok(finished >= minimum && finished <= maximum, finished)
      const losses = runs.filter(result => !result.delivered)
      if (tier !== 'easy') assert.ok(losses.filter(result => result.endedAt >= 40_000).length > losses.length / 2, 'most losses arrive in the last third')
    }

  })
}
