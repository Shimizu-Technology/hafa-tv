// For tests: ten games with their real titles, groups, pictures and smallest numbers of players, written as
// real game folders. A real server that loads them has twelve, with the two older ones. Six more made-up ones,
// for a shelf of eighteen, come with `more`.
//   startFixtureServer({ moduleDirs: [writeTestGames(t)] })
//   startFixtureServer({ moduleDirs: [writeTestGames(t, { more: SIX_MORE })] })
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
  { id: 'coconut', title: 'Coconut Catch', group: 'little', order: 10, min: 1 },
  { id: 'splash', title: 'Color Splash', group: 'little', order: 30, min: 1, options: OPTIONS },
  { id: 'canoe', title: 'Canoe Race', group: 'everyone', order: 10, min: 1 },
  { id: 'sumo', title: 'Crab Sumo', group: 'everyone', order: 20, min: 2 },
  { id: 'charades', title: 'Charades', group: 'everyone', order: 40, min: 2 },
  { id: 'photo', title: 'Photo Reveal', group: 'everyone', order: 50, min: 1, needs: ['photos'] },
  { id: 'fake', title: 'Fake Answer', group: 'grown', order: 10, min: 3 },
  { id: 'imposter', title: 'Imposter', group: 'grown', order: 20, min: 3 },
  { id: 'likely', title: "Who's Most Likely To", group: 'grown', order: 30, min: 3 },
  { id: 'year', title: 'Guess the Year', group: 'grown', order: 40, min: 1, needs: ['photos'] },
]

// Most of them in the biggest group, and one of them as long as a title can be.
export const SIX_MORE = [
  { id: 'kites', title: 'Kite Tangle', group: 'little', order: 40, min: 1, picture: 'coconut' },
  { id: 'lanterns', title: 'Lantern Maze', group: 'everyone', order: 60, min: 1, picture: 'photo', options: OPTIONS },
  { id: 'mangoes', title: 'Mango Tower', group: 'everyone', order: 70, min: 1, picture: 'splash' },
  { id: 'relay', title: 'Rainy Afternoon Relays', group: 'everyone', order: 80, min: 2, picture: 'sumo' },
  { id: 'turtles', title: 'Turtle Parade', group: 'everyone', order: 90, min: 1, picture: 'canoe' },
  { id: 'whispers', title: 'Whispers', group: 'grown', order: 50, min: 4, picture: 'fake' },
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

export function writeTestGames(t, { games = TEST_GAMES, more = [] } = {}) {
  const top = mkdtempSync(join(tmpdir(), 'hafa-twelve-'))
  t.after(() => rmSync(top, { recursive: true, force: true }))
  for (const { id, title, group, order, min, needs = [], options = [], picture = id } of [...games, ...more]) {
    const dir = join(top, id)
    mkdirSync(dir)
    writeFileSync(join(dir, 'game.json'), JSON.stringify({
      id, title, goal: `${title}: try it!`, group, order, players: { min, max: 8 }, icon: 'icon.svg', options, needs, kind: 'turns',
      phone: ['phone.js', 'phone.css'], tv: ['screen.js', 'screen.css'], server: [],
    }))
    writeFileSync(join(dir, 'rules.mjs'), RULES)
    writeFileSync(join(dir, 'phone.js'), `export default ${PANEL}\n`)
    writeFileSync(join(dir, 'screen.js'), `HafaGames.add('${id}', ${PANEL})\n`)
    writeFileSync(join(dir, 'phone.css'), '')
    writeFileSync(join(dir, 'screen.css'), '')
    cpSync(fileURLToPath(new URL(`./look/icons/${picture}.svg`, import.meta.url)), join(dir, 'icon.svg'))
  }
  return top
}

// The TV's page with everything the remote can do, showing the views a test gives it: `show(view)` in the page.
export async function openDrawnTv(browser, server, size) {
  const page = await browser.page({ ...size, url: 'about:blank' })
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: 'delete window.EventSource' }) // Only the views from here.
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] }) // Everything is there at once.
  await page.send('Page.navigate', { url: `${server.screenUrl}/` })
  await page.until('window.HafaGameScreen && document.getElementById("stage")')
  await page.run(`(() => {
    const node = id => document.getElementById(id)
    node('stage').classList.add('tv-mode')
    window.remote = HafaGameScreen.createScreenRenderer({
      stageEl: node('stage'), screenRoot: node('screen-root'), headerContext: node('header-context'), roundPill: node('round-pill'),
      cornerQrEl: node('corner-qr'), cornerQrCanvas: node('corner-qr-canvas'), cornerQrCode: node('corner-qr-code'),
    }, {})
    window.show = view => remote.setView(view)
  })()`)
  return page
}
