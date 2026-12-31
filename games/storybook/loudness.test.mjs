// How loud the games with the storybook look are, beside the TV's own sounds: with their real files, in the browser that
// plays them. Skipped where there is no Chrome. A family sets its TV once, for all games.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import { MODULES_DIR, loadModules } from '../modules.mjs'
import { openBrowser } from '../test-browser.mjs'
import { openMeter } from '../test-loudness.mjs'

const read = name => readFileSync(new URL(name, import.meta.url), 'utf8')

test('no game with the look is louder than the TV’s own sounds, and its tune is well under them', async t => {
  const browser = await openBrowser(t)
  if (!browser) return t.skip('no Chrome here')
  const meter = await openMeter(browser)
  const own = await meter.own()
  const ladder = Object.entries(own).sort(([, a], [, b]) => b.loud - a.loud)
  const loudest = ladder[0][1].loud
  const fanfare = own.win.loud // What the other games play for a great moment.
  t.diagnostic(`the TV's own, LUFS: ${ladder.map(([name, { loud }]) => `${name} ${loud}`).join(', ')}`)

  const { modules } = await loadModules([MODULES_DIR])
  const dressed = modules.filter(({ manifest }) => manifest.look === 'storybook').map(({ manifest }) => manifest.id)
  assert.ok(dressed.length > 0)
  for (const id of dressed) {
    const page = vm.createContext({ console })
    for (const file of ['paint.js', 'figure.js', 'stage.js']) vm.runInContext(read(file), page)
    let game = null
    page.HafaStory.add = (_, theirs) => { game = theirs }
    vm.runInContext(readFileSync(join(MODULES_DIR, id, 'screen.js'), 'utf8'), page)

    const clips = {}
    for (const [name, part] of Object.entries(game.sounds?.clips ?? {})) {
      clips[name] = await meter.part(join(MODULES_DIR, id, game.sounds.file), part[0], part[1], `HafaStory.loudness.clipGain(sound, ${JSON.stringify(part)})`)
      t.diagnostic(`${id}, ${name}: ${clips[name].loud} LUFS, peak ${clips[name].peak}`)
      assert.ok(clips[name].loud <= loudest, `${id}: ${name} is ${clips[name].loud}, and the TV's loudest is ${loudest}`)
      assert.ok(clips[name].loud > -40, `${id}: nobody hears ${name}`)
    }
    const most = Math.max(...Object.values(clips).map(({ loud }) => loud))
    if (Object.keys(clips).length > 0) assert.ok(Math.abs(most - fanfare) <= 2.5, `${id}: its loudest is ${most}, and the TV's fanfare is ${fanfare}`)
    if (!game.tune) continue
    const { from, long } = game.tune
    const tune = isCalm => meter.part(join(MODULES_DIR, id, game.tune.file), from, long, `HafaStory.loudness.tuneGain(HafaStory.loudness.strengthOf(sound, ${from}, ${long}), ${isCalm})`)
    const [plays, calm] = [await tune(false), await tune(true)]
    t.diagnostic(`${id}, the tune: ${plays.loud} LUFS at its loudest, ${calm.loud} while there's something to read`)
    assert.ok(plays.loud <= fanfare - 8, `${id}: the tune is ${plays.loud}`)
    assert.ok(calm.loud <= plays.loud - 4 && calm.loud > -45, `${id}: and ${calm.loud} while there's something to read`)
  }
})
