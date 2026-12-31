// The harness itself. A check that never fails proves nothing, so each is shown something broken. The games are
// played in each.test.mjs.

import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { MODULES_DIR, SAMPLES_DIR, loadModules } from '../modules.mjs'
import { anyAction, makePerson, stepOf } from './bots.mjs'
import { isBadAnswer, whatAndWhere } from './browsers.mjs'
import { joinBranches } from './join.mjs'
import { startRelay } from './relay.mjs'
import { countRefusals, thumbOnPad, wrongPoints } from './party.mjs'
import { samplePhotos } from './photos.mjs'
import { findInFile, findPiece, findSecret, frameLines, mayKnow, quote, readBytes, readView, takeOutFiles, watchSecrets } from './secrets.mjs'
import { loadGame, simulate, simulateOne } from './simulate.mjs'
import { readyToStop } from './server.mjs'
import { TROUBLES } from './trouble.mjs'

const { modules } = await loadModules([MODULES_DIR, SAMPLES_DIR])
const ids = ['match', 'draw', ...modules.map(({ manifest }) => manifest.id)]

const play = (game, games = 40, players = [game.min, 5]) =>
  players.flatMap(n => simulate(game, { players: n, games }).problems.map(({ text }) => text)).join('; ')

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

// Each of these gives the scores and the rules the same points, so only the bot's own count can tell.
test('points given in the last step, or in the middle of a round, are found', async () => {
  const last = await broken(({ advance }) => ({
    advance(state, more) {
      const next = advance(state, more)
      return next.state.step === 'over' ? { ...next, points: { [more.seats[0].id]: 5 } } : next
    },
  }))
  assert.match(play(last, 10), /nobody should get any now, and the scores changed by {"p\d":5}/)
  const middle = await broken(({ act }) => ({
    act(state, more) {
      const next = act(state, more)
      return next.refuse || next.window ? next : { ...next, points: { [more.player.id]: 1 } }
    },
  }))
  middle.bot = { ...middle.bot, secrets: undefined }
  assert.match(play(middle, 10), /nobody should get any now/)
  // A bot that can't work them out says undefined, and that's no fault.
  middle.bot.points = () => undefined
  assert.equal(play(middle, 10), '')
})

test('what only the one who pressed gets to hear is searched too', async () => {
  const told = await broken(({ act }) => ({
    act(state, more) {
      const next = act(state, more)
      return next.reply ? { ...next, reply: { ...next.reply, hint: state.words[state.round - 1] } } : next
    },
  }))
  assert.match(play(told, 10), /a phone was sent whole/)
})

test('somebody who is taken out and a crown who skips are tried', async () => {
  const taken = await broken(({ seat }) => ({
    seat(state, more) {
      if (more.change === 'removed') throw new Error('broken by somebody taken out')
      return seat(state, more)
    },
  }))
  assert.match(play(taken), /broken by somebody taken out/)
  const skips = await broken(({ skip }) => ({
    skip(state, more) {
      // The room asks whether it could with a random that is always 0.
      if (more.by === 'crown' && more.random() !== 0) throw new Error('broken by the crown')
      return skip(state, more)
    },
  }))
  assert.match(play(skips), /broken by the crown/)
})

test('without a bot the crown presses what only the crown may, and nobody waits for a button that is not there', () => {
  const person = makePerson('normal', () => 0.5)
  assert.deepEqual(anyAction({ next: { from: 'crown', fields: {} } }, person, true), ['next', {}])
  assert.equal(anyAction({ next: { from: 'crown', fields: {} } }, person, false), null)
  assert.equal(anyAction({}, person, true), null)
})

test('what a guest from far away gets over their line is searched like what a phone gets', () => {
  const sent = frame => readBytes(frameLines(JSON.stringify(frame)))
  const secret = { text: 'coconut' }
  const view = { status: 'playing', stageNumber: 3, players: [{ id: 'p1', name: 'Bo' }] }
  assert.equal(findSecret(secret, sent({ me: { ...view, panel: { step: 'guess' } } })), null)
  for (const frame of [
    { me: { ...view, panel: { hint: 'coconut' } } }, { screen: { ...view, panel: { hint: 'coconut' } } },
    { note: { r: 3, n: 'coconut' } }, { did: { n: 1, ok: true, reply: { hint: 'coconut' } } },
  ]) assert.notEqual(findSecret(secret, sent(frame)), null, JSON.stringify(frame))
  assert.notEqual(findSecret({ field: 'answerIndex' }, sent({ me: { ...view, panel: { answerIndex: 2 } } })), null)
  // They have the TV's picture too, so they may know what it may.
  assert.deepEqual([mayKnow({ tv: true }, 'p1'), mayKnow({ tv: true }, 'p1', true), mayKnow({ knows: ['p2'] }, 'p1', true)], [false, true, false])
})

test('a secret in the first picture of a live round is found', { skip: !ids.includes('dots') && 'no live games here yet' }, async () => {
  const game = await loadGame('dots')
  const { rules } = game.module
  const tells = { ...rules, scene: world => ({ ...rules.scene(world), ...(world.step === 0 ? { hint: 'coconut' } : {}) }) }
  const bot = { ...game.bot, secrets: state => (state.step === 'play' ? [{ text: 'coconut' }] : []) }
  assert.match(play({ ...game, bot, module: { ...game.module, rules: tells } }, 2), /the TV was sent whole.* in a frame/)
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
  // One or two out of a few games are chance, and half of them are a fault.
  const lengths = simulate(game, { players: 5, games: 400 }).seconds
  const few = band => play({ ...game, bot: { ...game.bot, length: band } }, 40, [5])
  assert.equal(few([lengths.short - 1, lengths.long + 1]), '')
  assert.match(few([lengths.half, lengths.long + 1]), /games took/)
})

// The room talks around every game: a list of games with titles, somebody who is "playing".
test('what the room says itself gives nothing away, and what the game says does', () => {
  const view = panel => ({ viewer: 'tv', status: 'playing', title: 'Canoe Race', players: [{ id: 'p1' }], panel })
  const says = (secret, panel) => findSecret(secret, readView(view(panel)))
  assert.equal(says({ field: 'title' }, { question: 'Who?' }), null)
  assert.match(says({ field: 'title' }, { title: 'Early Bird' }), /the field "title"/)
  assert.equal(says({ text: 'canoe' }, {}), null)
  assert.match(says({ text: 'canoe' }, { word: 'canoe' }), /whole/)
  assert.match(says({ text: 'canoe race' }, {}), /whole/) // A whole phrase counts everywhere.
  const control = { v: 2, chosen: 'canoe', room: { status: 'playing', players: [{ id: 'p1' }] }, games: [{ id: 'canoe', title: 'Canoe Race' }] }
  assert.equal(findSecret({ field: 'title' }, readView(control)), null)
  assert.equal(findSecret({ text: 'canoe' }, readView(control)), null)
  // Whatever the room doesn't say itself is the game's, wherever it stands: a game without a panel, the control
  // page, somebody's place in the list, a frame.
  const old = { viewer: 'tv', status: 'playing', code: 'ABCD', title: 'Draw and Guess', players: [{ id: 'p1', name: 'Crab' }] }
  assert.equal(findSecret({ text: 'crab' }, readView(old)), null)
  for (const leak of [{ word: 'crab' }, { players: [{ id: 'p1', word: 'crab' }] }, { drawing: { of: ['crab'] } }]) {
    assert.match(findSecret({ text: 'crab' }, readView({ ...old, ...leak })), /whole/)
  }
  assert.match(findSecret({ field: 'answerIndex' }, readView({ ...old, answerIndex: 2 })), /answerIndex/)
  for (const leak of [{ knower: 'p2' }, { room: { status: 'playing', knower: 'p2' } }, { room: { players: [{ id: 'p1', knower: true }] } }]) {
    assert.match(findSecret({ field: 'knower' }, readView({ ...control, ...leak })), /knower/)
  }
  assert.match(findSecret({ text: 'crab' }, readView({ s: { code: 'x', word: 'crab' } })), /whole/)
  // The same as bytes, with the lines around them. A chunk's length is no word, and a broken message still counts.
  const wire = (message, length) => `${length}\r\nevent: state\ndata: ${message}\n\n\r\n`
  assert.equal(findSecret({ text: 'dad' }, readBytes(wire(JSON.stringify(view({})), 'dad'))), null)
  assert.match(findSecret({ text: 'dad' }, readBytes(wire(JSON.stringify(view({ word: 'dad' })), 'dad'))), /whole/)
  assert.match(findSecret({ text: 'dad' }, readBytes('data: {"word":"dad", cut off')), /whole/)
})

// What a game does by accident: an address, no spaces, capitals, letters in a list.
test('a secret is found the way a game might really send it', () => {
  const found = (text, panel) => findSecret({ text }, readView({ viewer: 'tv', status: 'playing', panel }))
  for (const src of ['/x/coconut%20crab.svg', '/x/coconut-crab.svg', '/x/CoconutCrab', '/x/coconut_crab']) assert.equal(found('coconut crab', { src }), 'whole', src)
  assert.equal(found('piña', { src: 'pi%C3%B1a' }), 'whole')
  assert.equal(found('mango', { word: 'MANGO' }), 'whole')
  assert.equal(found('mango', { word: Buffer.from('mango').toString('base64') }), 'as base64')
  assert.equal(found('mango', { letters: [...'MANGO'] }), 'spelled out letter by letter')
  assert.equal(found('crab', { letters: [...'crab'].map(letter => ({ letter })) }), 'spelled out letter by letter')
  assert.equal(found('crab', { a: 'cr', b: 'ab' }), null) // Ordinary parts of ordinary words.
  assert.equal(found('mango', { letters: [...'man'] }), null)
  const answers = ['mango', 'shark', 'whale', 'tiger', 'zebra']
  const script = have => findInFile(answers, '/games/mine/phone.js', Buffer.from(`const WORDS = ${JSON.stringify(have)}`)).found
  assert.deepEqual(script(answers.slice(0, 4)), answers.slice(0, 4))
  assert.deepEqual(script(answers.slice(0, 2)), [])
})

// Points in the same step as the next word are for the word before it.
test('scores that change while the secret stays are found', async () => {
  const early = await broken(({ act }) => ({
    act(state, more) {
      const next = act(state, more)
      return next.refuse || next.window ? next : { ...next, points: { [more.player.id]: 1 } }
    },
  }))
  assert.match(play(early, 10), /the scores changed before the reveal/)
})

test('a thumb lands on the pad and goes as far as the page asks for', () => {
  const box = { x: 20, y: 500, width: 300, height: 100 }
  const { FEELS, NORMAL, pushOf } = globalThis.HafaInput
  const across = ([x]) => ((x - box.x) / box.width * 2 - 1) * FEELS[NORMAL].wide // As games/live/phone.js reads it.
  for (const x of [-1, -0.4, 0, 0.7, 1, 3]) {
    const [first, to] = thumbOnPad(box, { x }, true)
    assert.ok(first[0] > box.x && first[0] < box.x + box.width && first[1] > box.y && first[1] < box.y + box.height)
    assert.ok(Math.abs(across(to) - Math.max(-1, Math.min(1, x))) < 0.01)
  }
  for (const [x, y] of [[0.6, -0.8], [-0.3, 0], [0, 0]]) {
    const [from, to] = thumbOnPad(box, { x, y }, false)
    assert.deepEqual(from, [170, 550])
    assert.ok(Math.abs(pushOf(Math.hypot(to[0] - 170, to[1] - 550), FEELS[NORMAL]) - Math.hypot(x, y)) < 1e-9)
  }
})

// Who's Most Likely To gives nobody a point and says so with null, while the room counts 0 for everybody.
test('a game without points shows null for someone with 0, and that is right', async () => {
  const game = await loadGame('sample-secret')
  const none = result => ({ ...result, points: undefined })
  const { rules, manifest } = game.module
  const calls = Object.fromEntries(['act', 'advance', 'seat'].map(name => [name, (...all) => none(rules[name](...all))]))
  const likely = points => ({
    ...game,
    bot: { ...game.bot, points: state => (state.step === 'show' ? {} : null) },
    module: { ...game.module, manifest: { ...manifest, points }, rules: { ...rules, ...calls } },
  })
  for (const players of [3, 8]) {
    const { ended, problems } = simulate(likely(false), { players, games: 40 })
    assert.deepEqual(problems, [])
    assert.equal(ended, 40)
  }
})

test('a second game of the evening, an early end and a game without points are played too', async () => {
  // Breaks when it's told what the game before used up.
  const again = await broken(({ start }) => ({
    start(more) {
      if (more.used.length > 0) throw new Error('broken by what was used')
      return start(more)
    },
  }))
  assert.match(play(again, 10), /broken by what was used/)
  const early = await broken(({ finished }) => ({
    finished(state, more) {
      if (more.early) throw new Error('broken by an early end')
      return finished(state, more)
    },
  }))
  assert.match(play(early), /broken by an early end/)

  const game = await loadGame('sample-secret')
  const { points, ...bot } = game.bot
  const strip = ({ points: _, ...result }) => result
  const { rules, manifest } = game.module
  const without = {
    ...game, bot,
    module: { ...game.module, manifest: { ...manifest, points: false }, rules: { ...rules, act: (...all) => strip(rules.act(...all)), advance: (...all) => strip(rules.advance(...all)), seat: (...all) => strip(rules.seat(...all)) } },
  }
  assert.equal(play(without, 20), '')
  assert.deepEqual(simulateOne(without, { players: 4, seed: 10 }).winners, [])
})

test("a game's own pace counts, and without one nothing changes", async () => {
  const game = await loadGame('sample-secret')
  const half = pace => simulate({ ...game, bot: { ...game.bot, length: undefined, pace } }, { players: 5, games: 20 }).seconds.half
  assert.equal(half({ nothing: [40, 50] }), half(undefined))
  assert.ok(half({ write: [12, 15], vote: [12, 15] }) >= half(undefined) + 20)

  const always = value => () => value
  assert.equal(makePerson('normal', always(0.5)).paceMs({ write: [4, 12] }, 'write'), 8_000)
  assert.equal(makePerson('slow', always(0.5)).paceMs({ write: [4, 12] }, 'write'), 12_000)
  assert.equal(makePerson('slow', always(0.5)).paceMs({ write: [4, 12] }, 'vote'), makePerson('slow', always(0.5)).thinkMs())
  assert.equal(stepOf({ look: view => view.phase }, { phase: 'clue', step: 'x' }), 'clue')
  assert.equal(stepOf({}, { step: 'write' }), 'write')
})

test('a secret is found whole, in pieces and packed up', () => {
  const secret = { text: 'coconut crab', knows: ['p2'] }
  const found = sent => findSecret(secret, readBytes(sent))
  assert.equal(found('{"clue":"it walks sideways","n":3}'), null)
  assert.equal(found('{"clue":"crabby"}'), null)
  assert.match(found('{"w":"Coconut Crab"}'), /whole/)
  assert.match(found('{"art":"/art/crab.svg"}'), /piece "crab" as a picture's name/)
  assert.equal(found('{"question":"What walks up a tree at night? A crab does."}'), null)
  assert.equal(findPiece(secret, readBytes('{"question":"What walks up a tree at night? A crab does."}')), 'the piece "crab"')
  assert.equal(found('{"first":"crab","then":"a coconut"}'), 'in pieces')
  const longer = readBytes('{"before":"A robot learning to hula"}')
  assert.equal(findSecret({ text: 'A robot' }, longer, ['A robot', 'A robot learning to hula']), null)
  assert.match(findSecret({ text: 'A robot' }, longer, ['A robot']), /whole/)
  assert.match(findSecret({ text: 'A robot learning to hula' }, longer, ['A robot', 'A robot learning to hula']), /whole/)
  assert.match(found(`{"w":"${Buffer.from('coconut crab').toString('base64')}"}`), /base64/)
  assert.match(found('{"a":"coc","b":"onu","c":"t cr","d":"ab"}'), /in parts/)
  assert.match(findSecret({ field: 'by' }, readBytes('{"by":"p1"}')), /field "by"/)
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

test('a phrase of ordinary words may count only as a whole', () => {
  const text = 'Brushing your teeth'
  const loose = { text }
  const strict = { text, wholeOnly: true }
  const apart = readBytes('{"hint":"Show your teeth","last":"Brushing the dog"}')
  assert.equal(findSecret(loose, apart), 'in pieces')
  assert.equal(findSecret(strict, apart), null)
  const drawing = readBytes('{"art":"/art/teeth.svg"}')
  assert.match(findSecret(loose, drawing), /picture's name/)
  assert.equal(findSecret(strict, drawing), null)
  assert.match(findPiece(loose, apart), /the piece/)
  assert.match(quote({ text: 'dog' }, readBytes('{"stageNumber":4,"panel":{"last":"the dog"}}')), /^stage 4: .*the dog/)
  assert.equal(findPiece(strict, apart), null)

  assert.equal(findSecret(strict, readBytes('{"word":"brushing your teeth"}')), 'whole')
  assert.equal(findSecret(strict, readBytes(JSON.stringify({ word: Buffer.from(text).toString('base64') }))), 'as base64')
  assert.equal(findSecret(strict, readBytes('{"a":"Brushing","b":"your","c":"teeth"}')), 'spelled out in parts')
})

// What a relay keeps of one answer, in pieces of `size` bytes.
function answer(path, body, { size = 1e6, cut = Infinity, chunked = false } = {}) {
  const request = {}
  const halves = [body.slice(0, 11), body.slice(11)].map(half => `${half.length.toString(16)}\r\n${half}\r\n`).join('')
  const bytes = Buffer.from(chunked
    ? `HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n${halves}0\r\n\r\n`
    : `HTTP/1.1 200 OK\r\nContent-Length: ${body.length}\r\n\r\n${body}`).subarray(0, cut)
  return Array.from({ length: Math.ceil(bytes.length / size) }, (_, i) => ({ path, request, bytes: bytes.subarray(i * size, (i + 1) * size) }))
}
const leftOver = ({ rest }, chunks) => chunks.map(chunk => (rest.get(chunk) ?? chunk.bytes).toString()).join('')

test("a game's own files are looked at once by themselves, not with the messages of a round", () => {
  const path = '/games/mine/phone.js'
  const script = "const map = ['crab', 'mango', 'dog']; const by = { by: 1 }"
  const known = new Map([[path, Buffer.from(script)]])
  const view = answer('/api/stream', '{"clue":"wet"}')

  // Loaded again in the middle of a round, whole, in pieces or cut off: nothing of it is left to search.
  for (const how of [{}, { size: 7 }, { size: 20, cut: 90 }, { chunked: true }, { chunked: true, size: 7 }, { chunked: true, size: 20, cut: 90 }]) {
    const sent = [...answer(path, script, how), ...view]
    const out = takeOutFiles(sent, known)
    assert.equal(findSecret({ text: 'coconut crab' }, readBytes(leftOver(out, sent))), null)
    assert.match(leftOver(out, sent), /wet/)
    assert.deepEqual([...out.files.keys()], [path])
  }
  assert.deepEqual(findInFile(['mango', 'tiger'], path, known.get(path)), { found: [], words: ['mango'] })

  assert.deepEqual(findInFile(['A ghost', 'tiger'], path, Buffer.from("'You’re a ghost!'")), { found: [], words: ['A ghost'] }, 'one word with an article is one word')

  // A script that has the answers in it is still caught, whoever loads it and whenever.
  const caught = (texts, body) => findInFile(texts, path, Buffer.from(body)).found
  assert.deepEqual(caught(['coconut crab', 'zebra'], '// the coconut crab'), ['coconut crab'])
  assert.deepEqual(caught(['tiger', 'mango'], `x('${Buffer.from('tiger lily').toString('base64')}')`), [])
  assert.deepEqual(caught(['tigerlily', 'mango'], `x('${Buffer.from('tigerlily').toString('base64')}')`), ['tigerlily'])
  assert.deepEqual(caught(['tiger', 'mango'], "const WORDS = ['mango', 'pig', 'tiger']"), ['tiger', 'mango'])
  assert.deepEqual(findInFile(['crab', 'dog'], '/art/list.json', Buffer.from('["crab","dog"]')).found, [])

  // A file that isn't what the game has, or not what the others got, is searched like any message.
  const changed = answer(path, `${script}; const word = 'tiger'`)
  assert.match(findSecret({ text: 'tiger' }, readBytes(leftOver(takeOutFiles(changed, known), changed))), /whole/)
  const twice = [...answer('/app.js', 'let a = 1'), ...answer('/app.js', "let a = 'tiger'")]
  assert.match(findSecret({ text: 'tiger' }, readBytes(leftOver(takeOutFiles(twice), twice))), /whole/)
})

test('a latecomer may wait four minutes for the next word, and no longer', async t => {
  const wait = async letInAfterMs => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000 })
    const checks = []
    let played = false
    const phone = {
      id: 'p6', name: 'Frog', showing: async () => 'panel', text: async () => "You're in next",
      page: { evaluate: async () => ({ stage: 5, waiting: false }) },
    }
    let over = false
    const run = TROUBLES.latecomer.run({
      room: { getState: () => ({ stageNumber: 5 }) }, didSince: () => played, isOn: () => !over, say() {},
      check: (name, pass, detail = '') => checks.push({ name, pass, detail }),
      join: async () => phone,
    }).then(() => { over = true })
    for (let ms = 0; !over; ms += 40) {
      if (ms === letInAfterMs) played = true
      await new Promise(setImmediate)
      t.mock.timers.tick(40)
    }
    t.mock.timers.reset()
    return checks.find(({ name }) => name === 'the latecomer gets to play')
  }
  assert.equal((await wait(236_000)).pass, true)
  const never = await wait(250_000)
  assert.equal(never.pass, false)
  assert.match(never.detail, /nothing for 240 s/)
})

// A made-up game under one of the troubles: three phones and a TV that do what the test says. `tick(ms, world)`
// runs every 40 ms of its own time. Returns the checks by name.
async function troubled(t, name, { players = 3, tick = () => {}, more: { games, stop, ...more } = {}, tv = null } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  const world = { stage: 2, on: true, scores: {}, commands: [], turn: true, press: async () => {} }
  const relay = { cut() {}, mend() {}, set() {}, stopReading() {}, readAgain() { world.readAgainAt = Date.now() } }
  const pageOf = () => ({
    url: () => 'http://x/#1', reload: async () => {}, close: async () => {},
    // Whatever the page is asked, it says that all is well, and that the old tab controls nothing.
    evaluate: async (f, args) => (Array.isArray(args) ? args[0] ? [409, 409] : [200, 200]
      : /connection/.test(f) ? '{"connection":"c"}' : /getAttribute/.test(f) ? 'replaced'
        : /timeOrigin/.test(f) ? tv.clock() : { stage: world.stage, waiting: false }),
  })
  const phones = Array.from({ length: players }, (_, i) => {
    const id = `p${i + 1}`
    return {
      id, name: id, token: id, relay, resting: true, page: pageOf(), open: async () => pageOf(),
      showing: async () => (world.removed === id ? 'removed' : 'panel'), text: async () => '',
      seat: () => ({ id, score: world.scores[id] ?? 0, tokenHash: id }),
    }
  })
  const checks = []
  const stages = [{ stage: 1, label: 'play' }, { stage: 2, label: 'play' }]
  const action = { action: 'pick', fields: { n: 1 }, command: {} }
  let done = false
  const run = TROUBLES[name].run({
    phones, stages, say() {}, isLive: false, hasPoints: true, film: null, commands: world.commands,
    room: { getState: () => ({ stageNumber: world.stage, players: phones.map(phone => phone.seat()), games, game: { kind: 'g' } }) },
    server: { readyToStop: async ms => () => stop(ms, world), hub: { dispatch: ({ targetPlayerId }) => { world.removed = targetPlayerId; return { ok: true } } } },
    tv: { name: 'TV', relay, page: pageOf(), showing: async () => 'panel', log: async () => tv.log(world) },
    isOn: () => world.on, progress: () => world.stage * 1e6, didSince: () => world.on,
    turnOf: phone => (world.on && world.turn ? { stage: world.stage, ...action, press: () => world.press(phone) } : null),
    check: (what, pass, detail = '') => checks.push([what, Boolean(pass), detail]),
    ...more,
  }).catch(error => checks.push(['it ran', false, error.message])).then(() => { done = true })
  for (let ms = 0; !done && ms < 900_000; ms += 40) {
    const was = world.stage
    tick(ms, world)
    if (world.stage !== was) stages.push({ stage: world.stage, label: 'play' })
    await new Promise(setImmediate)
    t.mock.timers.tick(40)
  }
  await run
  t.mock.timers.reset()
  const failed = checks.filter(([, pass]) => !pass).map(([what, , detail]) => `${what}: ${detail}`).join('; ')
  return { checks, failed }
}
const everyTenSeconds = (ms, world) => { if (ms % 10_000 === 0) world.stage++ }
const until = end => (ms, world) => { everyTenSeconds(ms, world); if (ms >= end) world.on = false }

test('a game that is over before a trouble was tried has not passed it', async t => {
  assert.match((await troubled(t, 'lock', { tick: until(15_000) })).failed, /p2 can play on: the game was over/)
  assert.equal((await troubled(t, 'lock', { tick: everyTenSeconds })).failed, '')

  // Nobody ever has points to lose.
  const reload = await troubled(t, 'reload', { tick: until(60_000) })
  assert.match(reload.failed, /a reload with points: the game was over/)
  assert.equal((await troubled(t, 'reload', { tick: until(60_000), more: { hasPoints: false } })).failed, '')
  const scores = (ms, world) => { everyTenSeconds(ms, world); world.scores = { p3: 2 } }
  assert.equal((await troubled(t, 'reload', { tick: scores })).failed, '')

  // With four, the second one is taken out too. The game ends while they wait for a turn.
  const leaver = await troubled(t, 'leaver', { players: 4, tick(ms, world) { until(30_000)(ms, world); if (world.stage > 3) world.turn = false } })
  assert.match(leaver.failed, /taken out is told so: the game was over/)
  assert.equal((await troubled(t, 'leaver', { players: 4, tick: everyTenSeconds })).failed, '')
})

test('a race of one stage goes on as long as its picture does', async t => {
  let steps = 0
  const race = goes => troubled(t, 'leaver', { tick: () => { steps += goes ? 1 : 0 }, more: { isLive: true, progress: () => 2e6 + steps } })
  assert.equal((await race(true)).failed, '')
  assert.match((await race(false)).failed, /still at stage 2/)
})

test('a tap under a second tab must have counted once, and one that came too late is tried again', async t => {
  const second = press => troubled(t, 'second-tab', { tick(ms, world) { world.press = phone => press(world, phone); if (ms % 9_000 === 0) world.stage++ } })
  const taken = (world, { id }) => world.commands.push({ who: id, stage: world.stage, action: 'pick', fields: { n: 1 }, changed: true })
  assert.equal((await second(async (world, phone) => { taken(world, phone) })).failed, '')
  assert.match((await second(async (world, phone) => { taken(world, phone); taken(world, phone) })).failed, /counted 2 times/)
  assert.match((await second(async () => {})).failed, /counted 0 times/)
  // The stage moves on under every tap: nothing was tried, so nothing was passed.
  assert.match((await second(async world => { world.stage++ })).failed, /had gone on 6 times/)
  let n = 0
  assert.equal((await second(async (world, phone) => { if (n++ % 2 === 0) world.stage++; else taken(world, phone) })).failed, '')
})

test('a TV that shows an old stage after it was stuck is found, whatever its clock says', async t => {
  // The page's clock is five minutes behind. After reading again it shows stage 3 for `ms`, and then the newest.
  const stuck = oldMs => {
    const clock = () => Date.now() - 300_000
    return troubled(t, 'tv-stops-reading', {
      tick: everyTenSeconds,
      tv: { clock, log: async ({ readAgainAt, stage }) => ({
        drawn: [],
        painted: [{ at: 1, stage: 2 }, { at: readAgainAt - 299_950, stage: 3 }, ...(oldMs === null ? [] : [{ at: readAgainAt - 299_950 + oldMs, stage }])],
      }) },
    })
  }
  assert.equal((await stuck(100)).failed, '')
  assert.match((await stuck(2_000)).failed, /for 2000 ms it showed stage 3/)
  assert.match((await stuck(null)).failed, /never drew stage/)

  // A live round: what the TV draws counts, not what comes in.
  const live = drawnAfter => troubled(t, 'tv-stops-reading', {
    more: { isLive: true },
    tv: { clock: () => Date.now(), log: async ({ readAgainAt }) => ({
      painted: [{ at: 1, stage: 2 }],
      drawn: [{ at: readAgainAt - 40_000, stage: 2, step: 100 }, ...drawnAfter.map(([ms, step]) => ({ at: readAgainAt + ms, stage: 2, step }))],
    }) },
  })
  assert.equal((await live([[300, 110], [350, 1_300], [400, 1_301]])).failed, '')
  assert.match((await live([[300, 110], [900, 1_300]])).failed, /for 600 ms it drew step 110/)
  assert.match((await live([])).failed, /the last one was step 100/)
  assert.match((await live([[300, 1_300], [350, 110]])).failed, /older frame/)
})

test('the whole process stands still and is woken again', async () => {
  const stop = await readyToStop(300)
  const took = stop()
  assert.ok(took >= 290, `it stood still for ${took} ms`)
})

test('a server that stands still must go on where it was, for everybody', async t => {
  // A round of 30 steps a second with everybody's thumb down. `after(world)` is what the server does wrong after a stop.
  const still = async after => {
    const drawn = []
    const live = { step: world => world }
    const games = new Map([['g', { live }]])
    const inputs = { p1: { held: true }, p2: { held: true }, p3: { held: true } }
    let step = 0
    let jump = 1
    const result = await troubled(t, 'standstill', {
      tick(ms, world) {
        if (!world.on || world.broken) return
        games.get('g').live.step({}, world.letGo > Date.now() ? {} : inputs)
        if (world.ending) world.on = false
        step += jump
        jump = 1
        drawn.push({ at: Date.now(), stage: world.stage, step })
        world.jump = steps => { jump = steps }
      },
      tv: { log: async () => ({ drawn, painted: [] }) },
      more: { isLive: true, games, stop: (ms, world) => { t.mock.timers.setTime(Date.now() + ms); after?.(world); return ms } },
    })
    assert.equal(games.get('g').live, live)
    return result.failed
  }
  assert.equal(await still(), '')
  assert.match(await still(world => { world.ending = true }), /goes on after 0.6 s within a step/)
  assert.match(await still(world => { world.broken = true }), /nothing moved for 10 s/)
  assert.match(await still(world => { world.jump(150) }), /jumped 150 steps/)
  assert.match(await still(world => { world.letGo = Date.now() + 4_000 }), /p1, p2, p3 had to let go first/)
})

test('points in the middle of a round, a button that is always refused and a missing file are found', () => {
  const state = (stageNumber, score, step) => ({ stageNumber, players: [{ id: 'p1', score }], game: { state: { step } } })
  const bot = { points: ({ step }) => (step === 'show' ? { p1: 2 } : null) }
  assert.deepEqual(wrongPoints(bot, state(1, 0, 'vote'), state(2, 2, 'show')), [])
  assert.deepEqual(wrongPoints(bot, state(1, 0, 'vote'), state(1, 0, 'vote')), [])
  assert.match(wrongPoints(bot, state(1, 0, 'vote'), state(1, 1, 'vote'))[0], /p1 should get 0 and got 1/)
  assert.match(wrongPoints(bot, state(1, 0, 'vote'), state(2, 0, 'show'))[0], /p1 should get 2 and got 0/)
  assert.deepEqual(wrongPoints({ points: () => undefined }, state(1, 0, 'vote'), state(2, 5, 'show')), [])

  const refused = [{ ok: false, code: 'bad-choice' }]
  const stuck = countRefusals()
  assert.deepEqual([1, 2, 3].map(() => stuck.after(7, 'pick', refused)), [null, null, 'it was refused: bad-choice'])
  assert.equal(stuck.now(7, 'pick'), true)
  assert.equal(stuck.now(8, 'pick'), false)
  const fine = countRefusals()
  assert.deepEqual([refused, refused, [{ ok: true }], refused].map(answers => fine.after(7, 'pick', answers)), [null, null, null, null])
  assert.deepEqual([1, 2, 3].map(() => countRefusals().after(7, 'pick', [])), [null, null, null])

  const bad = (method, status, path = '/x.js') => isBadAnswer(method, status, `http://tv${path}`)
  assert.deepEqual([bad('GET', 404), bad('GET', 500), bad('POST', 500), bad('POST', 400), bad('POST', 404)], [true, true, true, true, true])
  assert.deepEqual([bad('GET', 200), bad('GET', 404, '/favicon.ico'), bad('GET', 404, '/camera'), bad('POST', 409)], [false, false, false, false])
  assert.deepEqual([bad('GET', 500, '/camera'), bad('GET', 404, '/camera/page.js')], [true, true])
  const photo = `/photos/${'0'.repeat(32)}`
  assert.deepEqual([bad('GET', 404, photo), bad('GET', 500, photo), bad('GET', 404, '/photos/1')], [false, true, true])
  assert.equal(whatAndWhere({ message: 'x is not a function', stack: 'TypeError\n at y (https://tv/games/photo/phone.js?v=2:158:7)' }), 'x is not a function (phone.js:158)')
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

// Two branches that change the same line, in a repository of their own.
test('joining branches stops at a collision and names both, and a decided one must still parse', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'hafa-join-test-'))
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.test', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  const names = { GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.test', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.test' }
  const old = { ...process.env }
  Object.assign(process.env, names)
  try {
    git('init', '-q', '-b', 'base')
    const write = (text, file = 'a.js') => { writeFileSync(join(cwd, file), text); git('add', '.'); git('commit', '-qm', file) }
    write('start()\nend()\n')
    for (const [branch, text, file] of [['one', 'start()\none()\nend()\n'], ['two', 'start()\ntwo()\nend()\n'], ['three', 'let x\n', 'b.js']]) {
      git('switch', '-qc', branch, 'base')
      write(text, file)
    }
    const list = [['base', 'base'], ['one', 'One'], ['three', 'Three'], ['two', 'Two']]
    const { collision, head } = joinBranches(list, { cwd, settled: {} })
    assert.equal(head, null)
    assert.equal(collision.name, 'Two')
    assert.deepEqual(collision.between.map(({ name }) => name), ['One']) // Not Three, which only has another file.
    const [{ hunks: [{ name }] }] = collision.open
    const [exact, any] = name.split(' or ')
    for (const key of [exact, any]) {
      const joined = joinBranches(list, { cwd, settled: { [key]: { keep: 'both' } } })
      assert.equal(git('show', `${joined.head}:a.js`), 'start()\none()\ntwo()\nend()')
      assert.equal(git('show', `${joined.head}:b.js`), 'let x')
    }
    assert.throws(() => joinBranches(list, { cwd, settled: { [exact]: { text: 'two(\n' } } }), /a\.js doesn't parse/)
    // What is in there already isn't merged again, so a branch others stand on only grows.
    const first = joinBranches(list, { cwd, settled: { [exact]: { keep: 'both' } } }).head
    assert.equal(joinBranches([[first, 'There'], ...list], { cwd, settled: {} }).head, first)
    // One more word on either side, and the decision doesn't count any more.
    git('switch', '-q', 'one')
    write('start()\nsomething(other)\nend()\n')
    assert.equal(joinBranches(list, { cwd, settled: { [exact]: { keep: 'both' } } }).head, null)
    assert.ok(joinBranches(list, { cwd, settled: { [any]: { keep: 'both' } } }).head)
  } finally {
    for (const key of Object.keys(names)) if (old[key] === undefined) delete process.env[key]; else process.env[key] = old[key]
    rmSync(cwd, { recursive: true, force: true })
  }
})

test('the photos for the games that need some have the names and drawings the games bring', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hafa-photo-test-'))
  try {
    for (const folder of ['snap/data', 'snap/scenes', 'other']) mkdirSync(join(dir, folder), { recursive: true })
    writeFileSync(join(dir, 'snap/game.json'), JSON.stringify({ id: 'snap', needs: ['photos', 'words'] }))
    writeFileSync(join(dir, 'snap/data/sample.json'), JSON.stringify([
      { id: 'a1', kind: 'place', name: 'A Boat', year: 1990 }, { id: 'a2', kind: 'person', name: 'Captain', year: null },
    ]))
    writeFileSync(join(dir, 'snap/scenes/a1.svg'), '<svg/>')
    writeFileSync(join(dir, 'other/game.json'), JSON.stringify({ id: 'other' }))
    const { list, drawings } = await samplePhotos([dir])
    assert.deepEqual(list.map(({ id, ...photo }) => photo), [
      { kind: 'place', name: 'A Boat', year: 1990 }, { kind: 'person', name: 'Captain', year: null },
    ])
    for (const { id } of list) assert.match(id, /^[0-9a-f]{32}$/)
    assert.deepEqual([...drawings], [[list[0].id, '<svg/>']])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
