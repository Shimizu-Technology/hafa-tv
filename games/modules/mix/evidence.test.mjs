// Optional real Chromium evidence. Only the bodies are synthetic. The TV
// receives the same numbers and panel code that a signed screen receives.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { startFixtureServer } from '../../fixture-server.mjs'
import { MAX_FRAME_BYTES, STEP_MS } from '../../live/world.mjs'
import { MODULES_DIR, loadModule } from '../../modules.mjs'
import { openBrowser } from '../../test-browser.mjs'
import { modelAssets } from '../../test-model.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import { FREEZE, MOVES, WAVE } from './moves.mjs'
import { camera, player, PROFILES } from './players.test.mjs'
import { BOSS, BOSS_AT, HIT, MAX_TURNS, MIN_TURNS, MISS, PARADE, PARADE_AT, REACT, frame, start, step, world } from './rules.mjs'

const out = process.env.MIX_PICTURES
const motion = process.env.MIX_MOTION
const folder = new URL('.', import.meta.url)

function frames(people, seed, { kind, mode = 'honest', all = false } = {}) {
  const seats = [{ id: 'p1', colorSlot: 0, little: false, away: false }]
  const { state } = start({ seats, options: { people: people === 1 ? 'one' : 'two' }, now: 0 })
  const random = mulberry32(seed)
  const live = world({ ...state, step: 'play', camera: 'p1', on: true, round: 1 }, { seats, random })
  if (kind !== undefined) Object.assign(live.round.cards[0], { kind, until: 6100 })
  const see = camera(people)
  const players = Array.from({ length: people }, (_, i) => player(seed + 57 * i, i ? PROFILES.armrest : PROFILES.adult, i, people))
  const age = 250, results = [], shots = {}
  let more = null
  for (let i = 1; !live.end; i++) {
    const ms = (live.clock + 1) * STEP_MS
    const captured = ms - age
    const card = live.round.boss?.findLast(beat => beat.since <= captured) ??
      live.round.cards.findLast(beat => beat.since <= captured) ?? live.round.cards[0]
    const since = captured - card.since + (card.boss ? 650 : 0)
    if (i % 2 === 1) {
      const cheering = live.round.rally !== null && captured >= live.round.rally && captured < BOSS_AT
      const bodies = players.map((one, idx) => one({ kind: cheering ? WAVE : card.kind,
        since: cheering ? captured - live.round.rally + 1200 : since,
        way: people === 1 ? card.way : idx === 0 ? -1 : 1,
        mode: all && !card.boss && (card.n + idx * 4) % 7 === 3 ? 'still' : mode }))
      more = see(bodies, i * STEP_MS, age)
    }
    step(live, { p1: { more, moreMs: i % 2 === 1 ? 0 : STEP_MS } }, random)
    const f = frame(live)
    if (all && i % 3 === 0 && live.clock >= 0) results.push(f)
    if (kind === undefined || live.round.cards.length > 1) {
      if (!all) break
      continue
    }
    const elapsed = ms - card.since
    const word = kind === FREEZE ? 2990 : 510
    const doing = kind === FREEZE ? 2340 : 2260
    if (elapsed >= word && !shots.word) shots.word = f
    if (elapsed >= doing && !shots.doing) shots.doing = f
    if (card.phase === REACT && ms - card.resolved >= 320 && !shots.hit && card.outcome === HIT) shots.hit = f
    if (card.phase === REACT && ms - card.resolved >= 320 && !shots.miss && card.outcome === MISS) shots.miss = f
  }
  return all ? results : shots
}

async function tvPage(browser) {
  const tv = await browser.page({ width: 1280, height: 720, url: 'about:blank' })
  const module = await loadModule(folder.pathname, 'mix')
  const script = String(module.files.tv.get('/games/mix/screen.js').bytes)
  const sound = readFileSync(new URL('../../live/sound.js', import.meta.url), 'utf8')
  await tv.run(`document.body.style = 'margin:0;background:#0b2530;overflow:hidden';
    window.HafaGames = { add(id, panel) { window.panel = panel } };
    ${script}
    ${sound}
    let clock = 0, ctx, seen, source, calls = 0, elapsed = 0;
    window.effects = [];
    const canvas = CanvasRenderingContext2D.prototype;
    for (const key of Object.getOwnPropertyNames(canvas)) {
      const desc = Object.getOwnPropertyDescriptor(canvas, key);
      if (key !== 'constructor' && typeof desc.value === 'function') {
        canvas[key] = function () { calls++; return desc.value.apply(this, arguments) };
      }
    }
    performance.now = () => clock;
    const tools = {
      reducedMotion: false, sound(name) { effects.push([elapsed, name]) }, name: () => '', joinCode: () => null,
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
      document.body.replaceChildren(); clock = 0; seen = null; effects.length = 0;
      panel.mount(document.body, tools);
      panel.update(Object.assign({ step: 'play', slots: [2, 5], people, camera: true, sit: true }, view)); panel.scene({});
    };
    window.paint = data => {
      clock += 1000 / 30;
      elapsed = Math.max(0, data[1][0] * 1000 / 30);
      calls = 0; panel.frame(data); panel.draw(seen || data, data, 1, data); seen = data; return calls;
    };
    window.film = batch => batch.map(f => {
      const cost = paint(f); return [cost, source.toDataURL('image/jpeg', 0.82).split(',')[1]];
    });
    window.soundClip = async name => {
      const off = new OfflineAudioContext(1, 24000, 24000);
      const sound = HafaSound.createSound(function () {
        return {
          state: 'running', destination: off.destination, sampleRate: off.sampleRate, currentTime: 0,
          createBuffer: off.createBuffer.bind(off), createGain: off.createGain.bind(off),
          createBiquadFilter: off.createBiquadFilter.bind(off), createBufferSource: off.createBufferSource.bind(off),
          createOscillator: off.createOscillator.bind(off)
        }
      }, () => 0);
      sound.start(); sound.play(name);
      const pcm = (await off.startRendering()).getChannelData(0);
      const bytes = new Uint8Array(pcm.buffer);
      let binary = '';
      for (let i = 0; i < bytes.length; i += 4096) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 4096));
      return btoa(binary);
    };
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
      if (process.env.MIX_CUES_ONLY && (people !== 2 || !['Lean!', 'Dodge!'].includes(name))) continue
      const dir = join(out, people === 1 ? 'one' : 'two', name.toLowerCase().replace('!', ''))
      mkdirSync(dir, { recursive: true })
      const honest = frames(people, 187, { kind })
      if (process.env.MIX_CUES_ONLY) {
        const calls = await tv.run(`newTV(2); paint(${JSON.stringify(honest.word)})`)
        maxCalls = Math.max(maxCalls, calls)
        assert.ok(calls < 1500, calls)
        await tv.shot(join(dir, 'word.png'))
        continue
      }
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

async function recordSound(tv, dir, start) {
  const events = await tv.run('effects')
  const clips = new Map()
  for (const name of new Set(events.map(([, name]) => name))) {
    const b64 = await tv.run(`soundClip(${JSON.stringify(name)})`)
    const bytes = Uint8Array.from(Buffer.from(b64, 'base64'))
    clips.set(name, new Float32Array(bytes.buffer))
  }
  const rate = 24_000, frames = rate * 91
  const sum = new Float32Array(frames)
  for (const [ms, name] of events) {
    const clip = clips.get(name), offset = Math.max(0, Math.round((ms - start) * rate / 1000))
    for (let n = 0; n < clip.length && offset + n < frames; n++) sum[offset + n] += clip[n]
  }
  const wav = Buffer.alloc(44 + 2 * frames)
  wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34)
  wav.write('data', 36); wav.writeUInt32LE(frames * 2, 40)
  for (let i = 0; i < frames; i++) wav.writeInt16LE(Math.round(Math.max(-1, Math.min(1, sum[i])) * 32767), 44 + 2 * i)
  writeFileSync(join(dir, 'sound.wav'), wav)
  assert.ok(events.filter(([, name]) => name === 'mixDrum').length > 55)
  assert.equal(events.filter(([, name]) => name === 'mixRush').length, 2)
  assert.equal(events.filter(([, name]) => name === 'mixCart').length, 1)
}

for (const people of [1, 2]) test(`records a complete ${people}-player round with sound`, { skip: !motion, timeout: 55_000 }, async t => {
  const browser = await openBrowser(t)
  assert.ok(browser)
  const lifecycle = process.env.MIX_LIFECYCLE
  if (lifecycle) execFileSync('dev-lifecycle', ['claim', 'process', String(browser.pid), '--session', lifecycle, '--reason', 'Party Mix replay Chromium'])
  const tv = await tvPage(browser)
  const release = frames(people, people === 1 ? 8201 : 17_821, { all: true })
  const turns = new Set(release.map(f => f[4]).filter(data => data[1] < 3).map(data => data[2])).size
  assert.ok(turns >= MIN_TURNS && turns <= MAX_TURNS, turns)
  const last = release.at(-1)
  assert.equal(last[4][1], PARADE)
  const boss = release.filter(f => f[4][1] === BOSS)
  assert.equal(new Set(boss.map(f => f[4][2])).size, 4)
  const bytes = Math.max(...release.map((f, i) => Buffer.byteLength(JSON.stringify({ r: 12, t: i * 3, f }))))
  assert.ok(bytes <= MAX_FRAME_BYTES)
  t.diagnostic(`${turns} cards, rally starts at ${release.find(f => f[4][1] >= 4)[4][3]} ms, boss ${last[4][13].map(beat => beat[1]).join('/')}, ${bytes} bytes`)
  const dir = join(motion, people === 1 ? 'one' : 'two')
  mkdirSync(dir, { recursive: true })
  await tv.run(`newTV(${people}); true`)
  let maxCalls = 0
  for (let i = 0; i < release.length; i += 20) {
    const batch = release.slice(i, i + 20)
    const images = await tv.run(`film(${JSON.stringify(batch)})`)
    images.forEach(([calls, jpeg], j) => {
      maxCalls = Math.max(maxCalls, calls)
      writeFileSync(join(dir, `frame-${String(i + j).padStart(4, '0')}.jpg`), Buffer.from(jpeg, 'base64'))
    })
  }
  assert.ok(maxCalls < 1500, maxCalls)
  t.diagnostic(`Largest draw in the replay: ${maxCalls} calls`)
  await recordSound(tv, dir, release[0][1][0] * STEP_MS)
  if (out && people === 2) {
    const parade = release.find(f => f[1][0] * STEP_MS >= PARADE_AT + 1900)
    await tv.run(`paint(${JSON.stringify(parade)})`)
    await tv.shot(join(out, 'two-finale.png'))
    const beat = boss.find(f => f[1][0] * STEP_MS >= BOSS_AT + 1800)
    await tv.run(`paint(${JSON.stringify(beat)})`)
    await tv.shot(join(out, 'two-boss.png'))
    const [shells, score] = last[4].slice(5, 7)
    const view = { step: 'rest', score, result: { shells }, line: 'Coconut parade!' }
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
