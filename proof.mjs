import { createServer } from 'node:https'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { isIPv4 } from 'node:net'
import { pathToFileURL } from 'node:url'
import { createInterface } from 'node:readline'
import { choiceTrial } from './choice.mjs'
import { ICON_NAMES, MAX_PHOTOS, withPhotos } from './photos.mjs'

const asset = name => readFileSync(new URL(name, import.meta.url), 'utf8')
const files = new Map([
  ['/', asset('home.html').replace('<main>', '<main id="proof-trial">')
    .replace('</body>', '<script src="proof.cjs" defer></script></body>')],
  ['/home.cjs', asset('home.cjs')], ['/proof.cjs', asset('proof.cjs')]
])

// Shared with the packaged operator and tested against Swift FixedLauncher.
export function launcherName(name) {
  if (typeof name !== 'string' || name.length > 253 || !/^[a-z]/.test(name)) return false
  const labels = name.split('.')
  return labels.length >= 2 && labels.at(-1) !== 'localhost' && /^[a-z]+$/.test(labels.at(-1)) &&
    labels.every(label => /^[a-z0-9-]{1,63}$/.test(label) && !label.startsWith('-') && !label.endsWith('-'))
}

export function handler(host, tv, trial, report) {
  return serveProof(host, tv, trial, report, files)
}

// Same restricted surface with the seven-tile simulator. The operator stays outside HTTP.
export function gridHandler(host, tv, page, report, {
  jellyfinLocal, combinedTrial = false, nativeTrial = false,
  photos, published, nowStatus, icons, clock, wallClock,
  manifestTimeoutMs = MANIFEST_READ_TIMEOUT, photoTimeoutMs = PHOTO_READ_TIMEOUT,
  schedule = setTimeout, cancel = clearTimeout
} = {}) {
  if (typeof combinedTrial !== 'boolean' || (combinedTrial && !jellyfinLocal)) {
    throw Error('Combined grid requires a local frontend')
  }
  if (typeof nativeTrial !== 'boolean' || (nativeTrial && jellyfinLocal !== undefined)) {
    throw Error('Native-only grid cannot use a local frontend')
  }
  const grid = new Map(files)
  if (nativeTrial) {
    grid.set('/', grid.get('/').replace('<main id="proof-trial">', '<main id="proof-trial" data-native-trial="true">'))
  }
  // Only explicit local configuration can opt the served page into handoff.
  if (jellyfinLocal !== undefined) {
    if (!isIPv4(jellyfinLocal)) throw Error('Expected the local frontend address')
    const mode = combinedTrial ? ' data-combined-trial="true"' : ''
    grid.set('/', grid.get('/').replace('<main id="proof-trial">',
      `<main id="proof-trial" data-jellyfin-local="${jellyfinLocal}"${mode}>`))
  }
  if (published) {
    grid.set('/', grid.get('/').replace('<main id="proof-trial"', '<main id="proof-trial" data-published-photos="true"'))
  }
  grid.set('/', grid.get('/').replace('Navigation test only. Use the arrows to move and OK to check a tile.',
    'Checking the TV connection…'))
  grid.set('/proof.cjs', asset('grid.cjs'))
  return serveProof(host, tv, page, report, grid, photos, clock, icons, {
    published, nowStatus, wallClock, manifestTimeoutMs, photoTimeoutMs, schedule, cancel
  })
}

// A page keeps photo access only while its signed session answers. Pages heartbeat every two
// seconds and give up after nine without contact, so ten seconds covers one live page.
export const PHOTO_GRACE = 10000
export const MANIFEST_READ_TIMEOUT = 2000
export const PHOTO_READ_TIMEOUT = 5000
const MAX_INFLIGHT_READS = 2
const DEFAULT_SECONDS = 8
const MIN_SECONDS = 5
const MAX_SECONDS = 60
const MAX_MESSAGE_LENGTH = 120
const MAX_MESSAGE_AHEAD_MS = 8 * 24 * 60 * 60 * 1000
const CLOCK_DRIFT_TOLERANCE_MS = 1000
const FORBIDDEN_MESSAGE_CHARS = /[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/
// Photo URLs carry a key that only the page holding the live, matched session receives.
const PHOTO = /^\/photos\/([0-9a-f]{32})\/(0|[1-9]\d{0,2})$/

const ICON = /^\/icons\/([0-9a-f]{32})\/([a-z]+)\.jpg$/

function hostMessageText(raw) {
  if (typeof raw !== 'string' || FORBIDDEN_MESSAGE_CHARS.test(raw)) return null
  const text = raw.replace(/[\r\n\u2028\u2029]+/g, ' ').replace(/ +/g, ' ').trim().normalize('NFC')
  if (FORBIDDEN_MESSAGE_CHARS.test(text)) return null
  const count = [...text].length
  return count >= 1 && count <= MAX_MESSAGE_LENGTH ? text : null
}

function createReadLimiter(limitMs, schedule, cancel) {
  let inFlight = 0
  let stuck = 0
  return function run(fn) {
    if (stuck > 0 || inFlight >= MAX_INFLIGHT_READS) return Promise.resolve(null)
    inFlight++
    let timedOut = false
    let settled = false
    return new Promise(resolve => {
      const timer = schedule(() => {
        if (settled) return
        timedOut = true
        settled = true
        stuck++
        resolve(null)
      }, limitMs)
      timer?.unref?.()
      Promise.resolve().then(fn).then(
        value => {
          inFlight--
          if (timedOut) {
            stuck--
            return
          }
          if (settled) return
          settled = true
          cancel(timer)
          resolve(value)
        },
        () => {
          inFlight--
          if (timedOut) {
            stuck--
            return
          }
          if (settled) return
          settled = true
          cancel(timer)
          resolve(null)
        }
      )
    })
  }
}

function serveProof(host, tv, trial, report, assets, photos, clock = () => performance.now(), icons,
  {
    published, nowStatus, wallClock = () => Date.now(),
    manifestTimeoutMs = MANIFEST_READ_TIMEOUT, photoTimeoutMs = PHOTO_READ_TIMEOUT,
    schedule = setTimeout, cancel = clearTimeout
  } = {}) {
  const pictures = published ? new Map() : (photos?.assets ?? new Map())
  const limitManifest = published ? createReadLimiter(manifestTimeoutMs, schedule, cancel) : null
  const limitPhoto = published ? createReadLimiter(photoTimeoutMs, schedule, cancel) : null
  const readManifest = () => limitManifest(() => published.readManifest())
  const readPhoto = id => limitPhoto(() => published.readPhoto(id))
  // Photos follow the signed session, not the listener or the address. A signed heartbeat that the
  // matched session answers with active issues a random key in a response header, readable only
  // by that page. Each photo URL must carry the current key, from the same session, within
  // PHOTO_GRACE of its last heartbeat. Unsigned enrollment never grants photos.
  // With a published set, each key is bound to photosId (SHA-256 of the ordered photo list)
  // so speed or message changes do not blink photos, while the grant still records the full
  // manifest setId for now.json.
  let grant = null, photoEpoch = 0, grantSeq = 0
  let lastWall = null, maxWallOffset = null, messageBlockedSetId = null
  const holder = () => typeof trial.live === 'function' ? trial.live() ?? null : null
  // Compare wall and monotonic clocks on every published heartbeat. If the Mac's wall clock
  // jumps backward, treat messages as expired until a new manifest (setId) arrives.
  function checkClockJump(nowMono, nowWall, currentSetId) {
    if (!Number.isFinite(nowMono) || !Number.isFinite(nowWall)) {
      messageBlockedSetId = currentSetId ?? '__pending__'
      return true
    }
    const offset = nowWall - nowMono
    const jumped = lastWall !== null &&
      (nowWall < lastWall || offset < maxWallOffset - CLOCK_DRIFT_TOLERANCE_MS)
    if (jumped) {
      messageBlockedSetId = currentSetId ?? '__pending__'
      lastWall = nowWall
      maxWallOffset = offset
      return true
    }
    lastWall = nowWall
    if (maxWallOffset === null || offset > maxWallOffset) maxWallOffset = offset
    if (messageBlockedSetId === '__pending__' && currentSetId) {
      messageBlockedSetId = currentSetId
    } else if (messageBlockedSetId !== null && currentSetId && currentSetId !== messageBlockedSetId) {
      messageBlockedSetId = null
    }
    return false
  }
  function buildHomeSettings(manifest, nowWall) {
    const seconds = typeof manifest.seconds === 'number' && Number.isInteger(manifest.seconds) &&
      manifest.seconds >= MIN_SECONDS && manifest.seconds <= MAX_SECONDS
      ? manifest.seconds : DEFAULT_SECONDS
    let message = null
    if (manifest.message && typeof manifest.message === 'object' && !Array.isArray(manifest.message) &&
        messageBlockedSetId !== manifest.setId && Number.isFinite(nowWall)) {
      const text = hostMessageText(manifest.message.text)
      const until = manifest.message.until
      if (text !== null && typeof until === 'number' && Number.isSafeInteger(until) && until >= 0) {
        const left = until - nowWall
        if (left > 0 && left <= MAX_MESSAGE_AHEAD_MS) {
          message = { text, left }
        }
      }
    }
    return { seconds, message }
  }
  // Diagnostic milestones only. Never infer readiness from an asset request.
  const seen = new Set()
  function milestone(label) {
    if (seen.has(label)) return
    seen.add(label)
    report(label)
  }
  function clearNowStatus() {
    if (!nowStatus) return
    try { void nowStatus.clear() } catch {}
  }
  function updateNowStatus(setId, recent) {
    if (!nowStatus) return
    try { void nowStatus.update(setId, recent, wallClock()) } catch {}
  }
  // Retire a grant only if it is still the exact captured object so a stale request
  // can never disturb its successor's grant.
  function retireGrant(expected, clearNow = true) {
    if (!expected || grant !== expected) return false
    grant = null
    photoEpoch++
    grantSeq++
    if (clearNow) clearNowStatus()
    return true
  }
  function sync() {
    const current = grant
    if (current && (clock() >= current.until || holder() !== current.session)) {
      retireGrant(current, true)
    }
  }
  function close() {
    const current = grant
    if (current) {
      retireGrant(current, true)
      return
    }
    photoEpoch++
    grantSeq++
    clearNowStatus()
  }
  const serve = async (req, res) => {
    const deny = () => { res.writeHead(404, {Connection: 'close'}); res.end() }
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Content-Security-Policy', "default-src 'none'; connect-src 'self'; script-src 'self'; style-src 'unsafe-inline'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
    if (!req.socket.encrypted || req.socket.remoteAddress !== tv || req.headers.host !== host) return deny()
    let released = false
    const response = new AbortController()
    const disconnected = () => response.abort()
    const writable = () => !released && !response.signal.aborted && !res.destroyed &&
      !res.writableEnded && res.writable !== false && !res.socket?.destroyed &&
      res.socket?.writable !== false && !res.socket?.writableEnded
    const photo = req.method === 'GET' && PHOTO.exec(req.url)
    const icon = req.method === 'GET' && ICON.exec(req.url)
    if (photo || icon) {
      res.once?.('close', disconnected)
      try {
        const activeGrant = grant && (photo || icon)[1] === grant.token ? grant : null
        // An operator Relaunch or Stop retires the session at once, without waiting for the page.
        if (activeGrant && (clock() >= activeGrant.until || holder() !== activeGrant.session)) {
          retireGrant(activeGrant, true)
          return deny()
        }
        if (!activeGrant) return deny()
        if (icon) {
          const data = ICON_NAMES.includes(icon[2]) && icons?.get(icon[2])
          if (!data) return deny()
          res.setHeader('Cache-Control', 'private, max-age=86400')
          res.setHeader('Content-Type', 'image/jpeg')
          return res.end(data)
        }
        const index = Number(photo[2])
        if (index >= MAX_PHOTOS) return deny()
        if (!published) {
          const picture = pictures.get('/photos/' + photo[2])
          if (!picture) return deny()
          const [type, data] = picture
          res.setHeader('Content-Type', type)
          return res.end(data)
        }
        const manifest = await readManifest()
        if (grant !== activeGrant || clock() >= activeGrant.until || holder() !== activeGrant.session ||
            !manifest || typeof manifest.photosId !== 'string' || manifest.photosId !== activeGrant.photosId) {
          retireGrant(activeGrant, true)
          if (writable()) deny()
          return
        }
        if (index >= manifest.photos.length) {
          if (writable()) deny()
          return
        }
        const photoId = manifest.photos[index]
        const data = await readPhoto(photoId)
        if (!data) {
          if (writable()) deny()
          return
        }
        // Recheck manifest, session, photosId and expiry together right after reading bytes and before sending.
        const confirmed = await readManifest()
        if (grant !== activeGrant || clock() >= activeGrant.until || holder() !== activeGrant.session ||
            !confirmed || typeof confirmed.photosId !== 'string' || confirmed.photosId !== activeGrant.photosId) {
          retireGrant(activeGrant, true)
          if (writable()) deny()
          return
        }
        if (!writable()) return
        // If a newer manifest replaces the file just after this check, the page's
        // 8-second lease (from heartbeat send time, before the switch) still covers it.
        activeGrant.setId = confirmed.setId
        const recent = activeGrant.recent.filter(id => id !== photoId)
        recent.push(photoId)
        if (recent.length > 2) recent.shift()
        activeGrant.recent = recent
        updateNowStatus(activeGrant.setId, activeGrant.recent)
        res.setHeader('Content-Type', 'image/jpeg')
        res.end(data)
        return
      } finally {
        res.off?.('close', disconnected)
      }
    }
    if (req.method === 'GET' && assets.has(req.url)) {
      if (req.url === '/') milestone('Rehearsal page requested')
      if (req.url === '/proof.cjs') milestone('Signing script requested')
      res.setHeader('Content-Type', (req.url === '/' ? 'text/html' : 'text/javascript') + '; charset=utf-8')
      return res.end(req.url === '/' ? withPhotos(assets.get('/'), pictures.size) : assets.get(req.url))
    }
    if (req.method !== 'POST' || !['/begin','/event'].includes(req.url) ||
        req.headers.origin !== 'https://' + host || req.headers['content-type'] !== 'application/json') return deny()
    let data = ''
    let ownedGrant = grant && req.headers['x-hafa-photos'] === grant.token ? grant : null
    res.once?.('close', disconnected)
    try {
      for await (const chunk of req) {
        if (data.length + chunk.length > 512) return deny()
        data += chunk.toString('latin1')
      }
      const packet = JSON.parse(data)
      // Only a page presenting the current key can change its exact grant object, so a retired
      // page's late request never disturbs its successor. Its choice ends the page whatever the
      // result, so access closes before the choice is processed, including any storage wait.
      ownedGrant = grant && req.headers['x-hafa-photos'] === grant.token ? grant : null
      const event = req.url === '/event' ? packet?.[0] : null
      const heartbeat = event === 'pulse' || event === 'move'
      const choice = req.url === '/event' && !heartbeat && event !== 'focus'
      if (choice && ownedGrant) retireGrant(ownedGrant, true)
      const epoch = photoEpoch
      const beforeSession = heartbeat ? holder() : null
      if (!writable()) return
      res.setHeader('Content-Type', 'application/json')
      const release = (value, dispatch) => {
        if (!writable()) { disconnected(); return false }
        if (!dispatch()) return false
        released = true
        res.end(JSON.stringify(value))
        report('Jellyfin handoff authorized. Awaiting local confirmation.')
        return true
      }
      const result = req.url === '/begin' ? packet === null && trial.begin() : await trial.submit(packet, response.signal, release)
      // Only an active reply to a signed heartbeat grants or renews photos, so the session has
      // been matched. A heartbeat that finishes after a choice or session change cannot reopen access.
      const liveNow = holder()
      const session = heartbeat && epoch === photoEpoch && result?.state === 'active' &&
        liveNow !== null && (beforeSession === null || liveNow === beforeSession) ? liveNow : null
      let responseBody = result
      if (session !== null && published) {
        const grantBefore = grant
        const epochBefore = photoEpoch
        const seqBefore = grantSeq
        const manifest = await readManifest()
        if (!writable()) return
        // After the manifest read, recheck that this heartbeat's session is still the live one
        // and the grant hasn't moved on, so a late heartbeat never disturbs its successor.
        if (holder() === session && photoEpoch === epochBefore && grantSeq === seqBefore && grant === grantBefore) {
          const nowMono = clock()
          const nowWall = wallClock()
          checkClockJump(nowMono, nowWall, manifest?.setId ?? null)
          if (!manifest || typeof manifest.photosId !== 'string') {
            if (grantBefore) retireGrant(grantBefore, true)
            else {
              grantSeq++
              clearNowStatus()
            }
            res.setHeader('X-Hafa-Photo-Count', '0')
          } else {
            const count = manifest.photos.length
            const samePhotos = ownedGrant !== null && grant === ownedGrant &&
              ownedGrant.session === session && ownedGrant.photosId === manifest.photosId && nowMono < ownedGrant.until
            if (samePhotos) {
              ownedGrant.until = nowMono + PHOTO_GRACE
              ownedGrant.setId = manifest.setId
              grantSeq++
              if (count > 0 && ownedGrant.recent.length > 0) {
                updateNowStatus(ownedGrant.setId, ownedGrant.recent)
              } else if (count === 0) {
                clearNowStatus()
              }
            } else {
              if (grantBefore) retireGrant(grantBefore, false)
              grant = { token: randomBytes(16).toString('hex'), session,
                photosId: manifest.photosId, setId: manifest.setId,
                until: nowMono + PHOTO_GRACE, recent: [] }
              grantSeq++
              clearNowStatus()
            }
            res.setHeader('X-Hafa-Photos', grant.token)
            res.setHeader('X-Hafa-Photo-Count', String(count))
            if (icons?.size) res.setHeader('X-Hafa-Icons', ICON_NAMES.filter(name => icons.has(name)).join(','))
            responseBody = { ...result, home: buildHomeSettings(manifest, nowWall) }
          }
        } else if (grantBefore && grantBefore.session === session && holder() !== session) {
          retireGrant(grantBefore, true)
        }
      } else if (session !== null) {
        if (ownedGrant !== null && grant === ownedGrant && ownedGrant.session === session && clock() < ownedGrant.until) {
          ownedGrant.until = clock() + PHOTO_GRACE
          grantSeq++
        } else {
          grant = { token: randomBytes(16).toString('hex'), session, until: clock() + PHOTO_GRACE }
          grantSeq++
        }
        res.setHeader('X-Hafa-Photos', grant.token)
        res.setHeader('X-Hafa-Photo-Count', String(pictures.size))
        if (icons?.size) res.setHeader('X-Hafa-Icons', ICON_NAMES.filter(name => icons.has(name)).join(','))
      } else if (ownedGrant && (!result || result.state === 'simulated')) {
        retireGrant(ownedGrant, true)
      }
      if (!writable()) return
      if (!result) return deny()
      if (req.url === '/begin') milestone('Enrollment started')
      if (result.state === 'simulated') report('Choice verified. No app launched.')
      if (packet?.[0] === 'focus') report('Compare with TV: ' + trial.comparison().match(/..../g).join(' ') + '  Type match if identical.')
      res.end(JSON.stringify(responseBody))
    } catch {
      retireGrant(ownedGrant, true)
      if (writable()) deny()
    } finally {
      res.off?.('close', disconnected)
    }
  }
  serve.sync = sync
  serve.close = close
  return serve
}

export function supervise(terminal, origin, shutdown, now, schedule = setInterval) {
  let trial, interval, stopped = false
  function stop() {
    if (stopped) return
    stopped = true
    trial?.stop()
    clearInterval(interval)
    shutdown()
    terminal.close()
  }
  // The operator arms the ten-second check only once the TV is ready.
  terminal.on('line', line => {
    if (stopped) return
    if (!trial && line === 'start') {
      trial = choiceTrial(origin, now)
      interval = schedule(() => { if (!trial.live()) stop() }, 200)
      return
    }
    if (line === 'match' && trial?.confirm(trial.comparison())) return
    stop()
  })
  terminal.once('close', stop)
  terminal.on('SIGINT', stop)
  return {
    begin: () => trial?.begin(),
    submit: packet => trial?.submit(packet),
    comparison: () => trial?.comparison(),
    stop
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {LOCAL, TV, NAME, CERT, KEY} = process.env
  if (!process.stdin.isTTY || !process.stdout.isTTY || LOCAL === TV ||
      ![LOCAL, TV].every(x => isIPv4(x) && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(x)) ||
      !launcherName(NAME)) throw Error('Check trial settings')
  const host = NAME + ':8754'
  const terminal = createInterface({input:process.stdin, output:process.stdout})
  let server
  const session = supervise(terminal, 'https://' + host, () => {
    server?.close()
    server?.closeAllConnections()
  })
  const stop = session.stop
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  try {
    const serve = handler(host, TV, session, console.log)
    server = createServer({cert:readFileSync(CERT), key:readFileSync(KEY), minVersion:'TLSv1.2'}, serve)
    server.on('error', () => { console.error('Trial unavailable'); stop() })
    server.listen(8754, LOCAL, () => console.log('Type start just before opening the page. Any other input stops.'))
    setTimeout(stop, 900000).unref()
  } catch { console.error('Check trial certificate and key'); stop() }
}
