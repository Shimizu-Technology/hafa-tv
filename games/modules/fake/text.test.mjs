import assert from 'node:assert/strict'
import test from 'node:test'
import { inFull, same, shown, tooClose } from './text.mjs'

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
    ['sky', 'Fly'], ['robot', 'Robber'], ['a rocket', 'Rock'], ['combat', 'Bat'], ['pig farm', 'Guinea pig'], ['1945', '1944'], ['titanic', 'Tittle'], ['spam', 'Unicorn'],
  ]) assert.equal(close(text, answer), false, text)
  assert.equal(close('gum', 'Chewing gum', 'Gum'), true)
})

test('a word more or a part of the real answer is too close', () => {
  const close = (text, ...answers) => tooClose(text, answers)
  for (const [text, ...answers] of [
    ['real whale', 'Whale'], ['BLUE WHALES', 'Whale'], ['two blue whael', 'Whale'], ['whalewhale', 'Whale'], ['whalespam', 'Whale'],
    ['fruit bat', 'Bat'], ['bat man', 'Bat'], ['wave', 'Wave at'], ['a guinea', 'Guinea pig'], ['pigs', 'Guinea pig'],
    ['big wave', 'Greet', 'Wave'], ['seven million', '7'],
  ]) assert.equal(close(text, ...answers), true, text)
  // Only of the real answer: a small word out of another way to say it means nothing.
  assert.equal(close('paper', 'Parachute', 'Paper parachute'), false)
  assert.equal(close('flashlights', 'Sun', 'Light'), false)
  assert.equal(close('sing a song', 'Slingstone', 'Sling'), false)
})

test('the real answer gets its small word back in full', () => {
  for (const [text, all, card] of [
    ['an 11-year-old boy', 'AN 11-YEAR-OLD BOY', '11-YEAR-OLD BOY'], ['the sun', 'THE SUN', 'SUN'], ['wave at', 'WAVE AT', 'WAVE AT'], ['“The Moon.”', 'THE MOON', 'MOON'],
  ]) assert.deepEqual([inFull(text), shown(text)], [all, card])
})

test('a number is right or wrong, and the words beside it may have mistakes', () => {
  const boy = ['an 11-year-old boy', 'a child', 'a boy', 'a kid']
  for (const text of ['11 year old kid', 'an 11-year-old', 'eleven year old boy', 'an 11-yaer-old boy', '11yearold boy', '11 year olds', 'eleven', 'a 12-year-old boy']) {
    assert.equal(tooClose(text, boy), true, text)
  }
  for (const text of ['a 12-year-old girl', '11 penguins', 'an old sailor', '111-year-old man']) assert.equal(tooClose(text, boy), false, text)
  assert.equal(tooClose('five duks', ['five ducks']), true)
  assert.equal(tooClose('six ducks', ['five ducks']), false)
  for (const [text, isClose] of [['7', true], ['$7', true], ['7 dollars', true], ['sevens', true], ['7s', true], ['17', false], ['seven million', true], ['eight', false]]) {
    assert.equal(tooClose(text, ['seven', '7', '$7', 'seven dollars']), isClose, text)
  }
})
