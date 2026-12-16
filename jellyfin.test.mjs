import test from 'node:test'
import assert from 'node:assert/strict'
import { assetPath, prepare, trial } from './jellyfin.mjs'

test('TV layout is selected before the client starts', () => {
  const html = prepare('/web/index.html', '<head><script src="app.js"></script></head>')
  assert.ok(html.indexOf("setItem('layout','tv')") > 0)
  assert.ok(html.indexOf("setItem('layout','tv')") < html.indexOf('app.js'))
  assert.throws(() => prepare('/web/index.html', 'wrong content'))
})

test('server choice preserves other client preferences', () => {
  const origin = 'http://192.0.2.3:8096'
  const result = prepare('/web/config.json', '{"themes":["dark"]}', origin)
  assert.deepEqual(JSON.parse(result), {themes:['dark'],servers:[origin],multiserver:false})
  assert.throws(() => prepare('/web/config.json', 'bad', origin))
})

test('only web assets are served and cache queries stay local', () => {
  assert.equal(assetPath('/web/node_modules.%40mui.js?abc'), '/web/node_modules.@mui.js')
  for (const path of ['/web/config.json','/web/index.html','/web/i/a.svg','/web/a.woff2']) {
    assert.equal(assetPath(path), path)
  }
  for (const path of ['/web/../a.js','/web/%2e%2e/a.js','/web/%','/web//a.js','/Users','/System/Info/Public','/QuickConnect/Initiate','/web/a.txt','/Videos/1/stream']) {
    assert.equal(assetPath(path), null)
  }
})

test('missing or nonlocal configuration cannot start a listener', () => {
  assert.throws(() => trial({}))
  assert.throws(() => trial({local:'192.0.2.1',tv:'192.0.2.2',jellyfin:'192.0.2.3'}))
})
