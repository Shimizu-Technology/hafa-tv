import assert from 'node:assert/strict'
import test from 'node:test'
import { same, shown, tooClose } from './text.mjs'

test('every answer is shown in one style', () => {
  for (const [typed, seen] of [
    ['a big   mango.', 'BIG MANGO'], ['The Moon!!', 'MOON'], ['“old boot”', 'OLD BOOT'], ["'boot'", 'BOOT'], ['- boot -', 'BOOT'],
    ['uncle’s boot', "UNCLE'S BOOT"], ["guma'", "GUMA'"], ['Hagåtña', 'HAGÅTÑA'], ['A', 'A'], ['the', 'THE'], ['An', 'AN'],
    ['3.5', '3.5'], ['A 5', '5'], ['thermos', 'THERMOS'], ['Anna', 'ANNA'], ['\u{1F965}7', '\u{1F965}7'],
  ]) assert.equal(shown(typed), seen, typed)
})

test('one and many, accents, joined words and number words are the same answer', () => {
  for (const [a, b] of [
    ['mango', 'Mangoes'], ['cookie', 'the cookies'], ['fly', 'flies'], ['shoe', 'shoes'], ['horse', 'horses'], ['box', 'boxes'],
    ['coffee pot', 'coffeepot'], ['Hagåtña', 'hagatna'], ["ko'ko'", 'koko'], ['twelve', '12'], ['salt & pepper', 'salt and pepper'], ['eye', 'eyes'],
  ]) assert.ok(same(a, b) && same(b, a), `${a}, ${b}`)
  for (const [a, b] of [['cat', 'bat'], ['tub', 'tube'], ['sky', 'ski'], ['bus', 'bun'], ['glass', 'gas'], ['red rice', 'rice'], ['椰子', '螃蟹']]) assert.equal(same(a, b), false, `${a}, ${b}`)
})

test('nearly right is too close, and merely similar is not', () => {
  const close = (text, ...answers) => tooClose(text, answers)
  for (const [text, answer] of [
    ['flamboyence', 'Flamboyance'], ['flamboiance', 'Flamboyance'], ['Unicron', 'Unicorn'], ['gineau pig', 'Guinea pig'],
    ['a fluffy guinea pig', 'Guinea pig'], ['PIG, GUINEA', 'Guinea pig'], ['guinea pigspam', 'Guinea pig'], ['the walpaper', 'Wallpaper'],
  ]) assert.equal(close(text, answer), true, text)
  for (const [text, answer] of [
    ['pig', 'Guinea pig'], ['sky', 'Fly'], ['robot', 'Robber'], ['chicken feet', 'Chicken'], ['1945', '1944'], ['titanic', 'Tittle'], ['spam', 'Unicorn'],
  ]) assert.equal(close(text, answer), false, text)
  assert.equal(close('gum', 'Chewing gum', 'Gum'), true)
})

test('a number is right or wrong, and the words beside it may have mistakes', () => {
  const boy = ['an 11-year-old boy', 'a child', 'a boy', 'a kid']
  for (const text of ['11 year old kid', 'an 11-year-old', 'eleven year old boy', 'an 11-yaer-old boy', '11yearold boy', '11 year olds']) {
    assert.equal(tooClose(text, boy), true, text)
  }
  for (const text of ['a 12-year-old boy', '11 penguins', 'an old sailor', '111-year-old boy', 'eleven']) assert.equal(tooClose(text, boy), false, text)
  assert.equal(tooClose('five duks', ['five ducks']), true)
  assert.equal(tooClose('six ducks', ['five ducks']), false)
  for (const [text, isClose] of [['7', true], ['$7', true], ['7 dollars', true], ['17', false], ['seven million', false], ['eight', false]]) {
    assert.equal(tooClose(text, ['seven', '7', '$7', 'seven dollars']), isClose, text)
  }
})
