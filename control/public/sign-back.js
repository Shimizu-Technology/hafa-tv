// A phone's browser sometimes stops sending the sign-in cookie, often after a night in a pocket, although it still has it.
// Chrome on an iPhone did so until somebody closed it. So the page keeps a second proof beside the cookie: a key made in
// the browser that can sign but can't be read or copied, not even by the page. The server knows its other half. When a
// phone that was signed in here comes without its cookie, the page signs the server's question, and is in again before
// anybody sees that it was out.
//
// When that doesn't help either, because the browser doesn't take the new cookie, the page loads itself again, once. That
// gives it a fresh start with the browser's storage.
const WORDS = 'Hafa TV: this phone comes back. ' // As in devices.mjs.
// 'in', or 'key' once the server has the key, too. 'tried': without that, starting over didn't help either. Then the server
// can't tell whether this phone may still come in, so the page doesn't go on by itself.
const BEEN_HERE = 'hafa-been-here'
const RELOADED = 'hafa-reloaded-for-sign-in'
const RELOAD_APART_MS = 60_000
const REGISTER_AGAIN_MS = [15_000, 60_000, 300_000] // The last one again and again.
const STORAGE_MS = 3_000 // Storage that hangs is one more thing that happens there.
const curve = { name: 'ECDSA', namedCurve: 'P-256' }

const text64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
const asBytes = text => new TextEncoder().encode(text)

//   ask, send    a read and a change with one try each, so nobody waits long behind an empty page
//   mayReload    whether nothing here would be lost
export function signBack({ ask, send, mayReload, reload = () => location.reload() }) {
  let refused = false // The server doesn't know the key.
  let registering
  let turn = 0 // Whose key is on its way. An answer that comes after somebody is out counts no more.
  let held = null // The key, once it's known: the open page can still use it when the storage is gone.

  const note = (storage, name, value) => {
    try {
      if (value === undefined) return storage().getItem(name)
      if (value === null) storage().removeItem(name)
      else storage().setItem(name, value)
    } catch { /* A private window may not keep anything. */ }
    return null
  }
  const beenHere = value => note(() => localStorage, BEEN_HERE, value)
  const reloaded = value => note(() => sessionStorage, RELOADED, value)

  const done = request => new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = request.onblocked = () => reject(request.error ?? Error('storage'))
  })
  const inTime = job => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('storage')), STORAGE_MS)
    job.then(resolve, reject).finally(() => clearTimeout(timer))
  })

  async function withStore(mode, action) {
    const opening = indexedDB.open('hafa-tv', 1)
    opening.onupgradeneeded = () => opening.result.createObjectStore('keys')
    const db = await done(opening)
    try { return await action(db.transaction('keys', mode).objectStore('keys')) } finally { db.close() }
  }

  // Two tabs may do this at once. Both end up with the key that was there first.
  async function find(make) {
    if (held) return held
    if (typeof indexedDB === 'undefined' || !crypto.subtle) return null
    let pair = await inTime(withStore('readonly', store => done(store.get('phone'))))
    if (!pair) {
      if (!make) return null
      const fresh = await crypto.subtle.generateKey(curve, false, ['sign', 'verify'])
      pair = await inTime(withStore('readwrite', async store => {
        const there = await done(store.get('phone'))
        if (!there) await done(store.put(fresh, 'phone'))
        return there ?? fresh
      }))
    }
    const key = text64(await crypto.subtle.exportKey('raw', pair.publicKey))
    const id = [...new Uint8Array(await crypto.subtle.digest('SHA-256', asBytes(key)))].map(byte => byte.toString(16).padStart(2, '0')).join('')
    return held = { pair, key, id }
  }

  async function prove(mine, question) {
    if (!mine || !question) return { key: null }
    const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, mine.pair.privateKey, asBytes(WORDS + question))
    return { key: mine.key, question, signature: text64(signature) }
  }

  // Without the key on the server nothing here helps, so it goes on trying for as long as the page is open.
  async function register(session, mineNow, tries = 0) {
    try {
      const mine = await find(true)
      if (!mine || mineNow !== turn) return
      if (!session.keys.includes(mine.id)) await send('/api/key', { key: mine.key })
      if (mineNow === turn) beenHere('key')
    } catch {
      if (mineNow === turn) registering = setTimeout(() => void register(session, mineNow, tries + 1), REGISTER_AGAIN_MS[Math.min(tries, REGISTER_AGAIN_MS.length - 1)])
    }
  }

  return {
    // Somebody is signed in. The server says which keys it knows, and gets this one if it's not among them.
    // A server from before knows no keys at all.
    async signedIn(session) {
      refused = false
      beenHere('in')
      reloaded(null)
      clearTimeout(registering)
      const mineNow = ++turn
      if (Array.isArray(session.keys)) await register(session, mineNow)
    },
    removed() {
      ++turn
      clearTimeout(registering)
      beenHere(null)
    },
    // Whether this browser was signed in here, as far as it knows.
    wasIn: () => !refused && (held !== null || beenHere() !== null),
    // The server took this browser's key before, so it can't be about an invite.
    isSure: () => !refused && beenHere() === 'key',
    // The server says that nobody is signed in. Gives the session once this phone is in again, 'reloading' when the page
    // starts over, and null when it can't come back by itself. `byHand`: somebody tapped Check again.
    // `startOver: false`: only quietly, with everything on the page staying as it is.
    async comeBack(session, { byHand = false, startOver = true } = {}) {
      if (session.state !== 'signed-out' || refused) return null
      const mine = await find(false).catch(() => null)
      if (!mine && beenHere() === null) return null // A stranger.
      if (startOver) { // The page has closed its screens, so nobody is in any more.
        ++turn
        clearTimeout(registering)
      }
      const last = Number(reloaded())
      try {
        await send('/api/come-back', { ...await prove(mine, session.question), when: byHand ? 'again' : last ? 'reloaded' : 'opened' })
        const now = await ask('/api/session')
        if (now.state !== 'signed-out') return now
      } catch (error) {
        if (error.reason) throw error // Nobody answered.
        // The server knew this key and doesn't any more: the phone was signed out or removed. Otherwise a fresh start may help.
        if (error.message === 'not-known-here' && beenHere() !== 'in') {
          refused = true
          beenHere(null)
          return null
        }
      }
      if (!startOver || (beenHere() === 'tried' && !byHand) || !mayReload() || (!byHand && Date.now() - last < RELOAD_APART_MS && Date.now() >= last)) return null
      reloaded(String(Date.now()))
      if (!last && reloaded() === null) return null // It wouldn't know next time, and would go on and on.
      if (beenHere() === 'in') beenHere('tried')
      reload()
      return 'reloading'
    }
  }
}
