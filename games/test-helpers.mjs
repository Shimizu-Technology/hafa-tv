// Synthetic test fixtures and assertion helpers for game rule tests.

import assert from 'node:assert/strict'

export function mulberry32(seed) {
  let a = seed >>> 0
  return function random() {
    a = (a + 0x6D2B79F5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function makeKidsPack(id = 'test-kids') {
  return {
    id,
    title: 'Test Pictures',
    kind: 'kids',
    entries: [
      { key: 'item-01', avoid: ['item-02'] },
      { key: 'item-02' },
      { key: 'item-03', avoid: ['item-04'] },
      { key: 'item-04', avoid: ['item-03'] },
      { key: 'item-05' },
      { key: 'item-06' },
      { key: 'item-07' },
      { key: 'item-08' },
      { key: 'item-09' },
      { key: 'item-10' },
      { key: 'item-11' },
      { key: 'item-12' },
      { key: 'item-13' },
      { key: 'item-14' },
    ],
  }
}

export function makeWordsPack(id = 'test-words') {
  return {
    id,
    title: 'Test Words',
    kind: 'words',
    entries: [
      { key: 'word-01', word: 'Alpha', avoid: ['word-02'] },
      { key: 'word-02', word: 'Beta' },
      { key: 'word-03', word: 'Gamma', avoid: ['word-04'] },
      { key: 'word-04', word: 'Delta', avoid: ['word-03'] },
      { key: 'word-05', word: 'Epsilon' },
      { key: 'word-06', word: 'Zeta' },
      { key: 'word-07', word: 'Eta' },
      { key: 'word-08', word: 'Theta' },
      { key: 'word-09', word: 'Iota' },
      { key: 'word-10', word: 'Kappa' },
      { key: 'word-11', word: 'Lambda' },
      { key: 'word-12', word: 'Mu' },
      { key: 'word-13', word: 'Nu' },
      { key: 'word-14', word: 'Xi' },
    ],
  }
}

export function collectKeys(obj, prefix = '', out = []) {
  if (!obj || typeof obj !== 'object') return out
  if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length; i++) {
      collectKeys(obj[i], `${prefix}[${i}]`, out)
    }
    return out
  }
  for (const [k, v] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${k}` : k
    out.push({ key: k, path, value: v })
    collectKeys(v, path, out)
  }
  return out
}

// Verifies a view never leaks raw *At timestamps, token hashes, or secrets.
export function assertViewSafe(view, { role, isDrawer = false, stage = view.stage, packKind = view.packKind, secretPromptKey = null, secretAnswerIndex = null } = {}) {
  const entries = collectKeys(view)
  for (const { key, path, value } of entries) {
    assert.ok(!/At$/.test(key), `View leaked raw timestamp key "${path}"`)
    assert.ok(key !== 'tokenHash' && key !== 'removedTokenHashes', `View leaked token key "${path}"`)
    if (role === 'player') {
      assert.ok(key !== 'drawing' && key !== 'lines', `Phone view leaked drawing key "${path}"`)
      assert.ok(key !== 'preloadKey', `Phone view leaked preloadKey "${path}"`)
      assert.ok(key !== 'responses', `Phone view leaked responses "${path}"`)
      if (stage !== 'reveal') {
        assert.ok(key !== 'answerIndex', `Phone view leaked answerIndex before reveal at "${path}"`)
        assert.ok(key !== 'correct', `Phone view leaked correct flag before reveal at "${path}"`)
        assert.ok(key !== 'pendingPoints' && key !== 'roundPoints' && key !== 'ownPoints', `Phone view leaked points before reveal at "${path}"`)
        if (!isDrawer) {
          assert.ok(key !== 'promptKey' && key !== 'prompt' && key !== 'promptWord', `Non-drawer phone view leaked prompt at "${path}"`)
          if (packKind === 'words' && secretPromptKey !== null) {
            assert.notEqual(value, secretPromptKey, `Word-pack phone view leaked picture key "${secretPromptKey}" at "${path}"`)
          }
        }
      }
    }
  }
  if (role === 'player' && stage !== 'reveal' && !isDrawer && packKind === 'words' && Array.isArray(view.choices)) {
    for (const c of view.choices) {
      assert.equal(Object.hasOwn(c, 'key'), false, 'Word-pack phone choice must not include picture key')
    }
  }
  if (secretAnswerIndex !== null && role === 'player' && stage !== 'reveal') {
    assert.equal(Object.hasOwn(view, 'answerIndex'), false)
  }
}

// Verifies emitted room events never contain unrevealed answer indices, prompt keys, or choices.
export function assertEventsSafe(events) {
  for (const ev of events) {
    const keys = collectKeys(ev)
    for (const { key, path } of keys) {
      assert.ok(key !== 'answerIndex', `Event leaked answerIndex at ${path}`)
      assert.ok(key !== 'promptKey', `Event leaked promptKey at ${path}`)
      assert.ok(key !== 'tokenHash', `Event leaked tokenHash at ${path}`)
      assert.ok(key !== 'correct', `Event leaked correct at ${path}`)
      assert.ok(key !== 'choice', `Event leaked player choice at ${path}`)
    }
  }
}
