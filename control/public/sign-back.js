// A phone's browser sometimes stops sending the sign-in cookie, often after a night in a pocket, although it still has it.
// Chrome on an iPhone did so until somebody closed it. So the page keeps a second proof beside the cookie: a key made in
// the browser that can sign but can't be read or copied, not even by the page. The server knows its other half. When a
// phone that was signed in here comes without its cookie, the page signs the server's question, and is in again before
// anybody sees that it was out.
//
// When that doesn't help either, because the browser doesn't take the new cookie, the page loads itself again, once. That
// gives it a fresh start with the browser's storage.
//
// The key is in the browser's storage, and beside that in the tab itself (history.state), because whatever makes a
// browser lose its cookies for a while may take the rest of its storage along.
const WORDS = 'Hafa TV: this phone comes back. ' // As in devices.mjs.
// 'in', or 'key' once the server has the key, too. 'tried': without that, starting over didn't help either. Then the server
// can't tell whether this phone may still come in, so the page doesn't go on by itself.
const BEEN_HERE = 'hafa-been-here'
const RELOADED = 'hafa-reloaded-for-sign-in'
const TAPPED = 'hafa-tapped-check-again'
const RELOAD_APART_MS = 60_000
const REGISTER_AGAIN_MS = [15_000, 60_000, 300_000] // The last one again and again.
const JUST_NOW_MS = 10_000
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
  let storage = 'unread' // How reading the key went, for the server's log: 'ok', 'none', or what went wrong.
  let isStored = false // Whether that key is in the browser's storage, too.
  let isIn = false
  let told = false // A stranger is told of once.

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
  const tapped = value => note(() => sessionStorage, TAPPED, value)

  const done = request => new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = request.onblocked = () => reject(request.error ?? Error('storage'))
  })
  const inTime = job => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Object.assign(Error('storage'), { name: 'slow' })), STORAGE_MS)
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
    if (held && (isStored || !make)) return held
    if (!globalThis.crypto?.subtle) {
      storage = 'none'
      return null
    }
    let stored = null
    try {
      stored = await inTime(withStore('readonly', store => done(store.get('phone'))))
      storage = 'ok'
    } catch (error) { storage = error?.name ?? 'unknown' }
    isStored = Boolean(stored)
    let pair = stored ?? held?.pair ?? inTab()
    if (!pair && !make) return null
    if (!stored && make) {
      const fresh = pair ?? await crypto.subtle.generateKey(curve, false, ['sign', 'verify'])
      try {
        pair = await inTime(withStore('readwrite', async store => {
          const there = await done(store.get('phone'))
          if (!there) await done(store.put(fresh, 'phone'))
          return there ?? fresh
        }))
        storage = 'ok'
        isStored = true
      } catch (error) { // The key still works for as long as this tab is there.
        storage = error?.name ?? 'unknown'
        pair = fresh
      }
    }
    return held = await named(pair)
  }

  async function named(pair) {
    const key = text64(await crypto.subtle.exportKey('raw', pair.publicKey))
    const id = [...new Uint8Array(await crypto.subtle.digest('SHA-256', asBytes(key)))].map(byte => byte.toString(16).padStart(2, '0')).join('')
    return { pair, key, id }
  }

  function keepInTab() {
    if (!held || !isIn) return
    try { history.replaceState({ ...history.state, phoneKey: held.pair }, '') } catch { /* Then it's in the storage only. */ }
  }

  function inTab() {
    try { return history.state?.phoneKey ?? null } catch { return null }
  }

  // For the server's log, so that it says why a phone didn't come back.
  const found = () => ({ been: beenHere() ?? (inTab() ? 'tab' : 'no'), storage })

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
      if (globalThis.document?.visibilityState === 'hidden') keepInTab() // It was put away before the key was there.
      if (!session.keys.includes(mine.id)) await send('/api/key', { key: mine.key, ...found() })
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
      isIn = true
      beenHere('in')
      reloaded(null)
      clearTimeout(registering)
      const mineNow = ++turn
      if (Array.isArray(session.keys)) await register(session, mineNow)
    },
    removed() {
      isIn = false
      ++turn
      clearTimeout(registering)
      beenHere(null)
    },
    // Whether this browser was signed in here, as far as it knows.
    wasIn: () => !refused && (held !== null || inTab() !== null || beenHere() !== null),
    // Whether somebody tapped Check again, and this page is the fresh start they got.
    startedOver: () => Date.now() - Number(tapped()) < JUST_NOW_MS,
    // Before the browser puts the page away. Whatever the page does with its address forgets it again, so it's each time.
    keepInTab,
    // The server took this browser's key before, so it can't be about an invite.
    isSure: () => !refused && beenHere() === 'key',
    // The server says that nobody is signed in. Gives the session once this phone is in again, 'reloading' when the page
    // starts over, and null when it can't come back by itself. `byHand`: somebody tapped Check again.
    // `startOver: false`: only quietly, with everything on the page staying as it is.
    async comeBack(session, { byHand = false, startOver = true } = {}) {
      if (session.state !== 'signed-out' || refused) return null
      const mine = await find(false).catch(() => null)
      const last = Number(reloaded())
      const when = byHand ? 'again' : last ? 'reloaded' : 'opened'
      if (!mine && beenHere() === null) { // A stranger, as far as this browser knows. A fresh start may know more.
        if (!told) void send('/api/come-back', { key: null, when, ...found() }).catch(() => {})
        told = true
        if (!byHand || !mayReload() || Date.now() - last < RELOAD_APART_MS) return null
        reloaded(String(Date.now()))
        if (reloaded() === null) return null
        tapped(reloaded())
        reload()
        return 'reloading'
      }
      if (startOver) { // The page has closed its screens, so nobody is in any more.
        ++turn
        clearTimeout(registering)
      }
      const tell = async key => send('/api/come-back', { ...await prove(key, session.question), when, ...found() })
      try {
        await tell(mine).catch(async error => {
          // The tab may have a newer key than the storage, from when that couldn't be read.
          const other = error.message === 'not-known-here' && inTab() ? await named(inTab()) : null
          if (!other || other.id === mine?.id) throw error
          await tell(other)
          held = other
          isStored = false
        })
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
      if (byHand) tapped(reloaded())
      reload()
      return 'reloading'
    }
  }
}
