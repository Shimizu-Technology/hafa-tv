import { createServer } from 'node:https'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { isIPv4 } from 'node:net'
import { pathToFileURL } from 'node:url'
import { createInterface } from 'node:readline'
import { choiceTrial } from './choice.mjs'
import { ICON_NAMES, withPhotos } from './photos.mjs'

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

// Same restricted surface with the tile simulator. The operator stays outside HTTP.
export function gridHandler(host, tv, page, report, {
  jellyfinLocal, combinedTrial = false, nativeTrial = false,
  comesBack = false, photos, published, nowStatus, icons, cards, clock, wallClock,
  manifestTimeoutMs = MANIFEST_READ_TIMEOUT, photoTimeoutMs = PHOTO_READ_TIMEOUT,
  schedule = setTimeout, cancel = clearTimeout,
  gamesHost
} = {}) {
  if (typeof combinedTrial !== 'boolean' || (combinedTrial && !jellyfinLocal)) {
    throw Error('Combined grid requires a local frontend')
  }
  if (typeof nativeTrial !== 'boolean' || (nativeTrial && jellyfinLocal !== undefined)) {
    throw Error('Native-only grid cannot use a local frontend')
  }
  if (gamesHost !== undefined && (!launcherName(gamesHost) || gamesHost === host.replace(/:8754$/, ''))) {
    throw Error('Expected a valid distinct games host')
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
  // Only the TV service opens a lost page again, so only there may the page say so.
  if (comesBack) {
    grid.set('/', grid.get('/').replace('<main id="proof-trial"', '<main id="proof-trial" data-comes-back="true"'))
  }
  if (gamesHost !== undefined) {
    grid.set('/', grid.get('/')
      .replace('<main id="proof-trial"', `<main id="proof-trial" data-games-host="${gamesHost}"`)
      .replace('<nav aria-label="Favorites">',
        '<button id="games" type="button" aria-disabled="true" data-unavailable="true">Games</button>\n<nav aria-label="Favorites">'))
  }
  grid.set('/', grid.get('/').replace('Navigation test only. Use the arrows to move and OK to check a tile.',
    'Checking the TV connection…'))
  grid.set('/proof.cjs', asset('grid.cjs'))
  if (cards) {
    const signed = page
    page = { ...signed, begin() {
      const start = signed.begin()
      return start && { ...start, cards }
    } }
  }
  return serveProof(host, tv, page, report, grid, photos, clock, icons, {
    published, nowStatus, wallClock, manifestTimeoutMs, photoTimeoutMs, schedule, cancel,
    gamesEnabled: gamesHost !== undefined
  })
}

// A page keeps photo access only while its signed session answers. Pages heartbeat every two
// seconds and give up after nine without contact, so ten seconds covers one live page.
export const PHOTO_GRACE = 10000
// A published page drops its photos eight seconds after sending its last answered heartbeat.
const PHOTO_LEASE = 8000
export const MANIFEST_READ_TIMEOUT = 2000
export const PHOTO_READ_TIMEOUT = 5000
const MAX_INFLIGHT_READS = 2
// Allowed difference between the wall and monotonic clocks: a small step, plus the most
// a time service may slew (500 parts per million) since the last heartbeat.
const CLOCK_STEP_MS = 1000
const CLOCK_SLEW = 0.0005
// Messages last at most seven days. The Mac Favorites bundle has no published-manifest.mjs to import.
const MAX_MESSAGE_AHEAD_MS = 8 * 24 * 60 * 60 * 1000
// Photo URLs carry a key that only the page holding the live, matched session receives.
const PHOTO = /^\/photos\/([0-9a-f]{32})\/(0|[1-9]\d{0,3})$/
// "Show on the TV now": the key, the request and 1 when the page dropped a photo it had loaded ahead.
const SHOW_PHOTO = /^\/photos\/([0-9a-f]{32})\/show\/([0-9a-f]{32})\/([01])$/
// The same values as in published-manifest.mjs, which this bundle can't import. A test keeps them equal.
export const SHOW_MS = 30_000
export const SHOW_FRESH_MS = 5_000
// Time for the page to fade the photo in after it has it.
const SHOW_SLACK_MS = 3_000

// Left and Right on the TV's remote while the photos fill the screen: two fixed words of the signed session.
// The page names the photo on its screen with the number or the ticket it asked for it with, or says that there is none.
const FRONT = /^(?:none|0|[1-9]\d{0,3}|[0-9a-f]{32})$/
const STEPS = { back: -1, forward: 1 }
// All that a step waits for has to fit in here, from the first read on. The page takes the TV service for lost after
// nine seconds, and photos that go on matter more than Left.
const STEP_READ_MS = 2000
// As many as a published set can have. What is remembered is one entry a photo.
const MAX_PLAYED = 5000

const ICON = /^\/icons\/([0-9a-f]{32})\/([a-z]+)\.jpg$/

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
    schedule = setTimeout, cancel = clearTimeout,
    gamesEnabled = false
  } = {}) {
  const pictures = published ? new Map() : (photos?.assets ?? new Map())
  const limitManifest = published ? createReadLimiter(manifestTimeoutMs, schedule, cancel) : null
  const limitPhoto = published ? createReadLimiter(photoTimeoutMs, schedule, cancel) : null
  const readManifest = () => limitManifest(() => published.readManifest())
  const readPhoto = id => limitPhoto(() => published.readPhoto(id))
  // What `read` finds, or undefined when it isn't there by `end`. A late one is dropped.
  const inTime = (read, end) => new Promise(resolve => {
    if (clock() >= end) return resolve()
    const timer = schedule(resolve, end - clock())
    timer?.unref?.()
    read().then(value => {
      cancel(timer)
      resolve(clock() < end ? value : undefined)
    })
  })
  // Photos follow the signed session, not the listener or the address. A signed heartbeat that the
  // matched session answers with active issues a random key in a response header, readable only
  // by that page. Each photo URL must carry the current key, from the same session, within
  // PHOTO_GRACE of its last heartbeat. Unsigned enrollment never grants photos.
  // With a published set, each key is bound to photosId (SHA-256 of the ordered photo list)
  // so speed or message changes do not blink photos, while the grant still records the full
  // manifest setId for now.json.
  // With published.order the host picks each photo, so a round continues across keys and page
  // loads. The number in the URL then only tells the page's requests apart: the same one again
  // is the same photo.
  let grant = null, photoEpoch = 0, grantSeq = 0
  let lastMono = null, lastOffset = null, messageBlockedSetId = null
  // "Show on the TV now". A request counts only when it was made after this host started, and only
  // once, so neither a restart of the host nor a new page ever shows it again.
  const startedMono = clock()
  const taken = new Set()
  let showing = null
  // The photos that were really in front and when last, oldest first. It outlives pages and keys.
  const played = new Map()
  let lastGrant = null
  const holder = () => typeof trial.live === 'function' ? trial.live() ?? null : null
  // If the Mac's wall clock jumps backward, an earlier message could come back. Withhold
  // messages until a new manifest (setId) arrives. Compare with the last heartbeat only, so
  // ordinary drift between the two clocks over days never looks like a jump.
  function checkClockJump(nowMono, nowWall, currentSetId) {
    const offset = nowWall - nowMono
    if (lastOffset !== null &&
        offset < lastOffset - CLOCK_STEP_MS - CLOCK_SLEW * (nowMono - lastMono)) {
      messageBlockedSetId = currentSetId ?? '__pending__'
    } else if (currentSetId) {
      if (messageBlockedSetId === '__pending__') messageBlockedSetId = currentSetId
      else if (messageBlockedSetId !== currentSetId) messageBlockedSetId = null
    }
    lastMono = nowMono
    lastOffset = offset
  }
  // The manifest reader has already checked the speed, the message text and the theme.
  function homeSettings({ seconds, message, theme, setId }, nowWall) {
    const left = message && messageBlockedSetId !== setId ? message.until - nowWall : 0
    return {
      seconds,
      ...(theme === 'auto' ? {} : { theme }), // The page goes by the date unless it is told otherwise.
      message: left > 0 && left <= MAX_MESSAGE_AHEAD_MS ? { text: message.text, left } : null
    }
  }
  // Which photos this page was given last, under the number or the request it asked with. The page hears
  // when those are from, and nothing about any other.
  function given(current, name, photo) {
    current.given.delete(name)
    current.given.set(name, photo)
    if (current.given.size > 16) current.given.delete(current.given.keys().next().value)
  }
  function datesFor(manifest, current) {
    const taken = {}
    for (const [name, photo] of current.given) {
      const date = manifest.taken?.get(photo)
      if (date) taken[name] = date
    }
    return Object.keys(taken).length ? { taken } : null
  }
  function inFront(current, photo) {
    gone(current)
    played.delete(photo)
    played.set(photo, clock())
    if (played.size > MAX_PLAYED) played.delete(played.keys().next().value)
    current.front = photo
  }
  function gone(current) {
    if (played.has(current.front)) played.set(current.front, clock()) // It was on until now.
    current.front = null
  }
  // By what the page asked for, this photo came up. It counts for the round, until the page says otherwise.
  // Only a page that never says what's on its screen is taken at that.
  function likelyUp(current, photo, counts = true) {
    const news = counts && published.order?.shown(photo) !== false
    if (!current.speaks) return inFront(current, photo)
    if (counts) current.unsaid.set(photo, news)
  }
  // The photo loaded ahead has come in by itself. A walk back is over with that.
  function cameIn(current) {
    const photo = current.waiting
    if (!photo) return
    current.waiting = null
    likelyUp(current, photo)
    if (!current.speaks) walkOver(photo)
    return photo
  }
  function walkOver(photo) {
    if (showing?.back && showing.servedAt !== null && showing.photo !== photo) showing = null
  }
  // What the page says is on its screen. Only a report: it can name nothing but a photo it was given, and any
  // other word is ignored.
  function hear(current, name) {
    const photo = name === 'none' ? null : current.given.get(name)
    if (photo === undefined) return
    current.coming = null
    // With nothing on the screen, the photo sent last may still be on its way there: a TV can take longer over it than
    // the page takes to its next word.
    const onItsWay = photo === null && current.unsaid.has(current.recent.at(-1)) ? current.recent.at(-1) : null
    // Asked for and never seen: broken. It gets another turn.
    for (const [id, news] of current.unsaid) {
      if (id === photo || id === onItsWay) continue
      if (news) published.order?.missed?.(id)
      if (id !== current.front) current.recent = current.recent.filter(other => other !== id)
    }
    const counted = current.unsaid.has(photo) // A new round may have begun since, and there it still has its turn.
    for (const id of [...current.unsaid.keys()]) if (id !== onItsWay) current.unsaid.delete(id)
    current.blank = photo === null
    if (current.blank) return gone(current)
    given(current, name, photo) // It stays known for as long as it's in front.
    if (current.waiting === photo) current.waiting = null
    // The next one that's sent is for later, so the one in front has to be known here.
    if (!current.recent.includes(photo)) current.recent = [photo, ...(current.waiting ? [current.waiting] : [])]
    if (photo === current.front) return
    if (!counted && !current.quiet.has(name)) published.order?.shown(photo)
    inFront(current, photo)
    walkOver(photo)
  }
  // The page has dropped the photo it had loaded ahead. It was never on screen, so it stays in the round,
  // and one still being read for the page is refused.
  function dropAhead(current) {
    const dropped = current.waiting
    current.waiting = null
    current.last = null
    current.recent = current.recent.filter(id => id !== dropped)
    current.showSeq = (current.showSeq ?? 0) + 1
  }
  // The page has the photo somebody asked for, and brings it in at once.
  function bringIn(current, asked, listed) {
    asked.servedAt = clock()
    current.showSeq = (current.showSeq ?? 0) + 1
    // Without a photo loaded ahead, the one waiting is the one on screen.
    cameIn(current)
    current.last = null
    // One that was called back had its turn, maybe in the round before, so the round knows nothing of it.
    if (asked.back || !listed) current.quiet.add(asked.request)
    if (current.quiet.size > 16) current.quiet.delete(current.quiet.values().next().value)
    likelyUp(current, asked.photo, listed && !asked.back)
    current.coming = asked.photo
    current.recent = asked.back ? [asked.photo] : [...current.recent.filter(id => id !== asked.photo), asked.photo].slice(-2)
  }
  // One photo back or forward from the one in front. The walk goes along a copy of what was played, so it
  // stays in place while its own photos come in front again. Past the newest one the show goes on.
  async function goStep(current, manifest, step, end) {
    const back = showing?.back && showing.grant === current ? showing : null
    if (!current.front || (!back && step > 0)) return
    let { photos, times, at } = back ?? {}
    if (!back) {
      // From before this host started only the order is known, not when.
      photos = [...new Set([...(published.order?.earlier?.() ?? []).filter(id => !played.has(id)), ...played.keys()])]
        .filter(id => id !== current.front)
      photos.push(current.front)
      times = new Map(played)
      times.set(current.front, clock())
      at = photos.length - 1
    }
    const listed = new Set(manifest.photos)
    let data = null
    for (at += step; at >= 0 && at < photos.length; at += step) {
      data = listed.has(photos[at]) ? await inTime(() => readPhoto(photos[at]), end) : null
      if (data === undefined) return
      if (data) break
    }
    if (data) {
      const confirmed = await inTime(readManifest, end)
      if (confirmed?.photosId !== current.photosId) return
    }
    if (grant !== current || holder() !== current.session || clock() >= current.until || showing !== back && showing?.back) return
    if (!data) {
      if (step > 0) showing = null
      return
    }
    const photo = photos[at], nowMono = clock()
    // The page may still have it, under the name it asked for it with last.
    const have = [...current.given].findLast(([, id]) => id === photo)?.[0]
    showing = {
      back: true, request: randomBytes(16).toString('hex'), photo, data, grant: current, takenAt: nowMono, servedAt: null,
      stays: staying(manifest), photos, times, at, have,
      ago: times.has(photo) ? Math.max(0, Math.round(nowMono - times.get(photo))) : null,
      older: photos.slice(0, at).some(id => listed.has(id))
    }
    given(current, showing.request, photo)
    if (have === undefined) return
    if (current.waiting) dropAhead(current)
    bringIn(current, showing, true)
    updateNowStatus(current)
  }
  // Never shorter than the other photos. The page takes at most 60 seconds, the slowest speed there is.
  const staying = manifest => Math.min(60_000, Math.max(SHOW_MS, (manifest.seconds ?? 0) * 1000))
  // The list changed, and with it the key. A photo called back stays if it is in the new list too, and
  // the page keeps it only because this answer says so.
  function carryOver(current, manifest, nowMono) {
    if (lastGrant?.session !== current.session) return
    current.front = lastGrant.front
    if (!showing?.back) return
    if (showing.grant.session !== current.session || showEnded(showing, nowMono) || !manifest.photos.includes(showing.photo)) {
      showing = null
      return
    }
    showing.grant = current
    showing.have = undefined
    given(current, showing.request, showing.photo)
    if (showing.servedAt === null) return
    current.recent = [showing.photo]
    current.quiet.add(showing.request)
    if (current.front !== showing.photo) current.coming = showing.photo
  }
  function showEnded(current, nowMono) {
    return current.servedAt === null
      ? nowMono - current.takenAt > SHOW_FRESH_MS + photoTimeoutMs
      : nowMono - current.servedAt > current.stays + SHOW_SLACK_MS
  }
  // The manifest's request, for this grant. A new one is taken while it is at most SHOW_FRESH_MS old
  // by the wall clock, younger than this host by the monotonic one, and not from before a backward
  // jump of the wall clock (the manifest is rewritten for every request, so a new one has a new setId).
  // Anything else, and the photos simply go on.
  function showFor(manifest, current, nowMono, nowWall) {
    const wanted = manifest.show
    const age = wanted ? nowWall - wanted.at : -1
    const fresh = !!wanted && !taken.has(wanted.request) && messageBlockedSetId !== manifest.setId &&
      age >= 0 && age <= SHOW_FRESH_MS && age <= nowMono - startedMono
    if (showing && (showing.grant !== current || showEnded(showing, nowMono) ||
        (showing.back ? fresh || !manifest.photos.includes(showing.photo)
          : wanted?.request !== showing.request || wanted.photo !== showing.photo))) {
      const { photo, request, back } = showing
      // It's over, so the TV no longer reports it, also when there is just one other photo to go back to.
      // While another one replaces it, it stays on screen a moment longer.
      if (showing.grant === current && current.waiting !== photo && (back ? !fresh : !wanted || wanted.request === request)) {
        const rest = current.recent.filter(id => id !== photo)
        if (rest.length) current.recent = rest
      }
      showing = null
    }
    if (!showing && fresh) {
      taken.add(wanted.request)
      if (taken.size > 64) taken.delete(taken.values().next().value)
      showing = { request: wanted.request, photo: wanted.photo, grant: current, takenAt: nowMono, servedAt: null, stays: staying(manifest) }
      given(current, wanted.request, wanted.photo) // So the photo comes in with its date.
    }
    return showing
  }
  function showAnswer(show) {
    if (!show) return null
    const { request, stays, back, ago, older, have } = show
    return { ticket: request, left: stays,
      ...(back && { back: { older, ...(ago !== null && { ago }), ...(have !== undefined && { have }) } }) }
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
  function updateNowStatus(current) {
    if (!nowStatus) return
    if (!current.speaks) {
      try { void nowStatus.update(current.setId, current.recent, wallClock()) } catch {}
      return
    }
    // A photo just sent on request is up in a moment. After that it's what the page says.
    const front = current.coming ?? current.front
    if (!front && current.blank) return clearNowStatus()
    const photos = !front || current.recent.includes(front) ? current.recent : [front, ...current.recent.slice(-1)]
    try { void nowStatus.update(current.setId, photos, wallClock(), front ?? undefined) } catch {}
  }
  // Retire a grant only if it is still the exact captured object so a stale request
  // can never disturb its successor's grant.
  function retireGrant(expected, clearNow = true) {
    if (!expected || grant !== expected) return false
    grant = null
    lastGrant = expected
    if (!showing?.back) showing = null // A new list retires the key too, and a photo called back may stay.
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
    showing = null
    const current = grant
    if (current) {
      retireGrant(current, true)
      return
    }
    photoEpoch++
    grantSeq++
    clearNowStatus()
  }
  // The photo somebody asked for. Only the grant that took the request gets it, only while the
  // manifest still asks for it, and the order of the show goes on around it: the photo it shows
  // counts as shown, and one the page had only loaded ahead stays in the round.
  async function serveShow(activeGrant, ticket, droppedAhead, writable, deny, res) {
    const current = showing
    // Whatever becomes of this request.
    if (droppedAhead) dropAhead(activeGrant)
    if (!current || current.grant !== activeGrant || current.request !== ticket || showEnded(current, clock())) {
      return deny()
    }
    const live = manifest => grant === activeGrant && clock() < activeGrant.until && holder() === activeGrant.session &&
      !!manifest && typeof manifest.photosId === 'string' && manifest.photosId === activeGrant.photosId
    const asked = manifest => showing === current && (current.back ? manifest.photos.includes(current.photo)
      : manifest.show?.request === current.request && manifest.show.photo === current.photo)
    const manifest = await readManifest()
    if (!live(manifest)) {
      retireGrant(activeGrant, true)
      if (writable()) deny()
      return
    }
    if (!asked(manifest)) {
      if (showing === current) showing = null
      if (writable()) deny()
      return
    }
    const data = current.data ?? await readPhoto(current.photo)
    const confirmed = data && await readManifest()
    if (data && !live(confirmed)) {
      retireGrant(activeGrant, true)
      if (writable()) deny()
      return
    }
    if (!data || !asked(confirmed)) {
      if (writable()) deny()
      return
    }
    if (!writable()) return
    if (current.servedAt === null) bringIn(activeGrant, current, confirmed.photos.includes(current.photo))
    activeGrant.setId = confirmed.setId
    updateNowStatus(activeGrant)
    res.setHeader('Content-Type', 'image/jpeg')
    res.end(data)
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
    const asked = req.method === 'GET' && SHOW_PHOTO.exec(req.url)
    if (photo || icon || asked) {
      res.once?.('close', disconnected)
      try {
        const activeGrant = grant && (photo || icon || asked)[1] === grant.token ? grant : null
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
        if (asked) return await serveShow(activeGrant, asked[2], asked[3] === '1', writable, deny, res)
        const index = Number(photo[2])
        const showSeq = activeGrant.showSeq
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
        const order = published.order
        let photoId = manifest.photos[index]
        if (order && activeGrant.last?.index === index) photoId = activeGrant.last.photoId
        else if (order) {
          // The page loads one photo ahead, so asking for another means the last one was on screen.
          const up = cameIn(activeGrant) ?? activeGrant.coming ?? [...activeGrant.unsaid.keys()].at(-1) ?? activeGrant.front
          photoId = order.next(manifest.photos, activeGrant.reading, up)
          activeGrant.last = { index, photoId }
        }
        activeGrant.reading.add(photoId)
        const data = await readPhoto(photoId)
        if (!data) {
          activeGrant.reading.delete(photoId)
          if (activeGrant.last?.photoId === photoId) activeGrant.last = null
          order?.failed(photoId)
          if (writable()) deny()
          return
        }
        // Recheck manifest, session, photosId and expiry together right after reading bytes and before sending.
        const confirmed = await readManifest()
        activeGrant.reading.delete(photoId)
        if (grant !== activeGrant || clock() >= activeGrant.until || holder() !== activeGrant.session ||
            !confirmed || typeof confirmed.photosId !== 'string' || confirmed.photosId !== activeGrant.photosId) {
          retireGrant(activeGrant, true)
          if (writable()) deny()
          return
        }
        // A photo was shown on request meanwhile, and the page dropped this one. It stays in the round.
        if (activeGrant.showSeq !== showSeq) {
          if (writable()) deny()
          return
        }
        if (!writable()) return
        // If a newer manifest replaces the file just after this check, the page's
        // 8-second lease (from heartbeat send time, before the switch) still covers it.
        activeGrant.setId = confirmed.setId
        // The first photo appears at once. A later one waits in the page, and if the session ends
        // before it shows, it stays in this round.
        if (activeGrant.recent.length) activeGrant.waiting = photoId
        else {
          if (activeGrant.speaks) {
            // Nothing was on before, and this one may be broken. The report begins with what the page says is there.
            activeGrant.blank = !activeGrant.front
            gone(activeGrant) // The page began anew. What was on before is no longer there.
          }
          likelyUp(activeGrant, photoId)
        }
        const recent = activeGrant.recent.filter(id => id !== photoId)
        recent.push(photoId)
        if (recent.length > 2) recent.shift()
        activeGrant.recent = recent
        updateNowStatus(activeGrant)
        given(activeGrant, photo[2], photoId)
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
      const step = published && Object.hasOwn(STEPS, event ?? '') ? STEPS[event] : 0
      const heartbeat = event === 'pulse' || event === 'move' || step !== 0 || (gamesEnabled && event === 'Games')
      const choice = req.url === '/event' && !heartbeat && event !== 'focus'
      const front = req.headers['x-hafa-front'], speaks = typeof front === 'string' && FRONT.test(front)
      if (choice && ownedGrant && speaks) hear(ownedGrant, front)
      if (choice && ownedGrant) retireGrant(ownedGrant, true)
      const epoch = photoEpoch
      const beforeSession = heartbeat ? holder() : null
      if (!writable()) return
      res.setHeader('Content-Type', 'application/json')
      const release = (value, dispatch) => {
        if (!writable()) { disconnected(); return false }
        if (!dispatch()) return false
        if (ownedGrant) retireGrant(ownedGrant, true)
        released = true
        res.end(JSON.stringify(value))
        report(value?.state === 'gameHandoff'
          ? 'Game handoff authorized.'
          : 'Jellyfin handoff authorized. Awaiting local confirmation.')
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
        const stepEnd = clock() + STEP_READ_MS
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
            // Past its lease the page has already dropped its photos. A new key starts it afresh, so
            // the photo it had loaded ahead stays in the round.
            // A new list may have retired the page's key meanwhile. What it says is still about that one.
            const spokenOf = ownedGrant && grant === ownedGrant ? ownedGrant
              : !grant && lastGrant?.token === req.headers['x-hafa-photos'] ? lastGrant : null
            if (speaks && spokenOf?.session === session) hear(spokenOf, front)
            const samePhotos = ownedGrant !== null && grant === ownedGrant &&
              ownedGrant.session === session && ownedGrant.photosId === manifest.photosId &&
              nowMono < ownedGrant.until - PHOTO_GRACE + PHOTO_LEASE
            if (samePhotos) {
              ownedGrant.until = nowMono + PHOTO_GRACE
              ownedGrant.setId = manifest.setId
              grantSeq++
              if (count > 0 && ownedGrant.recent.length > 0) {
                updateNowStatus(ownedGrant)
              } else if (count === 0) {
                clearNowStatus()
              }
            } else {
              if (grantBefore) retireGrant(grantBefore, false)
              grant = { token: randomBytes(16).toString('hex'), session,
                photosId: manifest.photosId, setId: manifest.setId,
                until: nowMono + PHOTO_GRACE, recent: [], reading: new Set(), given: new Map(),
                speaks, coming: null, blank: false, unsaid: new Map(), quiet: new Set() }
              grantSeq++
              carryOver(grant, manifest, nowMono)
              if (grant.recent.length) updateNowStatus(grant)
              else clearNowStatus()
            }
            res.setHeader('X-Hafa-Photos', grant.token)
            res.setHeader('X-Hafa-Photo-Count', String(count))
            if (icons?.size) res.setHeader('X-Hafa-Icons', ICON_NAMES.filter(name => icons.has(name)).join(','))
            const current = grant, before = showing
            let show = count > 0 ? showFor(manifest, current, nowMono, nowWall) : null
            // A phone's new request wins over a key pressed at the same moment.
            if (step && count > 0 && (!show || show.back || show === before)) {
              await goStep(current, manifest, step, stepEnd)
              if (!writable()) return
              show = showing?.grant === current ? showing : null
            }
            responseBody = { ...result, home: { ...homeSettings(manifest, nowWall), ...(show && { show: showAnswer(show) }), ...datesFor(manifest, current) } }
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
      // Last, so that it's as fresh as the answer can be.
      if (session !== null && published) res.setHeader('X-Hafa-Time', String(Math.round(wallClock())))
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
