// To play with a guest's page on this computer alone: the real messenger and relay, and a family that's made up. Nothing
// here can reach a network. It's all on the loopback interface, and nothing is opened.
//
//   node games/try/far.mjs --game splash         prints the address of the guest's page, and plays until Ctrl-C
//     --game fake,splash    one after the other, again and again
//     --home 3              how many made-up people play at home
//     --delay 220           there and back, in ms, as from another ocean
//     --jitter 60           up to so much more each way, in the order it was sent
//     --knock 3             seconds until a guest is let in
//     --port 0
//     --messenger http://127.0.0.1:8787 --key-file FILE     through one that runs already (README.md). Then --delay does nothing
//
//   const practice = await startPractice({ ... })       the same for a test
//   practice.url, practice.house (test-far.mjs), practice.cut(ms), practice.close()

import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { loadContent } from '../content.mjs'
import { createRelay } from '../far/messenger/relay.mjs'
import { siteFiles } from '../far/site.mjs'
import { MODULES, openHouse } from '../test-far.mjs'
import { startMessenger } from './messenger.mjs'

export async function startPractice({
  games = ['splash'], home = 3, delay = 0, jitter = 0, knock = 0, port = 0, seed = 1, play = true, names = false, howToMs = 6_000, pauseMs = 8_000,
  messenger = null, houseKey = randomBytes(32).toString('base64url'), report = () => {},
} = {}) {
  let cutUntil = 0
  let closed = false

  // In the order it was sent, each a little late, as a real line does it.
  function lane(deliver) {
    const waiting = []
    let next = 0
    let timer = null
    function run() {
      timer = null
      while (waiting.length > 0 && waiting[0].at <= performance.now()) deliver(waiting.shift().what)
      if (waiting.length > 0 && !closed) timer = setTimeout(run, Math.max(0, waiting[0].at - performance.now()))
    }
    return what => {
      next = Math.max(next, cutUntil, performance.now() + delay / 2 + Math.random() * jitter)
      waiting.push({ at: next, what })
      timer ??= setTimeout(run, next - performance.now())
    }
  }

  let visitors = 0 // Everybody here has the same address, and isn't one person.
  const post = messenger ? { origin: messenger, hangUp() {}, close() {} } : await startMessenger({
    houseKey, port, lane, visitorOf: () => `visitor ${++visitors}`, site: siteFiles({ art: loadContent().art, modules: MODULES }),
  })
  const relay = createRelay({ messenger: post.origin, houseKey, report, tell: line => house.evening.receive(line) })

  let from = null // When the house's clock was at `atHome`.
  let atHome = 0
  const house = await openHouse({
    home, far: 0, seed, names, howToMs,
    async pace(time) {
      from ??= performance.now() - (time - atHome)
      const ahead = time - atHome - (performance.now() - from)
      if (ahead > 0) await new Promise(resolve => setTimeout(resolve, ahead))
      if (closed) throw new Error('closed')
    },
    onLine: text => relay.hear(JSON.parse(text)),
  })
  while (house.evening.state().link === null) await new Promise(resolve => setTimeout(resolve, 10))

  // Somebody opens the door a little after each knock.
  const knocks = new Map()
  const doorman = setInterval(() => {
    for (const { id } of house.evening.state().knocks) {
      if (!knocks.has(id)) knocks.set(id, performance.now() + knock * 1_000)
      else if (performance.now() >= knocks.get(id)) house.evening.letIn(id)
    }
  }, 50)

  // Real time, a step at a time. `until` says when it's enough.
  async function idle(until) {
    atHome = house.now()
    from = performance.now()
    while (!closed && !until()) {
      await new Promise(resolve => setTimeout(resolve, 30))
      house.wait(Math.max(1, Math.min(500, performance.now() - from - (house.now() - atHome))))
    }
  }

  async function evening() {
    const someone = () => house.evening.state().guests.some(({ playerId }) => playerId)
    for (let n = 0; !closed; n++) {
      await idle(someone)
      const until = performance.now() + (n === 0 ? pauseMs / 2 : pauseMs)
      await idle(() => performance.now() > until)
      if (closed || !someone()) continue
      const id = games[n % games.length]
      report(`Playing ${id}`)
      atHome = house.now()
      from = performance.now()
      await house.play(id)
    }
  }
  const playing = (play ? evening() : idle(() => false)).catch(error => { if (!closed) throw error })

  return {
    get url() { return house.evening.state().link },
    house,
    // Nothing gets through for so long. Then all of it comes, or with `hangUp` everybody has to come again.
    cut(ms, { hangUp = false } = {}) {
      cutUntil = performance.now() + ms
      if (hangUp) post.hangUp()
    },
    async close() {
      closed = true
      clearInterval(doorman)
      relay.houseGone()
      await post.close()
      await playing
    },
  }
}

if (import.meta.main ?? process.argv[1] === new URL(import.meta.url).pathname) {
  const { values } = parseArgs({
    options: Object.fromEntries(Object.entries({ game: 'splash', home: '3', delay: '220', jitter: '60', knock: '3', port: '0' })
      .map(([name, value]) => [name, { type: 'string', default: value }]).concat([['messenger', { type: 'string' }], ['key-file', { type: 'string' }]])),
  })
  if (values.messenger && new URL(values.messenger).hostname !== '127.0.0.1') throw new Error('Only one on this computer.')
  const practice = await startPractice({
    games: values.game.split(','), home: Number(values.home), delay: Number(values.delay), jitter: Number(values.jitter), knock: Number(values.knock),
    port: Number(values.port), report: text => console.log(text),
    ...(values.messenger ? { messenger: values.messenger, houseKey: readFileSync(values['key-file'], 'utf8').trim() } : {}),
  })
  console.log(`The guest's page, on this computer only:\n${practice.url}`)
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => practice.close().then(() => process.exit(0)))
}
