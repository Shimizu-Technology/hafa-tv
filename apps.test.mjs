// The apps are named in several places: two languages, two programs and a page that can't import.
// One order counts everywhere. Synthetic checks only, no TV.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { ORDER } from './destination.mjs'
import { NATIVE_APPS } from './native-bridge.mjs'
import { ICON_NAMES } from './photos.mjs'
import { TV_APPS } from './control/tv.mjs'

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8')
const APPS = ORDER.slice(1)
const list = (text, name) => {
  const found = new RegExp('\\b' + name + ' = (\\[[^\\]]*\\])').exec(text)
  assert.ok(found, name)
  return JSON.parse(found[1].replaceAll("'", '"'))
}
const cases = (text, name) => {
  const body = text.slice(text.indexOf('enum ' + name + ':'))
  return [...body.slice(0, body.search(/\n\n|\n}/)).matchAll(/\b\w+`? = "([^"]+)"/g)].map(m => m[1])
}

test('every list of apps names the same ones in the same order', () => {
  assert.deepEqual(ORDER, ['Jellyfin', 'YouTube', 'Disney+', 'Netflix', 'Hulu', 'Spotify', 'Peacock', 'Paramount+', 'Starz'])
  assert.deepEqual(NATIVE_APPS, APPS)
  const grid = read('./grid.cjs')
  assert.deepEqual(list(grid, 'names'), ORDER)
  assert.deepEqual(list(grid, 'icons'), ICON_NAMES)
  for (const page of ['./home.html', './games-off-page.fixture.html']) {
    const tiles = [...read(page).matchAll(/<button class="(\w+)">([^<]+)<span class="art"/g)]
    assert.deepEqual(tiles.map(m => m[2]), ORDER, page)
    assert.deepEqual(tiles.map(m => m[1]), ICON_NAMES, page)
  }
  assert.deepEqual(TV_APPS, APPS)
  assert.deepEqual(list(read('./control/public/tv-now.js'), 'TV_APPS'), APPS)
  const swift = './MacPairing/Sources/'
  assert.deepEqual(cases(read(swift + 'HafaTVPairing/NativeApp.swift'), 'NativeApp'), APPS)
  assert.deepEqual(cases(read(swift + 'HafaTVOperator/Protocol.swift'), 'Tile'), ORDER)
  assert.deepEqual(cases(read(swift + 'HafaTVHome/PhoneActions.swift'), 'PhoneAction'), ['return', ...APPS, 'game'])
})
