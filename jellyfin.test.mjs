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

import { runInNewContext } from 'node:vm'

function openTrial() {
  const html = prepare('/web/index.html', '<head></head>')
  const script = html.match(/<script>(.*?)<\/script>/s)[1]
  let click, expire
  const state = { attempts: 0, reloads: 0 }
  const button = { textContent: 'Use Quick Connect' }
  runInNewContext(script, {
    localStorage: { setItem() {} },
    location: { reload() { state.reloads++ } },
    window: { setTimeout(fn, ms) { assert.equal(ms, 5000); expire = fn } },
    document: { addEventListener(type, fn, capture) {
      assert.equal(type, 'click')
      assert.equal(capture, true)
      click = fn
    } }
  })
  return { state, button, expire: () => expire(), press(quick = true) {
    let stopped = false
    click({
      target: { closest: selector => quick && selector === '.btnQuick' ? button : null },
      preventDefault() {}, stopImmediatePropagation() { stopped = true }
    })
    if (!stopped && quick) state.attempts++
    return stopped
  } }
}

test('one attempt per document, repeat OK cannot stack polls or reload twice', () => {
  const page = openTrial()
  assert.equal(page.press(), false)
  assert.equal(page.press(), true)
  assert.equal(page.press(false), false)
  assert.deepEqual(page.state, { attempts: 1, reloads: 0 })
  page.expire()
  assert.match(page.button.textContent, /Reload/)
  assert.equal(page.press(false), false)
  page.press()
  page.press()
  assert.deepEqual(page.state, { attempts: 1, reloads: 1 })
  assert.equal(openTrial().press(), false)
})

test('card motion changes leave focus visible and player styles alone', () => {
  const page = prepare('/web/index.html', '<head></head>')
  assert.match(page, /transition: none/)
  assert.match(page, /:focus > .cardBox[^}]*outline: 0.2em solid white/)
  assert.doesNotMatch(page, /video|player|keydown|setInterval/)
})

import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'

test('only the signed-out listener restricts the actual served client before its scripts run', async () => {
  const local = '10.0.0.10', tv = '10.0.0.20', jellyfin = '10.0.0.30'
  for (const signedOutCheck of [true, false]) {
    const server = trial({ local, tv, jellyfin, signedOutCheck }, (options, respond) => {
      assert.equal(options.path, '/web/index.html')
      const upstream = new PassThrough()
      upstream.statusCode = 200
      upstream.headers = { 'content-type': 'text/html' }
      respond(upstream)
      upstream.end('<head><script src="client.js"></script></head>')
      return new PassThrough()
    })
    const res = new EventEmitter()
    let policy
    res.writeHead = (code, headers) => {
      assert.equal(code, 200)
      policy = headers['Content-Security-Policy']
    }
    const body = new Promise(resolve => { res.end = resolve })
    server.emit('request', { method: 'GET', socket: { remoteAddress: tv },
      headers: { host: local + ':8753' }, url: '/web/index.html' }, res)
    const html = await body
    assert.equal(server.listening, false)
    assert.match(html, /setItem\('layout','tv'\)/)
    assert.equal(html.includes('Signed-out check only'), signedOutCheck)
    if (signedOutCheck) {
      assert.match(policy, /default-src 'none'/)
      assert(html.indexOf('Signed-out check only') < html.indexOf('client.js'))
    } else assert.equal(policy, undefined)
  }
})
