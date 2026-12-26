// The door of a guest's page says what the house would say. Somebody who may knock there is heard here.

import assert from 'node:assert/strict'
import test from 'node:test'
import { MAX_NAME_LENGTH, cleanText, validateName } from '../packs.mjs'
import { NAME_LETTERS, PLACE_LETTERS, checkName, checkPlace } from './page/names.js'

const TEXTS = [
  'Isa', 'José', 'Jose\u0301', 'Anne-Marie', "O'Neil", 'Lea 2', 'J. R.', 'Þóra', '山田', 'नीता', 'น้ำฝน', 'Nguyễn', '12',
  'Mangotown', 'Mangotown, by the sea', 'Mango-town 7', '7',
  'Twelve chars', 'Thirteen char', 'x'.repeat(20), 'x'.repeat(21), 'e\u0301'.repeat(12), 'e\u0301'.repeat(13),
  '-', '...', "'", 'a\u0301\u0301\u0301\u0301', '\u0301a', 'a\u0000b', 'a\u202Eb', 'a\u200Bb', 'a\u2028b', '<b>', 'a@b', 'Isa😀', '😀', 'a\u00ADb', '\uFEFFIsa',
]

test('a name is right at the door exactly when it is right in the house', () => {
  assert.equal(NAME_LETTERS, MAX_NAME_LENGTH)
  for (const text of TEXTS) {
    const { name, say } = checkName(text)
    assert.ok(name === undefined ? say : !say, text)
    if (name !== undefined) assert.deepEqual(validateName(name), { ok: true, name }, JSON.stringify(text))
    else assert.equal(validateName(text).ok, false, JSON.stringify(text))
  }
})

test('a place too, and none is fine', () => {
  for (const text of TEXTS) {
    const { place, say } = checkPlace(text)
    if (say) assert.equal(cleanText(text, PLACE_LETTERS), null, JSON.stringify(text))
    else assert.equal(cleanText(place, PLACE_LETTERS), place, JSON.stringify(text))
  }
  for (const text of ['', '  ', '\u00A0']) assert.deepEqual(checkPlace(text), { place: null })
})

test('what a phone writes by itself is put right, and a name that is missing or too long gets its own words', () => {
  assert.deepEqual(checkName('  O’Neil '), { name: "O'Neil" })
  assert.deepEqual(checkName('Lea\u00A0 2'), { name: 'Lea 2' })
  assert.match(checkName('   ').say, /first/)
  assert.match(checkName('Bartholomew-James').say, /12 letters/)
  assert.match(checkPlace('A town with a very long name').say, /20 letters/)
})
