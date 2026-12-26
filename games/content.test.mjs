import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  ContentError,
  DEFAULT_ART_DIR,
  DEFAULT_PACKS_DIR,
  MAX_SVG_BYTES,
  MAX_TOTAL_SVG_BYTES,
  PALETTE,
  loadContent,
  validateSvg,
} from './content.mjs'
import { DEFAULT_AVATARS, pickQuestionChoices } from './packs.mjs'
import { createRoom } from './room.mjs'
import { assertEventsSafe, assertViewSafe, mulberry32 } from './test-helpers.mjs'
import { loadWords } from './words/words.mjs'

const EXPECTED_KIDS_KEYS = [
  'dog', 'cat', 'fish', 'turtle', 'crab', 'chicken', 'pig', 'butterfly',
  'banana', 'coconut', 'mango', 'egg', 'sun', 'moon', 'star', 'rainbow',
  'flower', 'tree', 'house', 'boat', 'car', 'ball', 'shoe', 'umbrella',
]

const MINIMAL_VALID_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256"><circle cx="128" cy="128" r="80" fill="#FFD13B" stroke="#1A2332" stroke-width="10"/></svg>'

function withTempContentDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hafa-games-content-'))
  const artDir = path.join(dir, 'art')
  const packsDir = path.join(dir, 'packs')
  fs.mkdirSync(artDir)
  fs.mkdirSync(packsDir)
  try {
    return fn({ dir, artDir, packsDir })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

function populateMinimalValidFixture(artDir, packsDir, itemCount = 12) {
  for (const avatar of DEFAULT_AVATARS) {
    fs.writeFileSync(path.join(artDir, `${avatar}.svg`), MINIMAL_VALID_SVG)
  }
  const entries = []
  for (let i = 1; i <= itemCount; i++) {
    const key = `pic-${String(i).padStart(2, '0')}`
    fs.writeFileSync(path.join(artDir, `${key}.svg`), MINIMAL_VALID_SVG)
    entries.push({ key, avoid: [] })
  }
  fs.writeFileSync(
    path.join(packsDir, 'kids.json'),
    JSON.stringify({ id: 'kids', title: 'Pictures', kind: 'kids', entries }, null, 2),
  )
}

test('real repo art and kids pack pass startup validation with exact 1-to-1 key coverage', () => {
  const content = loadContent()

  assert.equal(content.rejectedPacks.length, 0)
  assert.deepEqual(content.avatars, DEFAULT_AVATARS)
  assert.equal(content.kidsPack.id, 'kids')
  assert.equal(content.kidsPack.kind, 'kids')
  assert.equal(content.packs[0].id, 'kids')

  const kidsKeys = content.kidsPack.entries.map(e => e.key)
  assert.deepEqual([...kidsKeys].sort(), [...EXPECTED_KIDS_KEYS].sort())

  // Players and pack keys must be completely disjoint.
  const avatarSet = new Set(DEFAULT_AVATARS)
  for (const key of kidsKeys) {
    assert.equal(avatarSet.has(key), false, `Pack key "${key}" overlaps player avatars`)
  }

  // Exact bijection: every SVG file is an avatar, in kids.json, shows how to play, or is used by imposter/charades words.
  const words = loadWords()
  const wordKeys = [
    ...Object.values(words.imposter.pictures),
    ...words.charades.pictures,
  ]
  const howToKeys = ['thumb', ...['card', 'choices', 'dial', 'draw', 'people', 'tap', 'write'].map(shows => `phone-${shows}`)].map(name => `how-${name}`)
  const expectedAllKeys = new Set([...kidsKeys, ...wordKeys, ...howToKeys, ...DEFAULT_AVATARS])
  const diskSvgKeys = new Set(
    fs.readdirSync(DEFAULT_ART_DIR)
      .filter(f => f.endsWith('.svg'))
      .map(f => f.slice(0, -4)),
  )
  assert.ok(expectedAllKeys.size >= 36 + 48, `Expected at least 84 SVGs, got ${expectedAllKeys.size}`)
  assert.deepEqual([...diskSvgKeys].sort(), [...expectedAllKeys].sort())
  assert.deepEqual([...content.art.keys()].sort(), [...expectedAllKeys].sort())

  // Size limits enforced for every file and overall, and all colors come from the shared palette.
  const paletteColors = new Set(Object.values(PALETTE).map(c => c.toUpperCase()))
  assert.ok(content.totalArtBytes > 0 && content.totalArtBytes <= MAX_TOTAL_SVG_BYTES)
  for (const [key, bytes] of content.artBytes) {
    assert.ok(bytes > 0 && bytes <= MAX_SVG_BYTES, `${key}.svg is ${bytes} bytes`)
    const svg = content.art.get(key)
    for (const match of svg.matchAll(/#[0-9a-fA-F]{3,6}/g)) {
      assert.ok(paletteColors.has(match[0].toUpperCase()), `${key}.svg uses undocumented color ${match[0]}`)
    }
  }

  // Symmetric avoid pairs in kids.json itself (not only after validatePack symmetrizes).
  const rawKids = JSON.parse(fs.readFileSync(path.join(DEFAULT_PACKS_DIR, 'kids.json'), 'utf8'))
  const rawAvoid = new Map(rawKids.entries.map(e => [e.key, new Set(e.avoid ?? [])]))
  for (const [a, set] of rawAvoid) {
    for (const b of set) {
      assert.ok(rawAvoid.get(b)?.has(a), `Expected symmetric avoid pair "${a}" <-> "${b}" in kids.json`)
    }
  }

  // Required confusing pairs are avoided in both directions.
  const requiredAvoidPairs = [
    ['sun', 'star'],
    ['dog', 'pig'],
    ['fish', 'crab'],
  ]
  for (const [a, b] of requiredAvoidPairs) {
    assert.ok(content.kidsPack.avoidMap.get(a).includes(b), `${a} must avoid ${b}`)
    assert.ok(content.kidsPack.avoidMap.get(b).includes(a), `${b} must avoid ${a}`)
  }

  // Every entry produces 4 fair choices never pairing avoided keys.
  const rng = mulberry32(12345)
  for (const entry of content.kidsPack.entries) {
    const blocked = new Set(content.kidsPack.avoidMap.get(entry.key))
    for (let i = 0; i < 20; i++) {
      const { choices, answerIndex } = pickQuestionChoices(content.kidsPack, entry.key, rng)
      assert.equal(choices.length, 4)
      assert.equal(choices[answerIndex].key, entry.key)
      for (const c of choices) {
        assert.equal(blocked.has(c.key), false, `"${entry.key}" paired with avoided "${c.key}"`)
        assert.ok(content.art.has(c.key))
      }
    }
  }
})

test('validateSvg refuses every forbidden element, attribute, reference, construct, and size limit', () => {
  assert.equal(validateSvg(MINIMAL_VALID_SVG).ok, true)

  const wrap = (inner, rootAttrs = 'xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"') =>
    `<svg ${rootAttrs}>${inner}</svg>`

  const forbiddenCases = [
    ['script element', wrap('<script>alert(1)</script><circle cx="10" cy="10" r="5"/>'), 'forbidden-element'],
    ['uppercase SCRIPT', wrap('<SCRIPT>alert(1)</SCRIPT><circle cx="10" cy="10" r="5"/>'), 'forbidden-element'],
    ['style element', wrap('<style>circle{fill:red}</style><circle cx="10" cy="10" r="5"/>'), 'forbidden-element'],
    ['anchor link element', wrap('<a href="https://example.com"><circle cx="10" cy="10" r="5"/></a>'), 'forbidden-element'],
    ['image element', wrap('<image href="data:image/png;base64,AAAA" width="10" height="10"/>'), 'forbidden-element'],
    ['use element', wrap('<use href="#x"/>'), 'forbidden-element'],
    ['defs element', wrap('<defs><linearGradient id="g"/></defs><circle cx="10" cy="10" r="5"/>'), 'forbidden-element'],
    ['foreignObject element', wrap('<foreignObject width="10" height="10"></foreignObject>'), 'forbidden-element'],
    ['text element (lettering)', wrap('<text x="10" y="10">Hi</text><circle cx="10" cy="10" r="5"/>'), 'forbidden-element'],
    ['animate element', wrap('<circle cx="10" cy="10" r="5"><animate attributeName="r" to="20"/></circle>'), 'forbidden-element'],
    ['filter element', wrap('<filter id="f"/><circle cx="10" cy="10" r="5"/>'), 'forbidden-element'],
    ['polyline element', wrap('<polyline points="0,0 10,10"/>'), 'forbidden-element'],
    ['nested svg', wrap('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><circle cx="10" cy="10" r="5"/></svg>'), 'nested-svg'],
    ['onload handler', wrap('<circle cx="10" cy="10" r="5" onload="alert(1)"/>'), 'forbidden-attribute'],
    ['onclick handler', wrap('<circle cx="10" cy="10" r="5" onclick="alert(1)"/>'), 'forbidden-attribute'],
    ['inline style attr', wrap('<circle cx="10" cy="10" r="5" style="fill:red"/>'), 'forbidden-attribute'],
    ['href attr', wrap('<circle cx="10" cy="10" r="5" href="https://example.com"/>'), 'forbidden-attribute'],
    ['xlink:href attr', wrap('<circle cx="10" cy="10" r="5" xlink:href="https://example.com"/>'), 'forbidden-attribute'],
    ['class attr', wrap('<circle cx="10" cy="10" r="5" class="foo"/>'), 'forbidden-attribute'],
    ['id attr', wrap('<circle cx="10" cy="10" r="5" id="foo"/>'), 'forbidden-attribute'],
    ['duplicate attr', wrap('<circle cx="10" cx="20" cy="10" r="5"/>'), 'duplicate-attribute'],
    ['url() reference in fill', wrap('<circle cx="10" cy="10" r="5" fill="url(#g)"/>'), 'forbidden-reference'],
    ['external url() in fill', wrap('<circle cx="10" cy="10" r="5" fill="url(https://example.com/a.svg#g)"/>'), 'forbidden-reference'],
    ['data: URI in attr', wrap('<path d="data:text/html,hi"/>'), 'forbidden-reference'],
    ['javascript: URI in attr', wrap('<path d="javascript:alert(1)"/>'), 'forbidden-reference'],
    ['http: URI in attr', wrap('<path d="http://example.com"/>'), 'forbidden-reference'],
    ['DOCTYPE declaration', `<!DOCTYPE svg>${MINIMAL_VALID_SVG}`, 'forbidden-construct'],
    ['ENTITY declaration', `<!DOCTYPE svg [<!ENTITY a "b">]>${MINIMAL_VALID_SVG}`, 'forbidden-construct'],
    ['XML comment', wrap('<!-- hidden --><circle cx="10" cy="10" r="5"/>'), 'forbidden-construct'],
    ['CDATA section', wrap('<![CDATA[x]]><circle cx="10" cy="10" r="5"/>'), 'forbidden-construct'],
    ['processing instruction', `<?xml-stylesheet type="text/css" href="x.css"?>${MINIMAL_VALID_SVG}`, 'forbidden-construct'],
    ['XML entity / ampersand', wrap('<circle cx="10" cy="10" r="5" fill="&#x23;fff"/>'), 'forbidden-entity'],
    ['text node inside g', wrap('<g>Hello<circle cx="10" cy="10" r="5"/></g>'), 'forbidden-text'],
    ['control char NUL', `${MINIMAL_VALID_SVG}\0`, 'invalid-svg-syntax'],
    ['empty string', '   ', 'svg-empty'],
    ['no drawable shapes', wrap('<g></g>'), 'empty-svg'],
    ['wrong root element', '<g><circle cx="10" cy="10" r="5"/></g>', 'invalid-root'],
    ['missing xmlns', wrap('<circle cx="10" cy="10" r="5"/>', 'viewBox="0 0 256 256"'), 'invalid-xmlns'],
    ['wrong xmlns', wrap('<circle cx="10" cy="10" r="5"/>', 'xmlns="http://example.com" viewBox="0 0 256 256"'), 'invalid-xmlns'],
    ['missing viewBox', wrap('<circle cx="10" cy="10" r="5"/>', 'xmlns="http://www.w3.org/2000/svg"'), 'invalid-viewbox'],
    ['wrong viewBox', wrap('<circle cx="10" cy="10" r="5"/>', 'xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"'), 'invalid-viewbox'],
    ['wrong width', wrap('<circle cx="10" cy="10" r="5"/>', 'xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="512"'), 'invalid-dimensions'],
    ['wrong height', wrap('<circle cx="10" cy="10" r="5"/>', 'xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" height="100"'), 'invalid-dimensions'],
    ['unsupported transform matrix', wrap('<circle cx="10" cy="10" r="5" transform="matrix(1 0 0 1 0 0)"/>'), 'invalid-attribute-value'],
    ['non-hex color name', wrap('<circle cx="10" cy="10" r="5" fill="red"/>'), 'invalid-attribute-value'],
    ['negative radius', wrap('<circle cx="10" cy="10" r="-5"/>'), 'invalid-attribute-value'],
    ['mismatched closing tag', wrap('<g><circle cx="10" cy="10" r="5"/></path>'), 'invalid-svg-syntax'],
    ['trailing root element', `${MINIMAL_VALID_SVG}<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><circle cx="1" cy="1" r="1"/></svg>`, 'invalid-svg-syntax'],
  ]

  for (const [label, svg, expectedCode] of forbiddenCases) {
    const res = validateSvg(svg)
    assert.equal(res.ok, false, `Expected "${label}" to be refused`)
    assert.equal(res.code, expectedCode, `Unexpected code for "${label}": got ${res.code} (${res.reason})`)
  }

  // Exact 8 KB boundary accepted; 8 KB + 1 byte refused.
  const basePrefix = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><circle cx="128" cy="128" r="50"/>'
  const baseSuffix = '</svg>'
  const padExact = ' '.repeat(MAX_SVG_BYTES - Buffer.byteLength(basePrefix + baseSuffix, 'utf8'))
  assert.equal(validateSvg(basePrefix + padExact + baseSuffix).ok, true)
  const over = validateSvg(`${basePrefix}${padExact} ${baseSuffix}`)
  assert.equal(over.ok, false)
  assert.equal(over.code, 'svg-too-large')
})

test('loadContent refuses invalid SVGs, symlinks, oversized totals, and missing avatar art', () => {
  // Script, style, or link SVG anywhere in artDir stops startup.
  for (const [name, badSvg, expectedCode] of [
    ['evil-script.svg', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><script>alert(1)</script><circle cx="10" cy="10" r="5"/></svg>', 'forbidden-element'],
    ['evil-link.svg', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><a href="https://example.com"><circle cx="10" cy="10" r="5"/></a></svg>', 'forbidden-element'],
    ['evil-style.svg', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><style>circle{fill:red}</style><circle cx="10" cy="10" r="5"/></svg>', 'forbidden-element'],
  ]) {
    withTempContentDir(({ artDir, packsDir }) => {
      populateMinimalValidFixture(artDir, packsDir)
      fs.writeFileSync(path.join(artDir, name), badSvg)
      assert.throws(
        () => loadContent({ artDir, packsDir }),
        err => err instanceof ContentError && err.code === expectedCode,
      )
    })
  }

  // Symlink in artDir is refused.
  withTempContentDir(({ dir, artDir, packsDir }) => {
    populateMinimalValidFixture(artDir, packsDir)
    const outside = path.join(dir, 'outside.svg')
    fs.writeFileSync(outside, MINIMAL_VALID_SVG)
    fs.unlinkSync(path.join(artDir, 'pic-01.svg'))
    fs.symlinkSync(outside, path.join(artDir, 'pic-01.svg'))
    assert.throws(
      () => loadContent({ artDir, packsDir }),
      err => err instanceof ContentError && err.code === 'invalid-art-file',
    )
  })

  // Missing required avatar stops startup.
  withTempContentDir(({ artDir, packsDir }) => {
    populateMinimalValidFixture(artDir, packsDir)
    fs.unlinkSync(path.join(artDir, 'avatar-12.svg'))
    assert.throws(
      () => loadContent({ artDir, packsDir }),
      err => err instanceof ContentError && err.code === 'missing-avatar-art',
    )
  })

  // Exceeding 400 KB total SVG limit stops startup (tested at real 400 KB limit: 51 * 8100 bytes > 409600).
  withTempContentDir(({ artDir, packsDir }) => {
    populateMinimalValidFixture(artDir, packsDir)
    const basePrefix = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><circle cx="128" cy="128" r="50"/>'
    const baseSuffix = '</svg>'
    const bigValidSvg = basePrefix + ' '.repeat(8100 - (basePrefix.length + baseSuffix.length)) + baseSuffix
    for (let i = 1; i <= 51; i++) {
      fs.writeFileSync(path.join(artDir, `bulk-${String(i).padStart(2, '0')}.svg`), bigValidSvg)
    }
    assert.throws(
      () => loadContent({ artDir, packsDir }),
      err => err instanceof ContentError && err.code === 'art-total-too-large',
    )
  })
})

test('bad optional packs are left out with reasons while valid packs load', () => {
  withTempContentDir(({ artDir, packsDir }) => {
    populateMinimalValidFixture(artDir, packsDir, 12)

    // One valid optional word pack.
    const validWords = {
      id: 'island-words',
      title: 'Island Words',
      kind: 'words',
      entries: Array.from({ length: 12 }, (_, idx) => ({
        key: `pic-${String(idx + 1).padStart(2, '0')}`,
        word: `Word ${idx + 1}`,
        avoid: [],
      })),
    }
    fs.writeFileSync(path.join(packsDir, 'island-words.json'), JSON.stringify(validWords, null, 2))

    // Bad optional packs of different kinds.
    fs.writeFileSync(path.join(packsDir, 'broken-json.json'), '{ not valid json')
    fs.writeFileSync(
      path.join(packsDir, 'too-short.json'),
      JSON.stringify({ id: 'too-short', title: 'Short', kind: 'kids', entries: [{ key: 'pic-01' }] }),
    )
    fs.writeFileSync(
      path.join(packsDir, 'missing-art.json'),
      JSON.stringify({
        id: 'missing-art',
        title: 'Missing Art',
        kind: 'kids',
        entries: [
          ...Array.from({ length: 11 }, (_, idx) => ({ key: `pic-${String(idx + 1).padStart(2, '0')}` })),
          { key: 'no-such-picture' },
        ],
      }),
    )
    fs.writeFileSync(
      path.join(packsDir, 'wrong-id.json'),
      JSON.stringify({
        id: 'different-id',
        title: 'Mismatch',
        kind: 'kids',
        entries: Array.from({ length: 12 }, (_, idx) => ({ key: `pic-${String(idx + 1).padStart(2, '0')}` })),
      }),
    )
    fs.writeFileSync(
      path.join(packsDir, 'uses-avatar.json'),
      JSON.stringify({
        id: 'uses-avatar',
        title: 'Uses Avatar',
        kind: 'kids',
        entries: [
          ...Array.from({ length: 11 }, (_, idx) => ({ key: `pic-${String(idx + 1).padStart(2, '0')}` })),
          { key: 'avatar-01' },
        ],
      }),
    )

    const loaded = loadContent({ artDir, packsDir })
    assert.deepEqual(loaded.packs.map(p => p.id), ['kids', 'island-words'])
    assert.equal(loaded.packsById.has('kids'), true)
    assert.equal(loaded.packsById.has('island-words'), true)

    const byFile = new Map(loaded.rejectedPacks.map(r => [r.file, r]))
    assert.equal(byFile.size, 5)
    assert.equal(byFile.get('broken-json.json').code, 'invalid-json')
    assert.equal(byFile.get('too-short.json').code, 'too-few-entries')
    assert.equal(byFile.get('missing-art.json').code, 'missing-art')
    assert.equal(byFile.get('wrong-id.json').code, 'pack-id-mismatch')
    assert.equal(byFile.get('uses-avatar.json').code, 'avatar-key-in-pack')
    for (const rej of loaded.rejectedPacks) {
      assert.ok(typeof rej.reason === 'string' && rej.reason.length > 0)
    }
  })
})

test('a missing or invalid kids pack refuses to start', () => {
  // Missing kids.json
  withTempContentDir(({ artDir, packsDir }) => {
    populateMinimalValidFixture(artDir, packsDir)
    fs.unlinkSync(path.join(packsDir, 'kids.json'))
    assert.throws(
      () => loadContent({ artDir, packsDir }),
      err => err instanceof ContentError && err.code === 'missing-kids-pack',
    )
  })

  // Broken JSON in kids.json
  withTempContentDir(({ artDir, packsDir }) => {
    populateMinimalValidFixture(artDir, packsDir)
    fs.writeFileSync(path.join(packsDir, 'kids.json'), '{broken')
    assert.throws(
      () => loadContent({ artDir, packsDir }),
      err => err instanceof ContentError && err.code === 'bad-kids-pack',
    )
  })

  // kids.json references missing art
  withTempContentDir(({ artDir, packsDir }) => {
    populateMinimalValidFixture(artDir, packsDir)
    fs.unlinkSync(path.join(artDir, 'pic-05.svg'))
    assert.throws(
      () => loadContent({ artDir, packsDir }),
      err => err instanceof ContentError && err.code === 'bad-kids-pack' && err.details.code === 'missing-art',
    )
  })

  // kids.json has wrong kind
  withTempContentDir(({ artDir, packsDir }) => {
    populateMinimalValidFixture(artDir, packsDir)
    const raw = JSON.parse(fs.readFileSync(path.join(packsDir, 'kids.json'), 'utf8'))
    raw.kind = 'words'
    raw.entries = raw.entries.map((e, i) => ({ ...e, word: `Word ${i + 1}` }))
    fs.writeFileSync(path.join(packsDir, 'kids.json'), JSON.stringify(raw))
    assert.throws(
      () => loadContent({ artDir, packsDir }),
      err => err instanceof ContentError && err.code === 'bad-kids-pack' && err.details.code === 'invalid-kids-pack-kind',
    )
  })

  // kids.json fails validatePack (unknown avoid key)
  withTempContentDir(({ artDir, packsDir }) => {
    populateMinimalValidFixture(artDir, packsDir)
    const raw = JSON.parse(fs.readFileSync(path.join(packsDir, 'kids.json'), 'utf8'))
    raw.entries[0].avoid = ['does-not-exist']
    fs.writeFileSync(path.join(packsDir, 'kids.json'), JSON.stringify(raw))
    assert.throws(
      () => loadContent({ artDir, packsDir }),
      err => err instanceof ContentError && err.code === 'bad-kids-pack' && err.details.code === 'unknown-avoid-key',
    )
  })
})

test('real kids pack plays a full 8-question Picture Match-Up game through room.mjs with seeded RNG', () => {
  const content = loadContent()
  const rng = mulberry32(20260506)
  let now = 1_000

  const room = createRoom({
    now,
    random: rng,
    packs: content.packs,
    avatars: content.avatars,
  })
  const code = room.getState().code

  const players = [
    { tokenHash: 'tok-host', avatar: 'avatar-01' },
    { tokenHash: 'tok-two', avatar: 'avatar-06' },
    { tokenHash: 'tok-three', avatar: 'avatar-12' },
  ]

  for (const p of players) {
    const joined = room.dispatch({ type: 'join', code, tokenHash: p.tokenHash, avatar: p.avatar }, now, rng)
    assert.equal(joined.ok, true)
    assertEventsSafe(joined.events)
    now += 100
  }

  const started = room.dispatch({
    type: 'start-game',
    tokenHash: players[0].tokenHash,
    game: 'match',
    packId: 'kids',
    stage: room.getState().stageNumber,
  }, now, rng)
  assert.equal(started.ok, true)
  assertEventsSafe(started.events)

  const seenPromptKeys = new Set()

  for (let q = 0; q < 8; q++) {
    // Advance from get-ready to question.
    const readyDeadline = room.nextDeadline()
    assert.ok(readyDeadline !== null)
    now = readyDeadline
    const toQuestion = room.tick(now, rng)
    assert.equal(toQuestion.ok, true)
    assertEventsSafe(toQuestion.events)

    const state = room.getState()
    assert.equal(state.game.stage, 'question')
    const promptKey = state.game.question.promptKey
    assert.ok(content.art.has(promptKey), `Missing art for prompt "${promptKey}"`)
    assert.equal(seenPromptKeys.has(promptKey), false, `Repeated prompt "${promptKey}"`)
    seenPromptKeys.add(promptKey)

    const tvView = room.view({ role: 'tv' }, now)
    assertViewSafe(tvView, { role: 'tv' })
    assert.equal(tvView.promptKey, promptKey)

    const answerIndex = state.game.question.answerIndex
    const stageNum = state.stageNumber

    // Check every player's phone view: safe, 4 choices with real art, never pairing avoided keys.
    const avoided = new Set(content.kidsPack.avoidMap.get(promptKey))
    for (const p of players) {
      const phoneView = room.view({ role: 'player', tokenHash: p.tokenHash }, now)
      assertViewSafe(phoneView, { role: 'player', stage: 'question', packKind: 'kids', secretAnswerIndex: answerIndex })
      assert.equal(phoneView.choices.length, 4)
      for (const c of phoneView.choices) {
        assert.ok(content.art.has(c.key), `Missing art for choice "${c.key}"`)
        assert.equal(avoided.has(c.key), false, `Avoided pair shown: "${promptKey}" with "${c.key}"`)
      }
    }

    // Player 1 gets it right on try 1 (10 pts); Player 2 makes 1 wrong tap then gets it right (6 pts);
    // Player 3 gets it right on try 1 (10 pts).
    now += 500
    const wrongIndex = (answerIndex + 1) % 4
    const p2Wrong = room.dispatch({ type: 'answer', tokenHash: players[1].tokenHash, stage: stageNum, choice: wrongIndex }, now, rng)
    assert.equal(p2Wrong.ok, true)
    assertEventsSafe(p2Wrong.events)

    now += 500
    for (const p of players) {
      const ans = room.dispatch({ type: 'answer', tokenHash: p.tokenHash, stage: stageNum, choice: answerIndex }, now, rng)
      assert.equal(ans.ok, true)
      assertEventsSafe(ans.events)
      now += 100
    }

    // All connected players finished -> room moved straight to reveal.
    assert.equal(room.getState().game.stage, 'reveal')
    const revealView = room.view({ role: 'player', tokenHash: players[0].tokenHash }, now)
    assertViewSafe(revealView, { role: 'player', stage: 'reveal', packKind: 'kids' })
    assert.equal(revealView.answerIndex, answerIndex)

    // Advance past reveal to next question or results.
    now = room.nextDeadline()
    const afterReveal = room.tick(now, rng)
    assert.equal(afterReveal.ok, true)
    assertEventsSafe(afterReveal.events)
  }

  assert.equal(seenPromptKeys.size, 8)
  assert.equal(room.getState().status, 'results')
  const finalTv = room.view({ role: 'tv' }, now)
  assertViewSafe(finalTv, { role: 'tv' })
  assert.equal(finalTv.standings.length, 3)
  assert.deepEqual(finalTv.standings.map(s => s.score), [80, 80, 48])
})

test('real kids pack also runs a Draw and Guess turn cleanly through room.mjs', () => {
  const content = loadContent()
  const rng = mulberry32(987654)
  let now = 5_000

  const room = createRoom({
    now,
    random: rng,
    packs: content.packs,
    avatars: content.avatars,
  })
  const code = room.getState().code

  room.dispatch({ type: 'join', code, tokenHash: 'drawer-tok', avatar: 'avatar-03' }, now, rng)
  room.dispatch({ type: 'join', code, tokenHash: 'guesser-tok', avatar: 'avatar-09' }, now + 50, rng)

  const started = room.dispatch({
    type: 'start-game',
    tokenHash: 'drawer-tok',
    game: 'draw',
    packId: 'kids',
    stage: room.getState().stageNumber,
  }, now + 100, rng)
  assert.equal(started.ok, true)

  // ready -> draw-watch
  now = room.nextDeadline()
  room.tick(now, rng)
  assert.equal(room.getState().game.stage, 'draw-watch')
  const promptKey = room.getState().game.turn.promptKey
  assert.ok(content.art.has(promptKey))

  // Drawer draws a stroke
  const drawRes = room.dispatch({
    type: 'draw-batch',
    tokenHash: 'drawer-tok',
    stage: room.getState().stageNumber,
    seq: 1,
    ops: [{ op: 'start', color: 0, points: [[200, 200], [400, 400]] }, { op: 'end' }],
  }, now + 200, rng)
  assert.equal(drawRes.ok, true)

  // draw-watch -> draw-guess
  now = room.nextDeadline()
  room.tick(now, rng)
  assert.equal(room.getState().game.stage, 'draw-guess')

  const guesserView = room.view({ role: 'player', tokenHash: 'guesser-tok' }, now)
  assertViewSafe(guesserView, { role: 'player', stage: 'draw-guess', packKind: 'kids' })
  assert.equal(guesserView.choices.length, 4)
  for (const c of guesserView.choices) assert.ok(content.art.has(c.key))

  const answerIndex = room.getState().game.turn.answerIndex
  const guessRes = room.dispatch({
    type: 'answer',
    tokenHash: 'guesser-tok',
    stage: room.getState().stageNumber,
    choice: answerIndex,
  }, now + 1000, rng)
  assert.equal(guessRes.ok, true)
  assert.equal(room.getState().game.stage, 'reveal')
})
