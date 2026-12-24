// For tests: the ten games that come later, with their real titles, groups, pictures and smallest numbers of
// players, written as real game folders. A real server that loads them has all twelve.
//   startFixtureServer({ moduleDirs: [writeTestGames(t)] })
// Each lasts until somebody taps, and whoever sits first wins.

import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const row = (key, label, value, values) => ({ key, label, value, values: Object.entries(values).map(([id, text]) => ({ value: id, label: text })) })
const OPTIONS = [
  row('rounds', 'Rounds', 'three', { one: '1 round', three: '3 rounds', five: '5 rounds' }),
  row('speed', 'Speed', 'normal', { gentle: 'Gentle', normal: 'Normal' }),
  row('time', 'Time', 'normal', { normal: 'Normal', relaxed: 'More time' }),
]

export const TEST_GAMES = [
  { id: 'coconut', title: 'Coconut Catch', group: 'little', min: 1 },
  { id: 'splash', title: 'Color Splash', group: 'little', min: 1, options: OPTIONS },
  { id: 'canoe', title: 'Canoe Race', group: 'everyone', min: 1 },
  { id: 'sumo', title: 'Crab Sumo', group: 'everyone', min: 2 },
  { id: 'charades', title: 'Charades', group: 'everyone', min: 2 },
  { id: 'photo', title: 'Photo Reveal', group: 'everyone', min: 1, needs: ['photos'] },
  { id: 'fake', title: 'Fake Answer', group: 'grown', min: 3 },
  { id: 'imposter', title: 'Imposter', group: 'grown', min: 3 },
  { id: 'likely', title: "Who's Most Likely To", group: 'grown', min: 3 },
  { id: 'year', title: 'Guess the Year', group: 'grown', min: 1, needs: ['photos'] },
]

const RULES = `
export const actions = { tap: { from: 'any', fields: {} } }
export const start = ({ options, seats }) => ({ state: { over: false, options, first: seats[0].id } })
export const deadline = () => null
export const advance = state => ({ state })
export const act = state => ({ state: { ...state, over: true }, points: { [state.first]: 100 } })
export const seat = state => ({ state })
export const skip = () => ({ refuse: 'not-now' })
export const tv = () => ({})
export const phone = () => ({})
export const finished = state => (state.over ? { moment: { text: 'That was quick!' } } : null)
export const checkPhotos = photos => ({ ok: photos.length > 0, reason: null })
export const photosNeeded = () => ({ more: 1, what: '1 more photo' })
export const photos = state => ({ state })
`
const PANEL = "{ mount: function (root, ctx) { root.appendChild(ctx.el('p', 'test-panel', 'The game is on')) }, update: function () {}, unmount: function () {} }"

export function writeTestGames(t) {
  const top = mkdtempSync(join(tmpdir(), 'hafa-twelve-'))
  t.after(() => rmSync(top, { recursive: true, force: true }))
  for (const { id, title, group, min, needs = [], options = [] } of TEST_GAMES) {
    const dir = join(top, id)
    mkdirSync(dir)
    writeFileSync(join(dir, 'game.json'), JSON.stringify({
      id, title, group, players: { min, max: 8 }, icon: 'icon.svg', options, needs, kind: 'turns',
      phone: ['phone.js', 'phone.css'], tv: ['screen.js', 'screen.css'], server: [],
    }))
    writeFileSync(join(dir, 'rules.mjs'), RULES)
    writeFileSync(join(dir, 'phone.js'), `export default ${PANEL}\n`)
    writeFileSync(join(dir, 'screen.js'), `HafaGames.add('${id}', ${PANEL})\n`)
    writeFileSync(join(dir, 'phone.css'), '')
    writeFileSync(join(dir, 'screen.css'), '')
    cpSync(fileURLToPath(new URL(`./look/icons/${id}.svg`, import.meta.url)), join(dir, 'icon.svg'))
  }
  return top
}
