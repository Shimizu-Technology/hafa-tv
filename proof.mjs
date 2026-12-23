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
  photos, published, nowStatus, icons, clock, wallClock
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
  grid.set('/', grid.get('/').replace('Navigation test only. Use the arrows to move and OK to check a tile.',
    'Checking the TV connection…'))
  grid.set('/proof.cjs', asset('grid.cjs'))
  return serveProof(host, tv, page, report, grid, photos, clock, icons, { published, nowStatus, wallClock })
}

// A page keeps photo access only while its signed session answers. Pages heartbeat every two
// seconds and give up after nine without contact, so ten seconds covers one live page.
export const PHOTO_GRACE = 10000
// Photo URLs carry a key that only the page holding the live, matched session receives.
const PHOTO = /^\/photos\/([0-9a-f]{32})\/(0|[1-9]\d{0,2})$/

const ICON = /^\/icons\/([0-9a-f]{32})\/([a-z]+)\.jpg$/

function serveProof(host, tv, trial, report, assets, photos, clock = () => performance.now(), icons,
  { published, nowStatus, wallClock = () => Date.now() } = {}) {
  const pictures = published ? new Map() : (photos?.assets ?? new Map())
  // Photos follow the signed session, not the listener or the address. A signed heartbeat that the
  // matched session answers with active issues a random key in a response header, readable only
  // by that page. Each photo URL must carry the current key, from the same session, within
  // PHOTO_GRACE of its last heartbeat. Unsigned enrollment never grants photos.
  // With a published set, each key is also bound to the manifest set ID (SHA-256 of manifest bytes).
  let grant = null, photoEpoch = 0, grantSeq = 0
  const holder = () => typeof trial.live === 'function' ? trial.live() ?? null : null
  // Diagnostic milestones only. Never infer readiness from an asset request.
  const seen = new Set()
  function milestone(label) {
    if (seen.has(label)) return
    seen.add(label)
    report(label)
  }
  function retireGrant(clearNow = true) {
    if (!grant) return null
    grant = null
    photoEpoch++
    grantSeq++
    return clearNow && nowStatus ? nowStatus.clear() : null
  }
  function sync() {
    if (grant && (clock() >= grant.until || holder() !== grant.session)) {
      return retireGrant(true)
    }
    return null
  }
  function close() {
    grant = null
    photoEpoch++
    grantSeq++
    return nowStatus ? nowStatus.clear() : Promise.resolve()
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
        const current = !!grant && (photo || icon)[1] === grant.token
        // An operator Relaunch or Stop retires the session at once, without waiting for the page.
        if (current && (clock() >= grant.until || holder() !== grant.session)) {
          const clearing = retireGrant(true)
          deny()
          await clearing
          return
        }
        if (!current || !grant) return deny()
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
        const activeGrant = grant
        const manifest = await published.readManifest()
        if (grant !== activeGrant || clock() >= activeGrant.until || holder() !== activeGrant.session ||
            !manifest || manifest.setId !== activeGrant.setId) {
          const clearing = grant === activeGrant ? retireGrant(true) : null
          if (writable()) deny()
          await clearing
          return
        }
        if (index >= manifest.photos.length) {
          if (writable()) deny()
          return
        }
        const photoId = manifest.photos[index]
        const data = await published.readPhoto(photoId)
        if (!data) {
          if (writable()) deny()
          return
        }
        // Recheck manifest, session, set ID and expiry together right after reading bytes and before sending.
        const confirmed = await published.readManifest()
        if (grant !== activeGrant || clock() >= activeGrant.until || holder() !== activeGrant.session ||
            !confirmed || confirmed.setId !== activeGrant.setId) {
          const clearing = grant === activeGrant ? retireGrant(true) : null
          if (writable()) deny()
          await clearing
          return
        }
        if (!writable()) return
        const recent = activeGrant.recent.filter(id => id !== photoId)
        recent.push(photoId)
        if (recent.length > 2) recent.shift()
        activeGrant.recent = recent
        const statusOp = nowStatus ? nowStatus.update(activeGrant.setId, activeGrant.recent, wallClock()) : null
        res.setHeader('Content-Type', 'image/jpeg')
        res.end(data)
        await statusOp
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
    res.once?.('close', disconnected)
    try {
      for await (const chunk of req) {
        if (data.length + chunk.length > 512) return deny()
        data += chunk.toString('latin1')
      }
      const packet = JSON.parse(data)
      // Only a page presenting the current key can change its grant, so a retired page's late
      // request never disturbs its successor. Its choice ends the page whatever the result,
      // so access closes before the choice is processed, including any storage wait.
      const owns = !!grant && req.headers['x-hafa-photos'] === grant.token
      const event = req.url === '/event' ? packet?.[0] : null
      const heartbeat = event === 'pulse' || event === 'move'
      const choice = req.url === '/event' && !heartbeat && event !== 'focus'
      let statusOp = null
      if (choice && owns) statusOp = retireGrant(true)
      const epoch = photoEpoch
      const beforeSession = heartbeat ? holder() : null
      if (!writable()) { await statusOp; return }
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
      if (session !== null && published) {
        const grantBefore = grant
        const epochBefore = photoEpoch
        const seqBefore = grantSeq
        const manifest = await published.readManifest()
        if (!writable()) { await statusOp; return }
        // After the manifest read, recheck that this heartbeat's session is still the live one
        // and the grant hasn't moved on, so a late heartbeat never disturbs its successor.
        if (holder() === session && photoEpoch === epochBefore && grantSeq === seqBefore && grant === grantBefore) {
          if (!manifest) {
            if (grant) {
              grant = null
              photoEpoch++
            }
            grantSeq++
            statusOp = nowStatus ? nowStatus.clear() : statusOp
            res.setHeader('X-Hafa-Photo-Count', '0')
          } else {
            const count = manifest.photos.length
            const sameSet = owns && grant?.session === session && grant?.setId === manifest.setId && clock() < grant.until
            if (sameSet) {
              grant.until = clock() + PHOTO_GRACE
              grantSeq++
              if (count > 0 && grant.recent.length > 0) {
                statusOp = nowStatus ? nowStatus.update(grant.setId, grant.recent, wallClock()) : statusOp
              } else if (count === 0) {
                statusOp = nowStatus ? nowStatus.clear() : statusOp
              }
            } else {
              const hadGrant = !!grant
              grant = { token: randomBytes(16).toString('hex'), session, setId: manifest.setId,
                until: clock() + PHOTO_GRACE, recent: [] }
              if (hadGrant) photoEpoch++
              grantSeq++
              statusOp = nowStatus ? nowStatus.clear() : statusOp
            }
            res.setHeader('X-Hafa-Photos', grant.token)
            res.setHeader('X-Hafa-Photo-Count', String(count))
            if (icons?.size) res.setHeader('X-Hafa-Icons', ICON_NAMES.filter(name => icons.has(name)).join(','))
          }
        } else if (grant && grant.session === session && holder() !== session) {
          statusOp = retireGrant(true) ?? statusOp
        }
      } else if (session !== null) {
        if (owns && grant?.session === session && clock() < grant.until) {
          grant.until = clock() + PHOTO_GRACE
          grantSeq++
        } else {
          grant = { token: randomBytes(16).toString('hex'), session, until: clock() + PHOTO_GRACE }
          grantSeq++
        }
        res.setHeader('X-Hafa-Photos', grant.token)
        res.setHeader('X-Hafa-Photo-Count', String(pictures.size))
        if (icons?.size) res.setHeader('X-Hafa-Icons', ICON_NAMES.filter(name => icons.has(name)).join(','))
      } else if (owns && (!result || result.state === 'simulated')) {
        statusOp = retireGrant(true) ?? statusOp
      }
      if (!writable()) { await statusOp; return }
      if (!result) { deny(); await statusOp; return }
      if (req.url === '/begin') milestone('Enrollment started')
      if (result.state === 'simulated') report('Choice verified. No app launched.')
      if (packet?.[0] === 'focus') report('Compare with TV: ' + trial.comparison().match(/..../g).join(' ') + '  Type match if identical.')
      res.end(JSON.stringify(result))
      await statusOp
    } catch {
      const clearing = grant && req.headers['x-hafa-photos'] === grant.token ? retireGrant(true) : null
      if (writable()) deny()
      await clearing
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
