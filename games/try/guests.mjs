// People from another house in the party of party.mjs, for `--far` in evening.mjs: the real evening, relay, messenger and
// guest's page, all on this computer. Nothing is opened to anybody.
//
//   const guests = await openGuests({ server, tv, modules, closers })
//   const guest = await guests.come(browser, { ... })     knocks, is let in, and is played like any other phone
//   await guests.welcome(check, save)                     each hello that was on the TV, with its picture
//   await guests.greet(here, tv, check, photograph)       a wave from home, and one back
//   guests.close()                                        the evening is over, and the games at home go on

import { randomBytes } from 'node:crypto'
import { loadContent } from '../content.mjs'
import { createEvening } from '../far/evening.mjs'
import { createRelay } from '../far/messenger/relay.mjs'
import { siteFiles } from '../far/site.mjs'
import { openScreen } from './browsers.mjs'
import { startMessenger } from './messenger.mjs'
import { pause, until } from './server.mjs'

// Nobody's. A name of twelve wide letters and a place of twenty are the longest there are.
export const GUESTS = [
  { name: 'Isa', place: 'Mangotown', animal: 'Penguin', zone: 'Pacific/Honolulu', width: 390, height: 844 },
  { name: 'Wilhelmmmina', place: 'Wobblewood-on-Wombat', animal: 'Owl', zone: 'America/St_Johns', width: 320, height: 568 },
]

export async function openGuests({ server, tv, modules, closers }) {
  const houseKey = randomBytes(32).toString('base64url')
  const post = await startMessenger({ houseKey, site: siteFiles({ art: loadContent().art, modules }) })
  closers.push(() => post.close())
  const relay = createRelay({ messenger: post.origin, houseKey, tell: line => evening.receive(line) })
  closers.push(() => relay.houseGone())
  const evening = createEvening({ hub: server.hub, send: text => relay.hear(JSON.parse(text)), onProblem: error => server.reports.push(`farProblem ${error.message}`) })
  closers.push(() => evening.close())
  const opened = evening.open()
  if (!opened.ok) throw new Error(`No evening: ${opened.code}`)
  const link = await until(() => evening.state().link, 'the link')
  const { room } = server
  const hellos = new Map() // name -> the TV with their hello on it, or null
  const seen = (page, where, what, ms = 9_000) => until(() => page.locator(where).first().isVisible(), what, ms).then(() => true, () => false)
  const seatOf = name => {
    const { playerId } = evening.state().guests.find(one => one.name === name) ?? {}
    return room().getState().players.find(({ id }) => id === playerId) ?? null
  }

  async function come(browser, { name, place, animal, zone, width, height, webkit = false, theme = 'dark' }) {
    const guest = await openScreen(browser, { name, relay: null, url: link, width, height, webkit, theme, zone })
    closers.push(() => guest.context.close())
    guest.isFar = true
    guest.showing = () => guest.page.evaluate(() => document.getElementById('far').dataset.is).catch(() => '')
    const { page } = guest
    await page.locator('#far-name').fill(name)
    await page.locator('#far-place').fill(place)
    await page.locator('.far-animal', { has: page.getByRole('radio', { name: animal, exact: true }) }).tap()
    await page.locator('.far-knock').tap()
    const { id } = await until(() => evening.state().knocks.find(one => one.name === name), `${name} to knock`)
    // Before they're in: the hello is there at once, and not for long.
    hellos.set(name, seen(tv.page, `.far-hello:has-text("${name}")`, 'the hello', 20_000).then(found => pause(500).then(() => found && tv.page.screenshot())).catch(() => null))
    evening.letIn(id)
    guest.seat = () => seatOf(name)
    guest.view = () => room().view({ role: 'player', tokenHash: guest.token })
    guest.token = (await until(guest.seat, `${name} to sit down`)).tokenHash
    guest.id = guest.seat().id
    return guest
  }

  // Everybody who came was greeted, one after the other.
  async function welcome(check, save) {
    for (const [name, picture] of hellos) {
      const bytes = await picture
      check(`the TV says hello to ${name}`, bytes, 'it never did')
      if (bytes) save(`00-hello-${name.toLowerCase()}`, bytes)
    }
  }

  // A wave from home, and one back.
  async function greet(here, tv, check, photograph) {
    const [guest, home] = [here.find(({ isFar }) => isFar), here.find(({ isFar }) => !isFar)]
    if (!guest || !home) return
    await home.page.locator('.wave-btn').tap({ timeout: 6_000 }).catch(() => {})
    await photograph('wave-back')
    await home.page.locator('.wave-card .far-wave', { hasText: 'Heart' }).tap({ timeout: 3_000 }).catch(() => {})
    check('a wave from home is on the TV', await seen(tv.page, '.far-wave-what[src="/far/heart.svg"]', 'the heart'), 'there was none')
    await guest.page.locator('.far-wave:visible', { hasText: 'Laugh' }).first().tap({ timeout: 3_000 }).catch(() => {})
    check('a wave from far away is on the TV', await seen(tv.page, '.far-wave-what[src="/far/laugh.svg"]', 'the laugh'), 'there was none')
    await pause(400)
    await photograph('waves')
  }

  return { evening, come, welcome, greet, close: () => evening.close() }
}
