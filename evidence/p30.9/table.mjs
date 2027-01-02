// How many of the made-up players get home on each level, and where the others lose: games/modules/lantern/players.test.mjs.
//
//   node evidence/p30.9/table.mjs [runs=400] [levels, as in 1,2,3]      prints rows of README.md. Several at a time are quicker
import { levelOf, LAST_LEVEL } from '../../games/modules/lantern/levels.mjs'
import { measure } from '../../games/modules/lantern/players.test.mjs'

const runs = Number(process.argv[2] ?? 400), levels = process.argv[3]?.split(',').map(Number) ?? Array.from({ length: LAST_LEVEL }, (_, i) => i + 1)
const FROM = 10_001 // Other runs than the ones that the seeds were picked with.
const percent = n => `${Math.round(n * 100)} %`
for (const level of levels) {
  const of = (who, more = {}) => measure(who, { pace: 'standard', level, ...more }, runs, { from: FROM })
  const adult = of('adult'), good = of('good'), child = of('child'), gentle = of('child', { pace: 'easy' })
  const once = of('adult', { kind: 1 }).home, twice = of('adult', { kind: 2 }).home
  // Three tries at the whole level, two at the kinder one, then the kindest until it is done.
  const tries = (1 - (1 - adult.home) ** 3) / adult.home + (1 - adult.home) ** 3 * ((1 - (1 - once) ** 2) / once + (1 - once) ** 2 / twice)
  const lost = adult.places.map(n => Math.round(n * 100)).join(' · ')
  const worst = Object.entries(adult.types).sort(([, a], [, b]) => b - a).slice(0, 2).map(([type]) => type).join(', ')
  console.log(`| ${level} | ${levelOf(level).news ?? ''} | ${percent(adult.home)} | ${tries.toFixed(1)} | ${lost} | ${worst} | ${percent(good.home)} | ${percent(child.home)} | ${percent(gentle.home)} | ${percent(once)} | ${percent(twice)} |`)
}
