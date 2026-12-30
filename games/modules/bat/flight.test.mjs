import assert from 'node:assert/strict'
import test from 'node:test'
import { follow, newCrowd, placeOf } from '../../body/people.mjs'
import { newCamera } from '../../test-body.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import bot, { pilot } from './bot.test.mjs'
import { RING, flyStep, showFlight, startFlight } from './rules.mjs'

const TAKEN = 2
const mean = numbers => numbers.reduce((sum, n) => sum + n, 0) / numbers.length

function fly(style, sits, seed) {
  const round = startFlight(mulberry32(seed))
  const noise = mulberry32(seed * 213)
  const player = pilot(style, sits)
  const by = style === 'thumb' ? 'thumb' : 'camera'
  const camera = newCamera({ torso: sits ? 12 : 18 })
  const crowd = newCrowd({ by, count: 1, sit: true })
  const views = []
  const frames = []
  let newest = null
  let armsDown = 0
  let buttonDown = false

  for (let step = 1; step <= 2250; step += 1) {
    const at = step * 1000 / 30
    const reaction = ['beginner', 'thumb'].includes(style) ? 12 : 8
    const [clock, show] = views[Math.max(0, views.length - reaction)] ?? [0, showFlight(round)]
    let input
    if (by === 'thumb') {
      const hand = bot.steer({ frame: [2, [clock], [], [], show], state: { step: 'play', thumb: 'one' }, id: 'one' })
      input = { ...hand, pressed: hand.down && !buttonDown }
      buttonDown = hand.down
    } else {
      if (step % 3 === 1) {
        const pose = player({ clock, show })
        if (!pose.left) armsDown += 3
        const more = camera(pose)
        more[1] = 0
        more[6] = Math.min(100, Math.max(-100, Math.round(more[6] + (noise() - 0.5) * 12)))
        const delay = (seed % 2 === 0 ? 300 : 360) + noise() * 35
        frames.push({ more, at, due: at + delay })
      }
      while (frames[0]?.due <= at) newest = frames.shift()
      input = newest ? { more: newest.more, moreMs: at - newest.at } : null
    }
    follow(crowd, input, at, false)
    flyStep(round, [placeOf(crowd, crowd.people[0], at)], { at })
    views.push([step, showFlight(round)])
  }

  const afterRing = round.course.flatMap((item, i) => item.kind === RING && item.state === TAKEN
    ? [round.course.slice(i + 1, i + 4).filter(fruit => fruit.state === TAKEN).length] : [])
  const rain = round.course.filter(item => item.at >= 65_000 && item.state === TAKEN).length
  return { score: round.fruit, rings: round.rings, armsDown: armsDown / 30, afterRing, rain }
}

test('shuffled routes keep both ring descents intact and keep fruit arriving through the finish', () => {
  const paths = new Set()
  for (let seed = 1; seed <= 24; seed += 1) {
    const { course } = startFlight(mulberry32(seed))
    paths.add(JSON.stringify(course.map(({ x, y, kind }) => [x, y, kind])))
    assert.equal(course[0].at, 3400)
    assert.equal(course.at(-1).at, 74000)
    assert.equal(course.filter(item => item.at >= 65000).length, 11)
    assert.ok(course.every((item, i) => i === 0 || item.at - course[i - 1].at < 2800))
    for (const [i, ring] of course.entries()) {
      if (ring.kind !== RING) continue
      const [one, two, three] = course.slice(i + 1, i + 4)
      assert.ok(one.y - ring.y <= 6 && two.y > one.y && three.y > two.y)
      assert.ok(three.at - ring.at <= 3000)
    }
  }
  assert.equal(paths.size, 24)
})

test('flying skills pay off with late looks, and seated flight earns the same fruit', t => {
  const styles = [['idle', false], ['low', false], ['thumb', false], ['beginner', false],
    ['good', false], ['good', true], ['wild', false]]
  const scores = styles.map(([style, sits]) => {
    const runs = Array.from({ length: 8 }, (_, i) => fly(style, sits, i + 1))
    const score = mean(runs.map(run => run.score))
    const rings = mean(runs.map(run => run.rings))
    const rest = mean(runs.map(run => run.armsDown))
    const ringExits = runs.flatMap(run => run.afterRing)
    const afterRing = ringExits.length ? mean(ringExits) : 0
    const rain = mean(runs.map(run => run.rain))
    t.diagnostic(`${style}${sits ? ' seated' : ''}: ${score.toFixed(1)} score, ${rings.toFixed(1)} rings, ${rest.toFixed(1)} s arms down, ${afterRing.toFixed(1)} fruit after a ring, ${rain.toFixed(1)} in the rain`)
    return { score, rings, rest, afterRing, rain }
  })
  const [idle, low, thumb, beginner, good, seated, wild] = scores
  assert.ok(idle.score + 8 < low.score)
  assert.ok(Math.max(low.score, thumb.score) + 3 < beginner.score)
  assert.ok(beginner.score + 3 < good.score)
  assert.ok(Math.abs(good.score - seated.score) < 2)
  assert.ok(wild.score >= good.score * 0.28 && wild.score <= good.score * 0.42)
  assert.ok(good.rest >= 25 && seated.rest >= 25)
  assert.ok(good.afterRing >= 1.5)
  assert.ok(good.rain > beginner.rain && beginner.rain > idle.rain)
})
