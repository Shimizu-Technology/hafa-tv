import test from 'node:test'
import assert from 'node:assert/strict'

import {
  CODE_ALPHABET,
  DEFAULT_AVATARS,
  generateRoomCode,
  normalizeRoomCode,
  pickQuestionChoices,
  validateAvatars,
  validateName,
  validatePack,
  validatePacks,
} from './packs.mjs'
import { makeKidsPack, makeWordsPack, mulberry32 } from './test-helpers.mjs'

test('room code generation uses only allowed consonant alphabet and normalizes input', () => {
  const rng = mulberry32(42)
  const allowed = new Set(CODE_ALPHABET.split(''))
  for (let i = 0; i < 200; i++) {
    const code = generateRoomCode(rng)
    assert.equal(code.length, 4)
    for (const ch of code) assert.ok(allowed.has(ch), `Unexpected char ${ch}`)
    assert.equal(normalizeRoomCode(`  ${code.toLowerCase()} `), code)
  }
  assert.equal(normalizeRoomCode('AEIO'), null)
  assert.equal(normalizeRoomCode('BCYD'), null)
  assert.equal(normalizeRoomCode('BCD'), null)
  assert.equal(normalizeRoomCode('BCDFG'), null)
  assert.equal(normalizeRoomCode(1234), null)
})

test('name validation enforces NFC 12-char limit, Chamorro chars, and rejects attacks', () => {
  // Clearing optional name
  assert.deepEqual(validateName(null), { ok: true, name: null })
  assert.deepEqual(validateName(''), { ok: true, name: null })

  // Valid names including Chamorro letters, glottal stop, combining marks normalized to NFC
  assert.deepEqual(validateName('  Håfa Adai  '), { ok: true, name: 'Håfa Adai' })
  assert.deepEqual(validateName("Guåhan's-1."), { ok: true, name: "Guåhan's-1." })
  assert.deepEqual(validateName('ñǻ å Å Ñ Ǻ'), { ok: true, name: 'ñǻ å Å Ñ Ǻ' })
  // NFD "a" + combining ring above -> NFC "å" (1 char, so 12 of them fit!)
  const twelveNfdA = 'a\u030A'.repeat(12)
  const nfcResult = validateName(twelveNfdA)
  assert.equal(nfcResult.ok, true)
  assert.equal(nfcResult.name, 'å'.repeat(12))

  // Negative cases: markup, direction marks, zero-width chars, oversized input
  const invalidNames = [
    '<b>Player</b>',             // markup
    '<script>x</script>',        // markup
    'Hi\u202ERLO',               // bidi direction mark (RLO)
    'Hi\u200ELRM',               // bidi LRM
    'Hi\u2066LRI',               // bidi isolate
    'Zero\u200BWidth',           // zero-width space
    'Zero\u200CJoin',            // ZWNJ
    'Zero\u200DJoin',            // ZWJ
    '\uFEFFBomName',             // BOM
    'a'.repeat(5000),            // 5,000 characters
    'a'.repeat(13),              // 13 characters (> 12)
    '   ',                       // spaces only
    '...',                       // punctuation only
    '---',                       // punctuation only
    '\u0301abc',                 // leading combining mark
    'a\u0301\u0302\u0303',       // 3 combining marks in a row (zalgo)
    'e\u0300\u0301\u0302',       // 3 stacked marks after base letter
    'Line1\nLine2',              // newline control char
    'Tab\tName',                 // tab
    'NBSP\u00A0Name',            // non-breaking space
    'Emoji 😀',                   // symbol/emoji
    12345,                       // non-string
  ]
  for (const bad of invalidNames) {
    const res = validateName(bad)
    assert.equal(res.ok, false, `Expected invalid name to fail: ${JSON.stringify(bad).slice(0, 40)}`)
    assert.equal(res.code, 'invalid-name')
  }

  // Up to 2 combining marks in a row remain allowed (for example accented letters)
  assert.equal(validateName('a\u0301\u0302').ok, true)
  assert.equal(validateName('ệ').ok, true)
})

test('pack validation checks minimum entries, unique keys, words, symmetric avoid, and >=3 wrong choices', () => {
  const validKids = validatePack(makeKidsPack())
  assert.equal(validKids.ok, true)
  // Asymmetric input (item-01 avoids item-02) becomes symmetric (item-02 also avoids item-01)
  assert.ok(validKids.pack.avoidMap.get('item-01').includes('item-02'))
  assert.ok(validKids.pack.avoidMap.get('item-02').includes('item-01'))

  const validWords = validatePack(makeWordsPack())
  assert.equal(validWords.ok, true)

  // Fewer than 12 entries
  const shortPack = makeKidsPack()
  shortPack.entries = shortPack.entries.slice(0, 11)
  assert.equal(validatePack(shortPack).code, 'too-few-entries')

  // Duplicate key
  const dupKey = makeKidsPack()
  dupKey.entries[5] = { key: 'item-01' }
  assert.equal(validatePack(dupKey).code, 'duplicate-key')

  // Missing word in word pack
  const missingWord = makeWordsPack()
  delete missingWord.entries[5].word
  assert.equal(validatePack(missingWord).code, 'missing-word')

  // Duplicate word in word pack (case-insensitive)
  const dupWord = makeWordsPack()
  dupWord.entries[5].word = 'alpha'
  assert.equal(validatePack(dupWord).code, 'duplicate-word')

  // Unknown avoid key
  const unknownAvoid = makeKidsPack()
  unknownAvoid.entries[0].avoid = ['does-not-exist']
  assert.equal(validatePack(unknownAvoid).code, 'unknown-avoid-key')

  // Self avoid
  const selfAvoid = makeKidsPack()
  selfAvoid.entries[0].avoid = ['item-01']
  assert.equal(validatePack(selfAvoid).code, 'self-avoid')

  // Too few fair wrong choices after symmetric avoid (12 entries: 1 self + 9 avoided = only 2 wrong choices)
  const crowded = {
    id: 'crowded',
    kind: 'kids',
    entries: Array.from({ length: 12 }, (_, i) => ({ key: `k${i}` })),
  }
  // k1..k9 all avoid k0 (one-way in input), which symmetrically blocks 9 choices for k0!
  for (let i = 1; i <= 9; i++) crowded.entries[i].avoid = ['k0']
  assert.equal(validatePack(crowded).code, 'too-few-wrong-choices')

  // Exactly 3 fair wrong choices (8 avoided out of 11 others) passes!
  crowded.entries[9].avoid = []
  assert.equal(validatePack(crowded).ok, true)

  // Duplicate pack IDs rejected
  assert.equal(validatePacks([makeKidsPack('same'), makeWordsPack('same')]).code, 'duplicate-pack-id')
  assert.equal(validatePacks([]).code, 'no-packs')
})

test('pickQuestionChoices respects symmetric avoid both ways across hundreds of draws', () => {
  const { pack } = validatePack(makeKidsPack())
  const rng = mulberry32(99)
  for (let i = 0; i < 300; i++) {
    const q1 = pickQuestionChoices(pack, 'item-01', rng)
    assert.equal(q1.choices.length, 4)
    assert.equal(q1.choices[q1.answerIndex].key, 'item-01')
    assert.ok(!q1.choices.some(c => c.key === 'item-02'), 'item-01 must never pair with avoided item-02')

    const q2 = pickQuestionChoices(pack, 'item-02', rng)
    assert.equal(q2.choices.length, 4)
    assert.equal(q2.choices[q2.answerIndex].key, 'item-02')
    assert.ok(!q2.choices.some(c => c.key === 'item-01'), 'item-02 must never pair with symmetrically avoided item-01')
  }
})

test('avatar catalog validation requires 12 unique non-empty ids', () => {
  assert.equal(validateAvatars(DEFAULT_AVATARS).ok, true)
  assert.equal(validateAvatars(DEFAULT_AVATARS.slice(0, 11)).ok, false)
  const dup = [...DEFAULT_AVATARS]
  dup[11] = dup[0]
  assert.equal(validateAvatars(dup).ok, false)
})
