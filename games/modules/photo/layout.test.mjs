// Real-page TV box-fit test for Photo Reveal (`photo`).
// Checks that nothing inside `.game-photo` extends past the game's own box (or overlaps the join QR
// panel) at 1280x720 and 1920x1080 — both with the join panel (including the 979/1280 px width) and
// full-width, in blur and reveal states, with 8 long player names and a long photo answer.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { mkdirSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { loadContent } from '../../content.mjs'
import { GAME_SECURITY_HEADERS, hashToken } from '../../http.mjs'
import { loadModule } from '../../modules.mjs'
import { PARTY_BIND_HOST, createPartyHandler, loadPartyAssets } from '../../party.mjs'
import { encodeQR } from '../../qr.mjs'
import { createRoom } from '../../room.mjs'
import { createRoomHub } from '../../stream.mjs'
import { openBrowser } from '../../test-browser.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import { SAMPLE_PHOTOS } from './sample-photos.test.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '..', '..', '..')

const LONG_NAMES = [
  'Alexandrina1',
  'Bartholomew2',
  'Chrysanthem3',
  'Evangeline04',
  'Maximilian05',
  'Persephone06',
  'Sebastiana07',
  'Valentina008',
]

// Use long photo names too so answer wrapping is exercised inside the polaroid box.
const TEST_PHOTOS = SAMPLE_PHOTOS.map((p, i) => ({
  ...p,
  name: i === 0 ? 'Grandmother’s Seventy-Fifth Birthday Beach Picnic' : p.name,
}))

async function startScreenServer(t, { seed = 17, playerCount = 8 } = {}) {
  const content = loadContent()
  const rawMod = await loadModule(HERE, 'photo')
  const mod = {
    ...rawMod,
    manifest: { ...rawMod.manifest, needs: [] },
    rules: {
      ...rawMod.rules,
      start: args => rawMod.rules.start({ ...args, photos: TEST_PHOTOS }),
    },
  }
  const modules = [mod]
  const partyAssets = loadPartyAssets({ screenDir: path.join(REPO, 'games/screen'), art: content.art, modules })

  let timeOffsetMs = 0
  const baseMono = performance.now()
  const nowMs = () => Math.floor(performance.now() - baseMono) + timeOffsetMs
  const random = mulberry32(seed * 9973)

  let screenPort = 0
  const hub = createRoomHub({
    now: nowMs,
    random,
    autoTimer: true,
    sseHeaders: GAME_SECURITY_HEADERS,
    report() {},
  })

  const partyHandler = createPartyHandler({
    hub,
    getPort: () => screenPort,
    assets: partyAssets,
    allowMissingOrigin: true,
  })
  const screenServer = http.createServer((req, res) => void partyHandler(req, res))
  await new Promise((resolve, reject) => {
    screenServer.listen(0, PARTY_BIND_HOST, err => (err ? reject(err) : resolve()))
  })
  screenPort = screenServer.address().port
  const screenUrl = `http://${PARTY_BIND_HOST}:${screenPort}`

  t.after(async () => {
    hub.destroy()
    screenServer.closeAllConnections?.()
    await new Promise(resolve => screenServer.close(() => resolve()))
  })

  const room = createRoom({ now: nowMs(), random, packs: content.packs, avatars: content.avatars, modules })
  const code = room.getState().code
  hub.setRoom(room, { address: `${screenUrl}/`, code, qr: encodeQR(`${screenUrl}/#${code}`) })

  const bots = []
  function addPlayer(i) {
    const tokenHash = hashToken(`bot-${i}-${crypto.randomBytes(6).toString('hex')}`)
    const res = hub.dispatch({
      type: 'join',
      code,
      tokenHash,
      avatar: content.avatars[i],
      connectionId: `bc-${i}`,
      little: i === 7,
    })
    assert.ok(res.ok, res.code)
    hub.dispatch({ type: 'set-name', tokenHash, name: LONG_NAMES[i] })
    const bot = { playerId: res.reply.playerId, tokenHash, little: i === 7 }
    bots.push(bot)
    return bot
  }
  for (let i = 0; i < playerCount; i++) addPlayer(i)

  return {
    hub,
    screenUrl,
    bots,
    addPlayer,
    getRoom: () => hub.getRoom(),
    advance(ms) {
      timeOffsetMs += ms
      hub.tick()
    },
    act(bot, action, fields) {
      return hub.dispatch({ type: 'act', tokenHash: bot.tokenHash, stage: hub.getRoom().getState().stageNumber, action, fields })
    },
  }
}

async function assertInsideOwnBox(page, label, { withJoinPanel = false, narrowBoxPx = null } = {}) {
  const report = await page.run(`(() => {
    const layout = document.querySelector('.panel-layout')
    const qr = document.getElementById('corner-qr')
    if (${JSON.stringify(withJoinPanel)}) {
      if (layout) {
        layout.classList.remove('is-full')
        layout.style.paddingRight = ${narrowBoxPx ? `Math.max(0, Math.round(document.querySelector('.screen-root').clientWidth - ${narrowBoxPx} - parseFloat(getComputedStyle(document.querySelector('.screen-root')).paddingLeft) - parseFloat(getComputedStyle(document.querySelector('.screen-root')).paddingRight))) + 'px'` : `''`}
      }
      if (qr) qr.hidden = false
    } else {
      if (layout) layout.style.paddingRight = ''
    }
    const box = document.querySelector('.game-photo')
    if (!box) return { ok: false, reason: 'missing .game-photo' }
    const b = box.getBoundingClientRect()
    const qrRect = qr && !qr.hidden ? qr.getBoundingClientRect() : null
    const violations = []
    for (const el of box.querySelectorAll('*')) {
      const style = getComputedStyle(el)
      if (style.display === 'none' || style.visibility === 'hidden') continue
      const r = el.getBoundingClientRect()
      if (r.width === 0 || r.height === 0) continue
      const overLeft = b.left - r.left
      const overRight = r.right - b.right
      const overTop = b.top - r.top
      const overBottom = r.bottom - b.bottom
      const hitsQr = qrRect ? (r.right > qrRect.left + 1 && r.top < qrRect.bottom && r.bottom > qrRect.top) : false
      if (overLeft > 1.5 || overRight > 1.5 || overTop > 1.5 || overBottom > 1.5 || hitsQr) {
        violations.push({
          cls: String(el.className || el.tagName),
          text: (el.textContent || '').trim().slice(0, 28),
          el: [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)],
          box: [Math.round(b.left), Math.round(b.top), Math.round(b.right), Math.round(b.bottom)],
          hitsQr,
        })
      }
    }
    return {
      ok: violations.length === 0,
      boxW: Math.round(b.width),
      boxH: Math.round(b.height),
      qrLeft: qrRect ? Math.round(qrRect.left) : null,
      violations: violations.slice(0, 8),
    }
  })()`)
  assert.equal(
    report.ok,
    true,
    `${label} (box ${report.boxW}x${report.boxH}, qrLeft=${report.qrLeft}): elements overflowed .game-photo: ${JSON.stringify(report.violations)}`,
  )
  return report
}

test('TV panel stays inside its own box at 1280x720 and 1920x1080 with join panel and 8 long names', { timeout: 90_000 }, async t => {
  const browser = await openBrowser(t)
  if (!browser) {
    t.skip('no Chrome here')
    return
  }

  for (const { label, width, height, narrowBoxPx } of [
    { label: '1280x720', width: 1280, height: 720, narrowBoxPx: 979 },
    { label: '1920x1080', width: 1920, height: 1080, narrowBoxPx: Math.round(979 * 1920 / 1280) },
  ]) {
    await t.test(label, async () => {
      // Start with 7 long-named players so the TV paints the real corner QR + room code on round 1.
      const srv = await startScreenServer(t, { seed: 23, playerCount: 7 })
      const tv = await browser.page({ width, height, url: `${srv.screenUrl}/` })
      await tv.until(`document.body.innerText.includes('Lobby')`, `${label} lobby`)

      // Start Photo Reveal directly through the server (never touches choosing-screen UI copy).
      srv.hub.dispatch({ type: 'set-up', game: 'photo', key: 'photos', value: 'p5' })
      srv.hub.dispatch({ type: 'choose', game: 'photo' })
      assert.ok(srv.hub.dispatch({ type: 'operator-start', game: 'photo', stage: srv.getRoom().getState().stageNumber }).ok)

      // 1) Round 1 (7 players, real join panel visible): check blur & 2-winner non-compact reveal.
      await tv.until(`document.querySelector('.photo-tv-rung.is-now') && !document.getElementById('corner-qr').hidden`, `${label} blur with join panel`)
      await assertInsideOwnBox(tv, `${label} r1 blur join-panel`, { withJoinPanel: true })
      await assertInsideOwnBox(tv, `${label} r1 blur narrow-${narrowBoxPx}px`, { withJoinPanel: true, narrowBoxPx })

      // 8th long-named player joins mid-round so they play round 2 (all 8 long names).
      srv.addPlayer(7)
      const rd1 = srv.getRoom().getState().game.state.roundData
      const r1Idx = little => (little ? rd1.littleChoices : rd1.choices).findIndex(c => c === rd1.name)
      const w1Idx = little => (little ? rd1.littleChoices : rd1.choices).findIndex(c => c !== rd1.name)
      srv.act(srv.bots[0], 'pick', { choice: r1Idx(false) })
      srv.act(srv.bots[1], 'pick', { choice: r1Idx(false) })
      for (let i = 2; i < 7; i++) srv.act(srv.bots[i], 'pick', { choice: w1Idx(srv.bots[i].little) })
      await tv.until(`document.querySelector('.photo-tv-answer') && document.querySelectorAll('.photo-tv-winner').length === 2`, `${label} 2-winner reveal`)
      await assertInsideOwnBox(tv, `${label} reveal-2 full-width`, { withJoinPanel: false })
      await assertInsideOwnBox(tv, `${label} reveal-2 join-panel`, { withJoinPanel: true })
      await assertInsideOwnBox(tv, `${label} reveal-2 narrow-${narrowBoxPx}px`, { withJoinPanel: true, narrowBoxPx })

      // 2) Round 2 (all 8 long-named players): check blur & 8-winner compact reveal, full-width, join-panel, and 979/1280 narrow box.
      srv.advance(6_200)
      await tv.until(`document.getElementById('round-pill')?.textContent === 'Photo 2 of 5' && document.querySelector('.photo-tv-rung.is-now')`, `${label} round 2 blur`)
      await assertInsideOwnBox(tv, `${label} r2 blur full-width`, { withJoinPanel: false })
      await assertInsideOwnBox(tv, `${label} r2 blur join-panel`, { withJoinPanel: true })
      await assertInsideOwnBox(tv, `${label} r2 blur narrow-${narrowBoxPx}px`, { withJoinPanel: true, narrowBoxPx })

      const rd2 = srv.getRoom().getState().game.state.roundData
      const r2Idx = little => (little ? rd2.littleChoices : rd2.choices).findIndex(c => c === rd2.name)
      srv.act(srv.bots[0], 'pick', { choice: r2Idx(false) })
      srv.act(srv.bots[1], 'pick', { choice: r2Idx(false) })
      srv.advance(5_500)
      srv.act(srv.bots[2], 'pick', { choice: r2Idx(false) })
      srv.act(srv.bots[3], 'pick', { choice: r2Idx(false) })
      srv.advance(5_500)
      for (let i = 4; i < srv.bots.length; i++) {
        srv.act(srv.bots[i], 'pick', { choice: r2Idx(srv.bots[i].little) })
      }
      await tv.until(`document.querySelector('.photo-tv-answer') && document.querySelectorAll('.photo-tv-winner').length === 8`, `${label} 8-winner reveal`)
      await assertInsideOwnBox(tv, `${label} reveal-8 full-width`, { withJoinPanel: false })
      await assertInsideOwnBox(tv, `${label} reveal-8 join-panel`, { withJoinPanel: true })
      await assertInsideOwnBox(tv, `${label} reveal-8 narrow-${narrowBoxPx}px`, { withJoinPanel: true, narrowBoxPx })
      if (process.env.PHOTO_BOX_SHOT_DIR) {
        mkdirSync(process.env.PHOTO_BOX_SHOT_DIR, { recursive: true })
        await tv.shot(path.join(process.env.PHOTO_BOX_SHOT_DIR, `tv-reveal-8p-join-${label}.png`))
      }
    })
  }
})
