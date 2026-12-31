// Optional real Chromium evidence. Only the bodies are synthetic. The TV
// receives the same numbers and panel code that a signed screen receives.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { startFixtureServer } from '../../fixture-server.mjs'
import { MAX_FRAME_BYTES, STEP_MS } from '../../live/world.mjs'
import { MODULES_DIR, loadModule } from '../../modules.mjs'
import { openBrowser } from '../../test-browser.mjs'
import { modelAssets } from '../../test-model.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import { FREEZE, MOVES } from './moves.mjs'
import { camera, player, PROFILES } from './players.test.mjs'
import { FINALE, HIT, MISS, TURNS, frame, start, step, world } from './rules.mjs'

const out = process.env.MIX_PICTURES
const motion = process.env.MIX_MOTION
const folder = new URL('.', import.meta.url)

function frames(people, seed, { kind, mode = 'honest', all = false } = {}) {
  const seats = [{ id: 'p1', colorSlot: 0, little: false, away: false }]
  const { state } = start({ seats, options: { people: people === 1 ? 'one' : 'two' }, now: 0 })
  const random = mulberry32(seed)
  const live = world({ ...state, step: 'play', camera: 'p1', on: true, round: 1 }, { seats, random })
  if (kind !== undefined) live.round.cards[0].kind = kind
  const see = camera(people)
  const players = Array.from({ length: people }, (_, i) => player(seed + 57 * i, i ? PROFILES.armrest : PROFILES.adult, i, people))
  const age = 250, results = [], shots = {}
  let more = null
  for (let i = 1; !live.end; i++) {
    const card = live.round.cards.at(-1)
    const ms = (live.clock + 1) * STEP_MS
    const since = ms - age - card.since
    if (i % 2 === 1) {
      const bodies = players.map((one, idx) => one({ kind: card.kind, since,
        way: people === 1 ? card.way : idx === 0 ? -1 : 1,
        mode: all && (card.n + idx * 4) % 5 === 2 ? 'still' : mode }))
      more = see(bodies, i * STEP_MS, age)
    }
    step(live, { p1: { more, moreMs: i % 2 === 1 ? 0 : STEP_MS } }, random)
    const f = frame(live)
    if (all && i % 5 === 0 && live.clock >= 0) results.push(f)
    if (kind === undefined || live.round.cards.length > 1) {
      if (!all) break
      continue
    }
    const elapsed = ms - card.since
    const word = kind === FREEZE ? 3030 : 650
    const doing = kind === FREEZE ? 2340 : 2270
    if (elapsed >= word && !shots.word) shots.word = f
    if (elapsed >= doing && !shots.doing) shots.doing = f
    if (card.phase === 2 && !shots.hit && card.outcome === HIT) shots.hit = f
    if (card.phase === 2 && !shots.miss && card.outcome === MISS) shots.miss = f
  }
  return all ? results : shots
}

async function tvPage(browser) {
  const tv = await browser.page({ width: 1280, height: 720, url: 'about:blank' })
  const module = await loadModule(folder.pathname, 'mix')
  const script = String(module.files.tv.get('/games/mix/screen.js').bytes)
  await tv.run(`document.body.style = 'margin:0;background:#0b2530;overflow:hidden';
    window.HafaGames = { add(id, panel) { window.panel = panel } };
    ${script}
    let clock = 0, ctx, seen, source, calls = 0;
    const canvas = CanvasRenderingContext2D.prototype;
    for (const key of Object.getOwnPropertyNames(canvas)) {
      const desc = Object.getOwnPropertyDescriptor(canvas, key);
      if (key !== 'constructor' && typeof desc.value === 'function') {
        canvas[key] = function () { calls++; return desc.value.apply(this, arguments) };
      }
    }
    performance.now = () => clock;
    const tools = {
      reducedMotion: false, sound() {}, name: () => '', joinCode: () => null,
      el(tag, cls, text) {
        const el = document.createElement(tag); el.className = cls || ''; el.textContent = text || ''; return el;
      },
      canvas(parent) {
        source = document.createElement('canvas'); source.width = 1280; source.height = 720; parent.appendChild(source);
        ctx = source.getContext('2d'); ctx.scale(4 / 3, 4 / 3); return ctx;
      }
    };
    window.newTV = (people, view) => {
      if (seen) panel.unmount();
      document.body.replaceChildren(); clock = 0; seen = null;
      panel.mount(document.body, tools);
      panel.update(Object.assign({ step: 'play', slots: [2, 5], people, camera: true, sit: true }, view)); panel.scene({});
    };
    window.paint = data => {
      clock += 1000 / 30;
      calls = 0; panel.frame(data); panel.draw(seen || data, data, 1, data); seen = data; return calls;
    };
    window.film = batch => batch.map(f => {
      paint(f); return source.toDataURL('image/jpeg', 0.82).split(',')[1];
    });
    true`)
  return tv
}

test('1280×720 cue, move and reactions for all 14 cards, alone and together', { skip: !out, timeout: 55_000 }, async t => {
  const browser = await openBrowser(t)
  assert.ok(browser, 'Chromium is installed for evidence')
  const lifecycle = process.env.MIX_LIFECYCLE
  if (lifecycle) execFileSync('dev-lifecycle', ['claim', 'process', String(browser.pid), '--session', lifecycle, '--reason', 'Party Mix evidence Chromium'])
  const tv = await tvPage(browser)
  let maxCalls = 0
  for (const people of [1, 2]) {
    for (const [kind, name] of MOVES.entries()) {
      const dir = join(out, people === 1 ? 'one' : 'two', name.toLowerCase().replace('!', ''))
      mkdirSync(dir, { recursive: true })
      const honest = frames(people, 187, { kind })
      const still = frames(people, 187, { kind, mode: 'still' })
      const pictures = { word: honest.word, doing: honest.doing, hit: honest.hit, miss: still.miss }
      for (const [label, data] of Object.entries(pictures)) {
        assert.ok(data, `${people} ${name} ${label}`)
        const calls = await tv.run(`newTV(${people}); paint(${JSON.stringify(data)})`)
        maxCalls = Math.max(maxCalls, calls)
        assert.ok(calls < 1500, `${people} ${name} ${label}: ${calls}`)
        await tv.shot(join(dir, `${label}.png`))
      }
    }
  }
  t.diagnostic(`Largest first frame on real Chromium: ${maxCalls} drawing calls`)
})

test('records all ten cards and the parade from a complete two-person round', { skip: !motion, timeout: 55_000 }, async t => {
  const browser = await openBrowser(t)
  assert.ok(browser)
  const lifecycle = process.env.MIX_LIFECYCLE
  if (lifecycle) execFileSync('dev-lifecycle', ['claim', 'process', String(browser.pid), '--session', lifecycle, '--reason', 'Party Mix replay Chromium'])
  const tv = await tvPage(browser)
  const release = frames(2, 17_821, { all: true })
  assert.equal(new Set(release.map(f => f[4][2])).size, TURNS)
  const last = release.at(-1)
  assert.equal(last[4][1], FINALE)
  const bytes = Math.max(...release.map((f, i) => Buffer.byteLength(JSON.stringify({ r: 12, t: i * 5, f }))))
  assert.ok(bytes <= MAX_FRAME_BYTES)
  t.diagnostic(`Largest frame in the two-player replay: ${bytes} bytes`)
  mkdirSync(motion, { recursive: true })
  await tv.run('newTV(2); true')
  for (let i = 0; i < release.length; i += 15) {
    const batch = release.slice(i, i + 15)
    const images = await tv.run(`film(${JSON.stringify(batch)})`)
    images.forEach((jpeg, j) => writeFileSync(join(motion, `frame-${String(i + j).padStart(4, '0')}.jpg`), Buffer.from(jpeg, 'base64')))
  }
  if (out) {
    await tv.shot(join(out, 'two-finale.png'))
    const [shells, score] = last[4].slice(5, 7)
    const view = { step: 'rest', score, result: { shells }, line: 'Who wants a turn?' }
    const rest = [3, [30, 0, 270, 0], last[2], last[3], []]
    const calls = await tv.run(`newTV(2, ${JSON.stringify(view)}); paint(${JSON.stringify(rest)})`)
    assert.ok(calls < 1500, calls)
    await tv.shot(join(out, 'two-rest.png'))
  }
})

test('the camera chooser fits three phone sizes on the served page', { skip: !out, timeout: 35_000 }, async t => {
  const browser = await openBrowser(t)
  assert.ok(browser)
  const lifecycle = process.env.MIX_LIFECYCLE
  if (lifecycle) execFileSync('dev-lifecycle', ['claim', 'process', String(browser.pid), '--session', lifecycle, '--reason', 'Party Mix phone QA Chromium'])
  const server = await startFixtureServer({
    moduleDirs: [MODULES_DIR], restartDelayMs: null,
    cameraAssets: modelAssets(t, 'export class PoseLandmarker {}'),
  })
  t.after(() => server.close())
  const phone = await browser.page({ width: 390, height: 844, mobile: true, url: `${server.guestUrl}/#${server.getCode()}` })
  await phone.until("document.querySelector('.avatar-tile')")
  await phone.run("document.querySelector('.avatar-tile').click()")
  await phone.until("document.querySelector('.btn-who')?.click() || document.querySelector('.player-bar, .play-shell') !== null")
  const state = server.getRoom().getState()
  assert.ok(server.hub.dispatch({ type: 'start-game', tokenHash: state.players[0].tokenHash, game: 'mix', stage: state.stageNumber }).ok)
  const button = `[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'This phone')`
  await phone.until(`Boolean(${button})`)
  for (const [width, height] of [[320, 568], [390, 844], [844, 390]]) {
    await phone.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true })
    const metrics = await phone.run(`(() => {
      const box = (${button}).getBoundingClientRect();
      return { overflow: document.documentElement.scrollWidth - innerWidth, button: [box.width, box.height, box.top] };
    })()`)
    assert.equal(metrics.overflow, 0)
    assert.ok(metrics.button[0] >= 44 && metrics.button[1] >= 44 && metrics.button[2] < height, JSON.stringify(metrics))
    t.diagnostic(`${width}×${height} ${JSON.stringify(metrics)}`)
    await phone.shot(join(out, `phone-${width}x${height}.png`))
  }
})
