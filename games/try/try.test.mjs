// Forty seeded games for every number of players, for every game there is, in seconds and without a browser.
// And the harness itself: a check that never fails proves nothing, so each is shown something broken.

import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { connect } from 'node:net'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { MODULES_DIR, SAMPLES_DIR, loadModules } from '../modules.mjs'
import { startRelay } from './relay.mjs'
import { findSecret, mayKnow, watchSecrets } from './secrets.mjs'
import { loadGame, simulate } from './simulate.mjs'

const { modules } = await loadModules([MODULES_DIR, SAMPLES_DIR])
const ids = ['match', 'draw', ...modules.map(({ manifest }) => manifest.id)]

const play = (game, games = 40, players = [game.min, 5]) =>
  players.flatMap(n => simulate(game, { players: n, games }).problems.map(({ text }) => text)).join('; ')

for (const id of ids) {
  test(`${id}: 40 games for every number of players`, async () => {
    const game = await loadGame(id)
    for (let players = game.min; players <= 8; players++) {
      const { ended, problems } = simulate(game, { players, games: 40 })
      assert.deepEqual(problems, [], `${players} players`)
      assert.equal(ended, 40)
    }
  })
}

test('the same seed plays the same game', async () => {
  const game = await loadGame('sample-secret')
  assert.deepEqual(simulate(game, { players: 5, games: 10, seed: 30 }), simulate(game, { players: 5, games: 10, seed: 30 }))
})

// The sample game with one rule broken.
async function broken(change) {
  const game = await loadGame('sample-secret')
  const { rules } = game.module
  return { ...game, module: { ...game.module, rules: { ...rules, ...change(rules) } } }
}

test('a word on the TV, on a phone or in the wrong place is found', async () => {
  const word = state => state.words[state.round - 1]
  assert.match(play(await broken(({ tv }) => ({ tv: (state, more) => ({ ...tv(state, more), hint: word(state) }) }))), /the tv was sent whole/)
  assert.match(play(await broken(({ phone }) => ({ phone: (state, more) => ({ ...phone(state, more), hint: [...word(state)] }) }))), /a phone was sent spelled out/)
  assert.match(play(await broken(({ phone }) => ({ phone: (state, more) => ({ ...phone(state, more), knower: 1 }) }))), /a phone was sent the field "knower"/)
})

test('points that are given wrongly are found', async () => {
  const game = await broken(({ advance }) => ({
    advance(state, more) {
      const next = advance(state, more)
      const [first] = Object.keys(next.points ?? {})
      return first ? { ...next, points: { ...next.points, [first]: next.points[first] + 1 } } : next
    },
  }))
  assert.match(play(game), /points don't add up: this round should give/)
})

test('a game that never ends, gets stuck or throws is found', async () => {
  assert.match(play(await broken(() => ({ finished: () => null })), 2), /never ends|stuck/)
  assert.match(play(await broken(() => ({ deadline: () => null })), 10), /stuck/)
  assert.match(play(await broken(() => ({ act() { throw new Error('broken on purpose') } })), 2), /broken on purpose/)
})

test('a button that is refused and a game that is too long are found', async () => {
  assert.match(play(await broken(() => ({ act: () => ({ refuse: 'not-now' }) })), 2), /"write" was refused with "not-now"/)
  const game = await loadGame('sample-secret')
  assert.match(play({ ...game, bot: { ...game.bot, length: [1, 5] } }), /only 0 of 100 games took 1 to 5 s/)
})

test('a secret is found whole, in pieces, packed up and before its round', () => {
  const secret = { text: 'coconut crab', knows: ['p2'] }
  const found = (sent, earlier) => findSecret(secret, sent, earlier)
  assert.equal(found('{"clue":"it walks sideways","n":3}'), null)
  assert.equal(found('{"clue":"crabby"}'), null)
  assert.match(found('{"w":"Coconut Crab"}'), /whole/)
  assert.match(found('/art/crab.svg'), /piece "crab"/)
  assert.match(found(`{"w":"${Buffer.from('coconut crab').toString('base64')}"}`), /base64/)
  assert.match(found('{"a":"coc","b":"onu","c":"t cr","d":"ab"}'), /in parts/)
  assert.match(found('{}', '["coconut crab"]'), /before the round/)
  assert.match(findSecret({ field: 'by' }, '{"by":"p1"}'), /field "by"/)
  assert.equal(mayKnow(secret, 'p2'), true)
  assert.equal(mayKnow(secret, 'tv'), false)

  let sent = 0
  const watch = watchSecrets(state => state.secrets, () => sent)
  watch.see({ secrets: [secret] })
  sent = 5
  watch.see({ secrets: [secret] })
  watch.see({ secrets: [] })
  sent = 9
  watch.see(null)
  assert.deepEqual(watch.done, [{ secret, from: 0, to: 5 }])
})

test('a relay is one phone\'s own line: late, cut, back, and not read', async t => {
  const seen = []
  const server = createServer((req, res) => {
    seen.push(req.socket.remoteAddress)
    if (req.url === '/stream') res.write('first')
    else res.end('hello')
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  const relay = await startRelay({ name: 'Lion', address: '127.0.0.11', to: server.address().port })
  t.after(async () => {
    await relay.close()
    server.closeAllConnections()
    await new Promise(done => server.close(done))
  })

  // A browser's way through a proxy. Resolves to what came back within a time.
  const get = (path, ms = 2_000) => new Promise(done => {
    const socket = connect(new URL(relay.url).port, '127.0.0.1')
    let text = ''
    const end = () => { clearTimeout(timer); socket.destroy(); done(text.split('\r\n\r\n').slice(2).join('')) }
    const timer = setTimeout(end, ms)
    socket.on('error', end).on('close', end)
    socket.on('data', chunk => {
      if (text === '') socket.write(`GET ${path} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`)
      text += chunk
    })
    socket.write('CONNECT x:1 HTTP/1.1\r\nHost: x:1\r\n\r\n')
  })

  assert.match(await get('/'), /hello/)
  assert.deepEqual(seen, ['127.0.0.11'])
  assert.match(relay.sent().toString(), /hello/)
  assert.equal(relay.chunks[0].path, '/')

  relay.set({ delayMs: 60 })
  const since = performance.now()
  assert.match(await get('/'), /hello/)
  assert.ok(performance.now() - since >= 110, 'there and back')
  relay.set({ delayMs: 0 })

  relay.cut()
  assert.equal(await get('/', 300), '')
  relay.mend()
  assert.match(await get('/'), /hello/)

  relay.stopReading()
  assert.equal(await get('/stream', 300), '')
  assert.match(await get('/'), /hello/, 'everything else still gets through')
  relay.readAgain()
  assert.match(await get('/stream', 300), /first/)
})

test('a bot can be imported alone and does nothing', () => {
  const files = [...ids.map(id => join(MODULES_DIR, id, 'bot.test.mjs')), ...ids.map(id => join(SAMPLES_DIR, id, 'bot.test.mjs')),
    ...ids.map(id => fileURLToPath(new URL(`./bots/${id}.mjs`, import.meta.url)))].filter(existsSync)
  assert.ok(files.length >= 3)
  for (const file of files) {
    const script = `await import(${JSON.stringify(pathToFileURL(file).href)}); console.log(process.getActiveResourcesInfo().filter(name => !/Pipe|TTY/.test(name)).length)`
    assert.equal(execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 20_000 }).trim(), '0', file)
  }
})

test('without Playwright there is a clear message', () => {
  const { status, stderr } = spawnSync(process.execPath, [fileURLToPath(new URL('./play.mjs', import.meta.url)), 'sample-secret'],
    { encoding: 'utf8', timeout: 30_000, env: { ...process.env, HOME: '/nowhere', HAFA_PLAYWRIGHT: '' } })
  assert.equal(status, 1)
  assert.match(stderr, /^Playwright isn't on this computer/)
})
