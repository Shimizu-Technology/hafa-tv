// How Quick Hands is played by the bots of games/try (simulate.mjs and play.mjs).
// Not a test file and never served.

import { BY_ID } from './challenges.mjs'
import { scoreResult } from './rules.mjs'

export default {
  length: [25, 180],

  pace: { play: [1.3, 3.2] },

  look: view => view.phase,

  choose({ view, state, id, me }) {
    if (view.phase !== 'play' || view.mine !== null) return null
    const ch = BY_ID[view.challenge.id]
    if (ch.dontTouch) {
      // Most people keep their hands off; occasionally somebody slips and taps!
      return !me.knows() && me.chance(0.45) ? ['fail', { ms: 900 + me.pick(1200) }] : null
    }
    if (!me.knows() && me.chance(0.5)) return null
    const min = ch.minMs + 120
    const max = Math.max(min + 200, view.limitMs - 150)
    const share = me.typeName === 'good' ? 0.25 + me.pick(25) / 100
      : me.typeName === 'slow' ? 0.65 + me.pick(30) / 100
      : 0.38 + me.pick(35) / 100
    const ms = Math.round(Math.min(max, Math.max(min, view.limitMs * share)))
    return ['done', { ms }]
  },

  async press(hand, action, _fields, view) {
    if (view.phase !== 'play') return
    const page = hand.page
    const ch = view.challenge
    if (!ch) return

    if (action === 'fail') {
      await hand.tap('.quick-dont-btn').catch(() => {})
      return
    }

    // Play the real interactive controls on the phone page for each of the 22 challenges!
    const tapEach = async selector => {
      const loc = page.locator(selector)
      const count = await loc.count()
      for (let i = 0; i < count; i++) {
        await loc.nth(i).click({ timeout: 1200 }).catch(() => {})
      }
    }
    const tapWhileAny = async (selector, max = 8) => {
      const loc = page.locator(selector)
      for (let i = 0; i < max; i++) {
        if ((await loc.count()) === 0) break
        await loc.first().click({ timeout: 1200 }).catch(() => {})
      }
    }

    switch (ch.id) {
      case 'odd-one':
      case 'count-tap':
      case 'match-shadow':
      case 'put-hat':
        await page.locator('[data-quick-right="1"]').first().click({ timeout: 2500 }).catch(() => {})
        break
      case 'follow-shell':
      case 'spot-missing':
        await page.locator('[data-quick-right="1"]:not([disabled])').first().click({ timeout: 3000 }).catch(() => {})
        break
      case 'connect-pair':
        await tapEach('[data-quick-right="1"]')
        break
      case 'switch-all':
        await tapWhileAny('[data-quick-right="1"]', 5)
        break
      case 'whack-crab':
        for (let i = 0; i < ch.hits; i++) {
          await page.locator('[data-quick-right="1"]').first().click({ timeout: 1500 }).catch(() => {})
        }
        break
      case 'pop-bubbles':
        await tapWhileAny('.quick-bubble:not(.is-popped)', 6)
        break
      case 'clear-sand': {
        const loc = page.locator('.quick-puff:not(.is-gone)')
        for (let i = 0; i < 6; i++) {
          if ((await loc.count()) === 0) break
          await loc.last().click({ timeout: 1200 }).catch(() => {})
        }
        break
      }
      case 'size-order':
        for (let rank = 0; rank < ch.order.length; rank++) {
          await page.locator(`[data-quick-rank="${rank}"]`).first().click({ timeout: 1200 }).catch(() => {})
        }
        break
      case 'trace-path':
        for (let step = 0; step < ch.points.length; step++) {
          await page.locator(`[data-quick-node="${step}"]`).first().click({ timeout: 1200 }).catch(() => {})
        }
        break
      case 'rhythm-copy':
        await page.locator('.quick-pad:not([disabled])').first().waitFor({ timeout: 2500 }).catch(() => {})
        for (const pad of ch.seq) {
          await page.locator(`[data-quick-pad="${pad}"]`).first().click({ timeout: 1200 }).catch(() => {})
        }
        break
      case 'crack-coconut':
        for (let i = 0; i < ch.taps; i++) {
          await page.locator('.quick-crack-btn').click({ timeout: 1200 }).catch(() => {})
        }
        break
      case 'turn-upright': {
        const turns = (4 - ((ch.startAngle / 90) % 4)) % 4
        for (let i = 0; i < turns; i++) {
          await page.locator('.quick-turn-btn').click({ timeout: 1200 }).catch(() => {})
        }
        break
      }
      case 'swipe-fly':
        for (let i = 0; i < ch.swats; i++) {
          const bug = page.locator('.quick-swat-bug')
          const box = await bug.boundingBox().catch(() => null)
          const arenaBox = await page.locator('.quick-arena').boundingBox().catch(() => null)
          if (box && arenaBox) {
            const cx = (box.x + box.width / 2 - arenaBox.x) / arenaBox.width
            const cy = (box.y + box.height / 2 - arenaBox.y) / arenaBox.height
            const x1 = Math.max(0.08, cx - 0.22)
            const x2 = Math.min(0.92, cx + 0.22)
            await hand.drag('.quick-arena', [[x1, cy], [x2, cy]], 140).catch(() => {})
          } else {
            await bug.click({ timeout: 1200 }).catch(() => {})
          }
        }
        break
      case 'swipe-direction': {
        const vec = {
          right: [[0.25, 0.5], [0.8, 0.5]],
          left: [[0.75, 0.5], [0.2, 0.5]],
          up: [[0.5, 0.78], [0.5, 0.22]],
          down: [[0.5, 0.22], [0.5, 0.78]],
        }
        for (const dir of ch.dirs) {
          await hand.drag('.quick-arena', vec[dir], 160).catch(() => {})
        }
        break
      }
      case 'drag-sea': {
        const pts = ch.seaSide === 'right' ? [[0.22, 0.5], [0.82, 0.5]] : [[0.78, 0.5], [0.18, 0.5]]
        await hand.drag('.quick-arena', pts, 240).catch(() => {})
        break
      }
      case 'fill-coconut': {
        const target = (ch.lo + ch.hi) / 200
        await hand.hold('.quick-hold-btn', Math.round(ch.fillMs * target)).catch(() => {})
        break
      }
      case 'wave-ring':
        await page.locator('.quick-timing-btn[data-in-zone="1"]').waitFor({ timeout: 2600 }).catch(() => {})
        await page.locator('.quick-timing-btn').click({ timeout: 1200 }).catch(() => {})
        break
      default:
        break
    }
  },

  secrets(state) {
    // No player's result or rival outcome leaks during play.
    return state.phase === 'play' ? [{ field: 'reveal' }, { field: 'gains' }] : []
  },

  points(state, before) {
    if (state.phase !== 'reveal') return null
    if (!before || before.phase !== 'play') return undefined
    const ch = BY_ID[state.challengeId]
    const isLast = state.q === state.total - 1
    const due = {}
    for (const row of state.reveal.rows) {
      if (row.rival) continue
      const limitMs = state.limits[row.id] ?? state.normalLimit
      const scored = scoreResult({
        ok: row.ok,
        ms: row.ms,
        minMs: ch.minMs,
        limitMs,
        speedWindowMs: state.normalLimit,
        dontTouch: Boolean(ch.dontTouch),
        streakAfter: row.streak,
        isLast,
      })
      if (scored.pts > 0) due[row.id] = scored.pts
    }
    return due
  },
}
