// The sample over the network: what a guest and the TV can and can't get. Every byte is kept and searched.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { createGames } from './registry.mjs'
import { startFixtureServer } from './fixture-server.mjs'
import { MODULES_DIR, SAMPLES_DIR, loadModules } from './modules.mjs'
import { mulberry32 } from './test-helpers.mjs'

async function openPhone(server, avatar) {
  const headers = { 'Content-Type': 'application/json', Origin: server.guestUrl }
  const phone = { bytes: '', connection: null, view: null }
  const post = async (path, body) => {
    const res = await fetch(server.guestUrl + path, { method: 'POST', headers, body: JSON.stringify(body) })
    const text = await res.text()
    phone.bytes += text
    if (!headers.Cookie) headers.Cookie = res.headers.get('set-cookie').split(';')[0]
    return { status: res.status, ...JSON.parse(text) }
  }
  await post('/api/session', {})
  assert.equal((await post('/api/join', { code: server.getCode(), avatar })).status, 200)
  const stop = new AbortController()
  const res = await fetch(`${server.guestUrl}/api/stream`, { headers, signal: stop.signal })
  void readEvents(res, phone, (event, data) => {
    if (event === 'connection') phone.connection = data.connection
    if (event === 'state') phone.view = data
  })
  return Object.assign(phone, {
    post,
    stop: () => stop.abort(),
    act: (action, fields, more = {}) => post('/api/do', {
      connection: phone.connection, type: 'act', stage: phone.view.stageNumber, action, fields, ...more,
    }),
  })
}

async function readEvents(res, into, onEvent) {
  let text = ''
  try {
    for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
      into.bytes += chunk
      text += chunk
      const parts = text.split('\n\n')
      text = parts.pop()
      for (const part of parts) {
        const [, event, data] = part.match(/^event: (.*)\ndata: (.*)$/s)
        onEvent(event, JSON.parse(data))
      }
    }
  } catch { /* stopped */ }
}

async function until(check, what) {
  for (let i = 0; i < 300; i++) {
    if (check()) return
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error(`waited for ${what}`)
}

test('no byte sent before the reveal holds the word or who wrote a clue', async t => {
  const server = await startFixtureServer({ moduleDirs: [SAMPLES_DIR], random: mulberry32(3), restartDelayMs: null })
  const phones = []
  for (const avatar of server.content.avatars.slice(0, 3)) phones.push(await openPhone(server, avatar))
  const tv = { bytes: '', view: null }
  const stop = new AbortController()
  t.after(async () => {
    stop.abort()
    for (const phone of phones) phone.stop()
    await server.close()
  })
  void readEvents(await fetch(`${server.screenUrl}/stream`, { signal: stop.signal }), tv, (event, data) => {
    if (event === 'state') tv.view = data
  })
  await until(() => phones.every(phone => phone.connection), 'the streams')
  const crown = phones[0]
  const started = await crown.post('/api/do', { connection: crown.connection, type: 'start-game', game: 'sample-secret', stage: 1 })
  assert.equal(started.status, 200)

  const state = () => server.getRoom().getState().game.state
  const word = state().words[0]
  const seatOf = phone => phone.view.you.id
  await until(() => tv.view?.panel && phones.every(phone => phone.view?.panel), 'the first round')
  const knower = phones.find(phone => seatOf(phone) === state().knower)
  const others = phones.filter(phone => phone !== knower)
  assert.equal(knower.view.panel.secret, word)

  // What a guest might try, and none of it may work or tell them anything.
  const [guest] = others.filter(phone => phone !== crown)
  assert.equal((await guest.act('write', { text: 'x', player: 'p1' })).error, 'bad-fields')
  assert.equal((await guest.act('write', { text: 'x' }, { playerId: 'p1' })).error, 'unexpected-field')
  assert.equal((await guest.act('hide', { entry: 0 })).error, 'not-you')
  assert.equal((await guest.act('__proto__', {})).error, 'unknown')

  // The same clue twice, as after a lost answer. A second passes first: five commands a second is the limit.
  server.advanceTime(1_000)
  const stage = guest.view.stageNumber
  const once = await guest.act('write', { text: 'clue 9' }, { stage })
  assert.deepEqual(await guest.act('write', { text: 'clue 9' }, { stage }), once)
  for (const phone of phones.filter(other => other !== guest)) assert.equal((await phone.act('write', { text: 'wet' })).status, 200)
  await until(() => phones.every(phone => phone.view.panel.step === 'vote') && tv.view.panel.step === 'vote', 'the vote')
  assert.equal((await guest.act('write', { text: 'late' }, { stage })).error, 'stale-stage')

  assert.equal((await crown.act('hide', { entry: guest.view.panel.mine })).status, 200)
  await until(() => tv.view.panel.entries[guest.view.panel.mine].text === null, 'the clue to go')
  const voter = phones.find(phone => phone !== guest)
  assert.equal((await voter.act('vote', { entry: guest.view.panel.mine })).error, 'bad-choice')

  for (const { bytes } of [tv, ...others]) {
    assert.ok(bytes.length > 500)
    assert.equal(bytes.includes(word), false)
    assert.equal(/"by"|"knower"|"right"/.test(bytes), false)
  }
  assert.equal(JSON.stringify(server.getRoom().view({ role: 'tv' })).includes(word), false)

  server.hub.dispatch({ type: 'operator-skip', stage: server.getRoom().getState().stageNumber })
  await until(() => tv.bytes.includes(word), 'the word on the TV')
})

test('rules, data and tests are not there for a guest or the TV, whatever the address', async t => {
  const server = await startFixtureServer({ moduleDirs: [SAMPLES_DIR] })
  t.after(() => server.close())
  const base = '/games/sample-secret/'
  const get = async (origin, path) => (await fetch(origin + path)).status
  for (const file of ['phone.js', 'phone.css', 'icon.svg']) assert.equal(await get(server.guestUrl, base + file), 200)
  for (const file of ['screen.js', 'screen.css', 'icon.svg']) assert.equal(await get(server.screenUrl, base + file), 200)
  const never = ['game.json', 'rules.mjs', 'rules.test.mjs', 'data/words.json', 'data/', '', 'DATA/words.json', 'data%2Fwords.json',
    'phone.js?x', 'x/..%2Fdata/words.json', '/data/words.json']
  for (const file of never) {
    assert.equal(await get(server.guestUrl, base + file), 404, `guest: ${file}`)
    assert.equal(await get(server.screenUrl, base + file), 404, `TV: ${file}`)
  }
  for (const file of ['screen.js', 'screen.css']) assert.equal(await get(server.guestUrl, base + file), 404)
  for (const file of ['phone.js', 'phone.css']) assert.equal(await get(server.screenUrl, base + file), 404)
})

test('every game in the repo loads, and its panels are safe for the pages they run in', async () => {
  const { modules, rejected } = await loadModules([MODULES_DIR, SAMPLES_DIR])
  assert.deepEqual(rejected, [])
  assert.equal(createGames({ modules }).size, modules.length + 2)
  // The shared look (games/storybook/) also styles the page around the game, and only while the page says so.
  const LOOK = '.stage[data-look]'
  const lookStyle = readFileSync(join(MODULES_DIR, '../storybook/page.css'), 'utf8')
  const without = css => css.replace(/\/\*[\s\S]*?\*\//g, '')
  const selectorsOf = css => (without(css).replace(/@[^{]+\{/g, '').match(/[^{}]+(?=\{)/g) ?? []).flatMap(list => list.split(',')).map(part => part.trim())
  for (const selector of selectorsOf(lookStyle)) assert.ok(selector.startsWith(LOOK), `page.css: "${selector}" must start with ${LOOK}`)
  for (const { manifest: { id, look }, files } of modules) {
    const text = asset => asset.bytes.toString('utf8')
    const all = [...files.phone, ...files.tv]
    for (const [path, asset] of all.filter(([name]) => name.endsWith('.js'))) {
      assert.doesNotMatch(text(asset), /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(/, `${path}: textContent only`)
    }
    for (const [path, asset] of [...files.phone].filter(([name]) => name.endsWith('.js'))) {
      assert.doesNotThrow(() => execFileSync(process.execPath, ['--input-type=module', '--check', '-'], { input: text(asset), stdio: 'pipe' }), path)
    }
    for (const [path, asset] of [...files.tv].filter(([name]) => name.endsWith('.js'))) {
      const code = text(asset).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '').replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/g, "''")
      assert.doesNotMatch(code, /\b(?:const|let|class|async|await)\b|=>|`/, `${path}: the TV's browser is old`)
    }
    for (const [path, asset] of all.filter(([name]) => name.endsWith('.css'))) {
      const css = without(text(asset))
      const isDressed = look !== undefined && path.endsWith('/screen.css')
      assert.equal(text(asset).includes(lookStyle), isDressed, path)
      // What's left of it is the game's own, which never leaves its panel.
      for (const selector of selectorsOf(isDressed ? text(asset).replace(lookStyle, '') : text(asset))) {
        assert.ok(selector.startsWith(`.game-${id}`) || /^(from|to|\d+%)$/.test(selector), `${path}: "${selector}" must start with .game-${id}`)
      }
      if (path.endsWith('/screen.css')) assert.doesNotMatch(css, /(?:^|[;{\s])(?:(?:row-|column-)?gap|inset)\s*:|position\s*:\s*fixed/, path)
    }
  }
})

test('the shared panel code stays old-browser-safe', () => {
  const code = readFileSync(join(MODULES_DIR, '../panel-host.js'), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')
  assert.doesNotMatch(code, /\b(?:const|let|class|async|await)\b|=>|`|innerHTML/)
})
