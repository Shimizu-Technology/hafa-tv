// A phone whose browser has stopped sending the sign-in cookie comes back with the key that the page keeps beside it.

import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { openBrowser } from '../games/test-browser.mjs'
import { comeBackWords, deviceStore, hashFor, token } from './devices.mjs'
import { startHouse } from './house.fixture.mjs'
import { ask, person } from './photo-library.fixture.mjs'
import { signBack } from './public/sign-back.js'

// What a browser holds: its key, and how it answers a question.
function phoneKey() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const { x, y } = publicKey.export({ format: 'jwk' })
  const key = Buffer.concat([Buffer.from([4]), Buffer.from(x, 'base64url'), Buffer.from(y, 'base64url')]).toString('base64url')
  return {
    key,
    answer: (question, words = comeBackWords(question)) => ({ key, question,
      signature: sign('sha256', Buffer.from(words), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url') })
  }
}

function household(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  let time = Date.now()
  const store = deviceStore(db, () => time)
  // An owner at home, the usual way.
  function owner() {
    const cookie = hashFor('home', token())
    const { secret } = store.hostInvite('first-owner')
    store.hostConfirm(store.join(secret, 'Test owner', cookie).code)
    return { cookie, id: store.identity(cookie).id }
  }
  function member(by) {
    const cookie = hashFor('home', token())
    const { code } = store.join(store.createInvite('member', by.id).secret, 'Test tablet', cookie)
    store.confirm(store.overview().waiting.find(row => row.code === code).id, code, 'Test tablet', by.id)
    return { cookie, id: store.identity(cookie).id }
  }
  const back = (phone, place = 'home', change = {}) => {
    const cookie = hashFor(place, token())
    const { device } = store.comeBack({ ...phone.answer(store.comeBackQuestion(place)), ...change }, cookie)
    return { cookie, id: device }
  }
  return { db, store, owner, member, back, advance: ms => { time += ms } }
}

const isIn = (h, cookie) => h.store.identity(cookie).state === 'active'
const unknown = { message: 'not-known-here', status: 404 }
const again = { message: 'ask-again', status: 409 }

test('a phone comes back with its key as the same device, and the cookie from before goes on counting', t => {
  const h = household(t)
  const first = h.owner()
  const phone = phoneKey()
  h.store.keepKey(first.id, 'home', phone.key)
  const keyId = hashFor('home', phone.key)
  assert.deepEqual(h.store.keyIds(first.id, 'home'), [keyId])
  assert.deepEqual(h.store.keyIds(first.id, 'away'), [])

  const second = h.back(phone)
  assert.equal(second.id, first.id)
  assert.ok(isIn(h, second.cookie) && isIn(h, first.cookie))
  assert.equal(h.store.devices().length, 1)
  assert.deepEqual(h.store.keyIds(first.id, 'home'), [keyId], 'the key still counts')

  // The browser finds the first one after every restart, and loses it again.
  for (let night = 0; night < 12; night++) {
    h.advance(86_400_000)
    const next = h.back(phone)
    assert.ok(isIn(h, next.cookie) && isIn(h, first.cookie), 'night ' + night)
    h.advance(61_000)
    h.store.touch(first.id, first.cookie)
  }
  assert.ok(h.db.prepare('SELECT COUNT(*) AS n FROM earlier_sign_ins').get().n <= 5)
  assert.equal(isIn(h, second.cookie), false, 'those that nobody uses go')
})

test('only the right key, a fresh question of this address and the right words count, each question once', t => {
  const h = household(t)
  const { id } = h.owner()
  const phone = phoneKey()
  const cookie = () => hashFor('home', token())
  const ask = () => h.store.comeBackQuestion('home')
  assert.throws(() => h.store.comeBack(phone.answer(ask()), cookie()), unknown, 'the server doesn’t have it yet')
  h.store.keepKey(id, 'home', phone.key)

  assert.throws(() => h.store.comeBack({ ...phoneKey().answer(ask()) }, cookie()), unknown)
  const question = ask()
  assert.throws(() => h.store.comeBack({ ...phoneKey().answer(question), key: phone.key }, cookie()), again, 'somebody else’s signature')
  assert.throws(() => h.store.comeBack(phone.answer(question, question), cookie()), again, 'other words')
  assert.throws(() => h.store.comeBack(phone.answer(h.store.comeBackQuestion('away')), cookie()), again, 'the other address')
  assert.throws(() => h.store.comeBack(phone.answer(ask()), hashFor('away', token())), again)
  const [time, salt, mark] = question.split('.')
  for (const made of [[Number(time) + 1, salt, mark].join('.'), [time, salt].join('.'), question + '.x', '', null, 5, {}, 'x'.repeat(9_000)]) {
    assert.throws(() => h.store.comeBack({ ...phone.answer(String(made)), question: made }, cookie()), again)
  }
  for (const change of [{ key: undefined }, { key: 'x' }, { key: phone.key.slice(0, -1) + '-' }, { key: 'A'.repeat(87) }, { signature: undefined }, { signature: 'x' }, { signature: ['x'] }]) {
    assert.throws(() => h.store.comeBack({ ...phone.answer(ask()), ...change }, cookie()), error => ['ask-again', 'not-known-here'].includes(error.message))
  }
  const late = ask()
  h.advance(121_000)
  assert.throws(() => h.store.comeBack(phone.answer(late), cookie()), again)
  const once = phone.answer(ask())
  assert.equal(h.store.comeBack(once, cookie()).device, id)
  assert.throws(() => h.store.comeBack(once, cookie()), again, 'a second time')
  for (const bad of ['x', undefined, 'A'.repeat(87), phone.key + 'A', 'C' + phone.key.slice(1), 'B' + 'A'.repeat(86)]) {
    assert.throws(() => h.store.keepKey(id, 'home', bad), { message: 'invalid-key' })
  }
})

test('whoever was removed, or whose sign-in moved to another browser, doesn’t come back with a key or an earlier cookie', t => {
  const h = household(t)
  const owner = h.owner()
  const tablet = h.member(owner)
  const phone = phoneKey()
  h.store.keepKey(tablet.id, 'home', phone.key)
  const second = h.back(phone)
  h.store.remove(tablet.id, owner.id)
  for (const { cookie } of [tablet, second]) assert.equal(h.store.identity(cookie).state, 'removed')
  assert.throws(() => h.back(phone), unknown)

  // The owner's phone, then another browser takes over with a link.
  const ownerPhone = phoneKey()
  h.store.keepKey(owner.id, 'home', ownerPhone.key)
  const later = h.back(ownerPhone)
  const taker = hashFor('home', token())
  h.store.cross(h.store.startCrossing(owner.id, 'home').secret, taker)
  assert.ok(isIn(h, taker))
  for (const { cookie } of [owner, later]) assert.equal(h.store.identity(cookie).state, 'signed-out')
  assert.throws(() => h.back(ownerPhone), unknown)
  assert.deepEqual(h.store.keyIds(owner.id, 'home'), [])
})

test('a browser that becomes another device leaves the one it was, also when an earlier cookie is what it sends', t => {
  const h = household(t)
  const owner = h.owner()
  const tablet = h.member(owner)
  const phone = phoneKey()
  h.store.keepKey(tablet.id, 'home', phone.key)
  const second = h.back(phone)
  h.store.cross(h.store.startCrossing(owner.id, 'home').secret, tablet.cookie)
  assert.equal(h.store.identity(tablet.cookie).id, owner.id)
  assert.equal(h.store.identity(second.cookie).state, 'signed-out')
  assert.throws(() => h.back(phone), unknown)
  // It keeps its key, which is that of the other device from now on.
  h.store.keepKey(owner.id, 'home', phone.key)
  assert.equal(h.back(phone).id, owner.id)

  // The only browser of the only owner can't become a member's, whichever of its cookies it sends.
  const kid = h.member(owner)
  assert.ok(isIn(h, tablet.cookie))
  assert.throws(() => h.store.cross(h.store.startCrossing(kid.id, 'home').secret, tablet.cookie), { message: 'only-owner-here' })
})

test('home and away each have their own key and cookies', t => {
  const h = household(t)
  const { id, cookie } = h.owner()
  const [home, away] = [phoneKey(), phoneKey()]
  const far = hashFor('away', token())
  h.store.keepKey(id, 'home', home.key)
  assert.throws(() => h.store.keepKey(id, 'away', away.key), { message: 'fresh-cookie-required' }, 'nobody is signed in there')
  h.store.cross(h.store.startCrossing(id, 'away').secret, far)
  h.store.keepKey(id, 'away', away.key)
  const [atHome, there] = [h.back(home), h.back(away, 'away')]
  for (const hash of [cookie, far, atHome.cookie, there.cookie]) assert.equal(h.store.identity(hash).id, id)
  assert.throws(() => h.back(home, 'away'), unknown)
  assert.deepEqual(h.store.devicesByAddress()[0].signedInAt, ['away', 'home'])
})

test('after a while on a version that doesn’t know keys, whoever that version signed out stays out', t => {
  const h = household(t)
  const owner = h.owner()
  const phone = phoneKey()
  h.store.keepKey(owner.id, 'home', phone.key)
  const second = h.back(phone)
  // That version finds the newest sign-in where it always was.
  const main = () => h.db.prepare('SELECT token_hash FROM devices WHERE id = ?').get(owner.id).token_hash
  assert.equal(main(), second.cookie)
  // It moves the device to another browser, and knows nothing of the two tables.
  h.db.prepare('UPDATE devices SET token_hash = ? WHERE id = ?').run(hashFor('home', token()), owner.id)
  assert.equal(h.store.identity(owner.cookie).state, 'signed-out')
  assert.equal(h.store.identity(second.cookie).state, 'signed-out')
  assert.throws(() => h.back(phone), unknown)
  assert.deepEqual(h.store.keyIds(owner.id, 'home'), [])
  assert.doesNotThrow(() => deviceStore(h.db, Date.now), 'the tables are there already')
})

test('the server signs the phone in, says so in the log without saying whose it is, and lets nobody try for long', async t => {
  const someone = person('Someone')
  const reports = []
  const house = await startHouse({ people: [someone], controlOptions: { report: line => reports.push(line) } })
  t.after(() => house.close())
  const nobody = { cookie: '' }
  const phone = phoneKey()
  const iPhone = { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/143.0.1 Mobile/15E148 Safari/604.1' }
  assert.equal((await ask(house.control, someone, '/api/key', { key: phone.key, been: 'in', storage: 'not one word' }, iPhone)).status, 200)
  const me = (await ask(house.control, someone, '/api/session')).data
  assert.deepEqual(me.keys, [hashFor('home', phone.key)])
  const question = async () => (await ask(house.control, nobody, '/api/session')).data.question
  const reply = await ask(house.control, nobody, '/api/come-back', { ...phone.answer(await question()), when: 'opened' }, iPhone)
  assert.equal(reply.status, 200)
  assert.match(reply.headers['set-cookie'][0], /^__Host-hafa=[\w-]{43}; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=34560000$/)
  const renewed = { cookie: reply.headers['set-cookie'][0].split(';')[0] }
  for (const browser of [renewed, someone]) assert.equal((await ask(house.control, browser, '/api/session')).data.id, me.id)
  assert.equal((await ask(house.control, renewed, '/api/come-back', { key: null })).data.device, me.id, 'it’s in already')

  assert.equal((await ask(house.control, nobody, '/api/come-back', { key: null, when: 'made up\nline' }, { 'User-Agent': 'x CriOS/9 OS 1' })).status, 409)
  assert.match(reports.find(line => line.startsWith('controlKey')), /^controlKey \S+Z CriOS\/143 iOS\/18\.1 been:in$/)
  const lines = reports.filter(line => line.startsWith('controlComeBack'))
  assert.match(lines[0], /^controlComeBack \S+Z signedIn cookies:0 opened CriOS\/143 iOS\/18\.1$/)
  assert.match(lines[1], /^controlComeBack \S+Z noKey cookies:0 unknown CriOS\/9$/)
  assert.doesNotMatch(lines.join(), new RegExp([me.id, phone.key, 'Someone'].join('|')))

  // An open page asks for this every two seconds. Its answers leave the cookie alone.
  assert.equal((await ask(house.control, someone, '/api/now')).headers['set-cookie'], undefined)
  assert.ok((await ask(house.control, someone, '/api/session')).headers['set-cookie'])

  const other = await question()
  const answers = []
  for (let turn = 0; turn < 12; turn++) answers.push((await ask(house.control, nobody, '/api/come-back', { ...phoneKey().answer(other), key: phone.key })).status)
  assert.deepEqual([answers[0], answers.at(-1)], [409, 429])
})

// The page's part, with a browser that does what the test says.
function pageOf({ session, onSend = () => ({}), mayReload = true }) {
  const kept = { localStorage: new Map(), sessionStorage: new Map() }
  for (const [name, values] of Object.entries(kept)) {
    globalThis[name] = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) }
  }
  const sent = []
  let reloads = 0
  const back = signBack({
    ask: async () => session(), mayReload: () => mayReload, reload: () => { reloads++ },
    send: async (path, data) => { sent.push([path, data]); return onSend(path, data) }
  })
  return { back, sent, kept, reloads: () => reloads }
}
const out = { state: 'signed-out', question: 'q' }

test('without a key the page starts over once, then says what to do, and never goes round in circles', async t => {
  t.after(() => { delete globalThis.localStorage; delete globalThis.sessionStorage })
  const p = pageOf({ session: () => out, onSend: () => { throw Object.assign(Error('ask-again'), { status: 409 }) } })
  // A stranger gets one fresh start from Check again. Otherwise only the server's log hears of them, once.
  const stranger = pageOf({ session: () => out, onSend: () => { throw Object.assign(Error('ask-again'), { status: 409 }) } })
  for (const [byHand, answer] of [[false, null], [false, null], [true, 'reloading'], [true, null]]) assert.equal(await stranger.back.comeBack(out, { byHand }), answer)
  assert.deepEqual([stranger.sent.map(([, data]) => [data.key, data.when, data.been]), stranger.reloads()], [[[null, 'opened', 'no']], 1])
  assert.deepEqual([stranger.back.startedOver(), stranger.back.wasIn()], [true, false])
  for (const [name, values] of Object.entries(p.kept)) {
    globalThis[name] = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) }
  }
  await p.back.signedIn({ state: 'active' })
  assert.equal(p.back.wasIn(), true)
  assert.equal(await p.back.comeBack(out), 'reloading')
  assert.equal(await p.back.comeBack(out), null)
  assert.equal(p.reloads(), 1)
  assert.equal(await p.back.comeBack(out, { byHand: true }), 'reloading', 'somebody taps Check again')
  assert.deepEqual(p.sent.map(([, data]) => [data.key, data.when]), [[null, 'opened'], [null, 'reloaded'], [null, 'again']])

  // While the page is open it first tries without that.
  const quiet = pageOf({ session: () => out })
  await quiet.back.signedIn({ state: 'active' })
  assert.equal(await quiet.back.comeBack(out, { startOver: false }), null)
  assert.equal(quiet.reloads(), 0)

  // Photos wait to be sent, or nothing can be remembered: it doesn't start over.
  const waits = pageOf({ session: () => out, mayReload: false })
  await waits.back.signedIn({ state: 'active' })
  assert.equal(await waits.back.comeBack(out), null)
  const forgets = pageOf({ session: () => out })
  await forgets.back.signedIn({ state: 'active' })
  globalThis.sessionStorage.setItem = () => { throw Error('full') }
  assert.equal(await forgets.back.comeBack(out), null)
  assert.equal(waits.reloads() + forgets.reloads(), 0)

  // It goes by itself only once in all, as long as the server never had a key of this browser. With one, once a minute.
  const clock = Date.now
  t.after(() => { Date.now = clock })
  let time = clock()
  Date.now = () => time
  for (const [had, reloads, sure] of [['in', 1, false], ['key', 3, true]]) {
    const p = pageOf({ session: () => out, onSend: () => { throw Object.assign(Error('ask-again'), { status: 409 }) } })
    p.kept.localStorage.set('hafa-been-here', had)
    for (let turn = 0; turn < 3; turn++) {
      await p.back.comeBack(out)
      time += 61_000
    }
    assert.deepEqual([p.reloads(), p.back.wasIn(), p.back.isSure()], [reloads, true, sure])
  }
  Date.now = clock

  // Nobody answers: that's another matter.
  const gone = pageOf({ session: () => out, onSend: () => { throw Object.assign(Error('unreachable'), { reason: 'x' }) } })
  await gone.back.signedIn({ state: 'active' })
  await assert.rejects(gone.back.comeBack(out), /unreachable/)
  // The server knows the key no more: it's an invite they need. If it never had it, a fresh start may still help.
  for (const [had, answer, was, reloads] of [['key', null, false, 0], ['tried', null, false, 0], ['in', 'reloading', true, 1]]) {
    const p = pageOf({ session: () => out, onSend: () => { throw Object.assign(Error('not-known-here'), { status: 404 }) } })
    p.kept.localStorage.set('hafa-been-here', had)
    assert.deepEqual([await p.back.comeBack(out), p.back.wasIn(), p.reloads()], [answer, was, reloads])
  }
})

test('in a real browser: the cookie is gone, and nobody notices', { timeout: 180_000 }, async t => {
  const someone = person('Someone')
  const kid = person('Somebody else', 'member')
  const browser = await openBrowser(t, { args: ['--ignore-certificate-errors'] })
  if (!browser) return t.skip('no Chrome')
  const house = await startHouse({ people: [someone, kid], photos: 3 })
  t.after(() => house.close())
  const url = house.control.origin
  const doors = `document.querySelectorAll('.tv-door').length > 0`
  const open = async who => {
    const page = await browser.page({ width: 390, height: 664, mobile: true, url: 'about:blank' })
    const [name, value] = who.cookie.split('=')
    await page.send('Network.setCookie', { name, value, url, secure: true, httpOnly: true, sameSite: 'Strict' })
    await page.send('Page.navigate', { url: url + '/' })
    await page.until(doors)
    for (let tries = 0; (await ask(house.control, who, '/api/session')).data.keys.length === 0; tries++) {
      assert.ok(tries < 100, 'the page tells the server its key')
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    return page
  }
  const cookies = async page => (await page.send('Network.getCookies', { urls: [url] })).cookies.map(cookie => cookie.value)

  const page = await open(someone)
  // Opened again without it.
  await page.send('Network.clearBrowserCookies')
  await page.run(`window.old = true`)
  await page.send('Page.reload')
  await page.until(`!window.old && ${doors}`)
  const [renewed] = await cookies(page)
  assert.ok(renewed && !someone.cookie.endsWith(renewed))
  // It goes while the page is open: the page stays the one it is, and is in again by itself.
  await page.run(`window.old = true; window.said = []; new MutationObserver(() => window.said.push(document.querySelector('main').innerText)).observe(document.querySelector('main'), { childList: true, subtree: true })`)
  await page.send('Network.clearBrowserCookies')
  for (let tries = 0; !(await cookies(page)).length; tries++) {
    assert.ok(tries < 150, 'a new cookie comes')
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  await page.until(`window.old && ${doors}`)
  assert.doesNotMatch(await page.run(`window.said.join()`), /invite|Check again/)
  // The key can't be taken out, not even by the page.
  assert.deepEqual(await page.run(`new Promise((resolve, reject) => { const opening = indexedDB.open('hafa-tv'); opening.onsuccess = () => {
    const reading = opening.result.transaction('keys').objectStore('keys').get('phone')
    reading.onsuccess = () => crypto.subtle.exportKey('jwk', reading.result.privateKey).then(() => resolve(['taken']), error => resolve([error.name, reading.result.privateKey.extractable]))
  } })`), ['InvalidAccessError', false])

  // Somebody who was removed sees that they need an invite.
  const second = await open(kid)
  assert.equal((await ask(house.control, someone, '/api/devices/remove', { id: kid.id })).status, 200)
  await second.send('Network.clearBrowserCookies')
  await second.send('Page.reload')
  await second.until(`document.body.innerText.includes('for an invite')`)
})

test('in a real browser: photos on their way go on, a key that didn’t arrive is sent again, and no local storage is fine', { timeout: 240_000 }, async t => {
  const people = ['One', 'Two', 'Three', 'Four'].map(name => person(name))
  const browser = await openBrowser(t, { args: ['--ignore-certificate-errors'] })
  if (!browser) return t.skip('no Chrome')
  const reports = []
  const house = await startHouse({ people, photos: 3, controlOptions: { report: line => reports.push(line) } })
  t.after(() => house.close())
  const url = house.control.origin
  const open = async (who, before) => {
    const page = await browser.page({ width: 390, height: 664, mobile: true, url: 'about:blank' })
    const [name, value] = who.cookie.split('=')
    await before?.(page)
    await page.send('Network.setCookie', { name, value, url, secure: true, httpOnly: true, sameSite: 'Strict' })
    await page.send('Page.navigate', { url: url + '/' })
    await page.until(`document.querySelectorAll('.tv-door').length > 0`)
    return page
  }
  const until = async (check, what) => {
    for (let tries = 0; !await check(); tries++) {
      assert.ok(tries < 300, what)
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  }
  const hasKey = who => async () => (await ask(house.control, who, '/api/session')).data.keys.length === 1
  const cookies = async page => (await page.send('Network.getCookies', { urls: [url] })).cookies.length

  // The first answer to a photo is that nobody is signed in. The same photo goes again, and the page stays.
  const sender = await open(people[0], page => page.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.sent = []
    const send = XMLHttpRequest.prototype.send
    XMLHttpRequest.prototype.send = function (body) { this.addEventListener('loadend', () => window.sent.push([body.name, this.status])); send.call(this, body) }` }))
  await until(hasKey(people[0]), 'the key arrives')
  await sender.send('Network.clearBrowserCookies')
  await sender.run(`{
    const files = new DataTransfer()
    files.items.add(new File([new Uint8Array(3000)], 'made-up.jpg', { type: 'image/jpeg' }))
    document.dispatchEvent(new DragEvent('drop', { dataTransfer: files, bubbles: true, cancelable: true }))
  }`)
  await sender.until(`window.sent.length > 0 && window.sent.at(-1)[1] !== 403`)
  assert.ok((await sender.run(`window.sent`)).every(([name]) => name === 'made-up.jpg'))
  assert.doesNotMatch(await sender.run(`document.body.innerText`), /Choose (?:it|them) again|invite/)
  assert.equal(await cookies(sender), 1)

  const later = await open(people[1], page => page.block(['*/api/key']))
  await new Promise(resolve => setTimeout(resolve, 1500))
  assert.equal(await hasKey(people[1])(), false)
  await later.block([])
  await until(hasKey(people[1]), 'it’s sent again by itself')

  const bare = await open(people[2], page => page.send('Page.addScriptToEvaluateOnNewDocument', { source: `Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('No', 'SecurityError') } })` }))
  await until(hasKey(people[2]), 'the key arrives')
  await bare.send('Network.clearBrowserCookies')
  await bare.run(`window.old = true`)
  await bare.send('Page.reload')
  await bare.until(`!window.old && document.querySelectorAll('.tv-door').length > 0`)

  // The browser lost everything it kept: the tab still has the key.
  const empty = await open(people[3])
  await until(hasKey(people[3]), 'the key arrives')
  await empty.run(`window.old = true; Object.defineProperty(document, 'visibilityState', { value: 'hidden' }); document.dispatchEvent(new Event('visibilitychange', { bubbles: true }))`) // Into a pocket.
  const { identifier } = await empty.send('Page.addScriptToEvaluateOnNewDocument', { source: `Object.defineProperty(window, 'indexedDB', { value: { open() { throw new DOMException('No', 'InvalidStateError') } } })` })
  await empty.send('Network.clearBrowserCookies')
  await empty.send('Storage.clearDataForOrigin', { origin: url, storageTypes: 'local_storage,indexeddb' })
  await empty.send('Page.reload')
  await empty.until(`!window.old && document.querySelectorAll('.tv-door').length > 0`)
  assert.match(reports.filter(line => line.startsWith('controlComeBack')).at(-1), / signedIn cookies:0 opened .* been:tab storage:InvalidStateError$/)
  // Once the storage works again, it gets the key from the tab.
  await empty.send('Page.removeScriptToEvaluateOnNewDocument', { identifier })
  await empty.run(`window.old = true; Object.defineProperty(document, 'visibilityState', { value: 'hidden' }); document.dispatchEvent(new Event('visibilitychange', { bubbles: true }))`)
  await empty.send('Network.clearBrowserCookies')
  await empty.send('Page.reload')
  await empty.until(`!window.old && document.querySelectorAll('.tv-door').length > 0`)
  await until(() => empty.run(`new Promise(resolve => { const opening = indexedDB.open('hafa-tv'); opening.onerror = () => resolve(false); opening.onsuccess = () => {
    const db = opening.result
    if (!db.objectStoreNames.contains('keys')) return resolve(false)
    const reading = db.transaction('keys').objectStore('keys').get('phone')
    reading.onsuccess = () => { db.close(); resolve(Boolean(reading.result)) }
  } })`), 'the storage has it again')
})

test('a key that was still on its way when somebody was removed isn’t sent again', async t => {
  t.after(() => { delete globalThis.localStorage; delete globalThis.sessionStorage; delete globalThis.indexedDB })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify'])
  const answer = result => { const request = {}; queueMicrotask(() => { request.result = result; request.onsuccess() }); return request }
  globalThis.indexedDB = { open: () => answer({ close() {}, transaction: () => ({ objectStore: () => ({ get: () => answer(pair) }) }) }) }
  for (const removed of [false, true]) {
    let refuse
    const p = pageOf({ session: () => out, onSend: () => new Promise((_resolve, reject) => { refuse = () => reject(Object.assign(Error('access-denied'), { status: 403 })) }) })
    const going = p.back.signedIn({ state: 'active', keys: [] })
    while (!refuse) await setImmediate()
    if (removed) p.back.removed()
    refuse()
    await going
    t.mock.timers.tick(400_000)
    await setImmediate()
    await setImmediate()
    assert.equal(p.sent.length, removed ? 1 : 2)
    p.back.removed()
  }
})

test('the key in the tab: kept after the page was put away, and used when the storage has an older one', async t => {
  const names = ['localStorage', 'sessionStorage', 'indexedDB', 'history', 'document']
  t.after(() => { for (const name of names) delete globalThis[name] })
  const pairs = await Promise.all([0, 1].map(() => crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify'])))
  const raw = async pair => Buffer.from(await crypto.subtle.exportKey('raw', pair.publicKey)).toString('base64url')
  const [older, newer] = await Promise.all(pairs.map(raw))
  const answer = result => { const request = {}; queueMicrotask(() => { request.result = result; request.onsuccess() }); return request }
  globalThis.indexedDB = { open: () => answer({ close() {}, transaction: () => ({ objectStore: () => ({ get: () => answer(pairs[0]) }) }) }) }
  globalThis.history = { state: { photo: 'x' }, replaceState(state) { this.state = state } }
  globalThis.document = { visibilityState: 'hidden' }

  // It was put away before the key was read. What else the tab knew stays.
  const p = pageOf({ session: () => out })
  p.back.keepInTab()
  assert.deepEqual(globalThis.history.state, { photo: 'x' })
  await p.back.signedIn({ state: 'active', keys: [] })
  assert.deepEqual(globalThis.history.state, { photo: 'x', phoneKey: pairs[0] })
  p.back.removed()
  globalThis.history.state = null
  p.back.keepInTab()
  assert.equal(globalThis.history.state, null, 'nobody is signed in')

  // The server knows only the one in the tab.
  globalThis.history.state = { phoneKey: pairs[1] }
  let isIn = false
  const q = pageOf({ session: () => isIn ? { state: 'active' } : out, onSend: (path, data) => {
    if (path === '/api/come-back' && data.key !== newer) throw Object.assign(Error('not-known-here'), { status: 404 })
    isIn = true
  } })
  q.kept.localStorage.set('hafa-been-here', 'key')
  assert.equal((await q.back.comeBack(out)).state, 'active')
  assert.deepEqual(q.sent.map(([, data]) => data.key), [older, newer])
  // From then on the one in the storage counts again, so the server gets it.
  await q.back.signedIn({ state: 'active', keys: [] })
  assert.equal(q.sent.at(-1)[1].key, older)
})
