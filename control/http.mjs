import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:https'
import { METHODS } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { types } from 'node:util'
import { brotliCompressSync, constants, gzipSync } from 'node:zlib'
import { MAX_PHOTOS, PHOTO_ID } from '../published-manifest.mjs'
import { ALBUM_ID } from './albums.mjs'
import { ControlError, hash, hashFor, isToken, token } from './devices.mjs'
import { accessLine, can, rightNames } from './public/rights.js'
import { REVIEW_ID, SKIPPED_CURSOR } from './review.mjs'
import { readGameIcons } from './game-icons.mjs'
import { createGamesClient } from './games.mjs'
import { createTvClient, tvShowRefusal, tvShowsPhotos } from './tv.mjs'

import { MAX_INPUT_BYTES } from './convert.mjs'

const json = 'application/json'
const LIST_WAITS_FOR_TV_MS = 500
const cookieName = '__Host-hafa'
// A browser that has seen it goes to this name with https by itself, on every port. Short, so a way back stays open.
const strictTransport = 'max-age=86400'

// What the TV itself says is on, for an answer that doesn't wait for a TV service that hangs.
function askTvBriefly({ tv, recheck }, signal) {
  const enough = new AbortController()
  return Promise.race([
    tv.readState({ signal, recheck }).finally(() => enough.abort()),
    delay(LIST_WAITS_FOR_TV_MS, null, { signal: enough.signal }).catch(() => null)
  ])
}

// What an address can need from whoever asks. Every address below names one of these, or the
// server doesn't start:
//   anyone   signed in or not
//   joining  not signed in yet
//   member   signed in, whatever is switched on
//   owner    owners only
//   a right  owners, and members with that switch on (public/rights.js)
const accessNeeds = new Set(['anyone', 'joining', 'member', 'owner', ...rightNames])
const methods = new Set(METHODS.filter(method => method !== 'CONNECT'))
const noBody = { kind: 'none', size: 0 }
const jsonBody = { kind: 'json', size: 2048 }
const choiceBody = { kind: 'json', size: 4096 }
const manyPhotosBody = { kind: 'json', size: 1024 + 80 * MAX_PHOTOS }
const mediaType = /^[a-z0-9!#$%&'*+.^_`|~-]+\/[a-z0-9!#$%&'*+.^_`|~-]+$/i
const sniffableTypes = new Set(['image/jpeg', 'image/webp'])
const routeKeys = new Set(['method', 'public', 'needs', 'body', 'type', 'handler', 'visible', 'prepare', 'first', 'act', 'tvAction', 'tvKey', 'allowSelfRemoval', 'allowPendingPublish', 'allowWhileUpdating', 'photoState', 'param', 'query', 'etag', 'packed', 'mark', 'harmless', 'signsIn', 'renewsCookie', 'also', 'secret', 'outside'])
const headerDeadline = 10_000
const requestDeadline = 15_000
export const uploadDeadlines = Object.freeze({ receiveMs: 300_000, idleMs: 20_000, processMs: 60_000 })
// While the page is on the screen it asks something every 2 or 3 seconds. It only goes quiet when somebody
// leaves it for a moment, to paste an invite into a message for example. 75 seconds covers that. Longer
// would mostly keep connections of phones that have left.
const restDeadline = 75_000
// Photos are prepared one at a time, so a batch of any size stays far below this.
const uploadsPerMinute = 600
const socketLimit = 128
const peerLimit = 32
// Every phone that comes over Tailscale arrives with one address, this Mac's own (`sharedPeer`). Together they have
// `socketLimit` connections beside those of the home network, and a few times what one phone may try in a minute.
const sharedWrongLinks = 25
const sharedJoins = 20
const sharedComingBack = 40
const comeBackTimes = ['opened', 'again', 'reloaded'] // When a page noticed, for the log.
// The page gives up on a change within a minute. The rest is for somebody who taps again.
const rememberFor = 300_000
const rememberedPerDevice = 200 // More than a device may change in the time the page keeps trying.
const rememberedInAll = 1000
// Holding the volume button makes some 4 presses a second. They have an allowance and a memory of their own,
// so they never use up what other changes need.
const keysPerMinute = 300
const rememberKeyFor = 30_000
const pageHeaders = {
  'Cache-Control': 'no-store',
  // blob: is a photo that somebody just chose, before it's sent.
  'Content-Security-Policy': "default-src 'self'; img-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin'
}

function readAsset(file, type) {
  return publicAsset(readFileSync(new URL(`./public/${file}`, import.meta.url)), type)
}

// The page's own files, the same for everybody, are packed once at the start. Answers about the family aren't packed,
// because how small one gets could tell something about what's in it to somebody who can add words of their own to it and
// watch. Only the list of photos is (`mark`): nothing in it comes from the request, and since cookies are
// SameSite=Strict, another site can't have it asked for in the family's name.
const publicAsset = (bytes, type) => ({
  method: 'GET', public: true, body: noBody, type, handler: () => bytes,
  packed: {
    br: brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 9, [constants.BROTLI_PARAM_SIZE_HINT]: bytes.length } }),
    gzip: gzipSync(bytes, { level: 9 })
  }
})

// The packing to send: Brotli, else gzip, else none. A browser that says q=0 doesn't want that one.
function packing(accepted, offered = ['br', 'gzip']) {
  const wants = new Map(String(accepted ?? '').toLowerCase().split(',').map(part => {
    const [name, ...options] = part.split(';').map(word => word.trim())
    return [name, !options.some(option => /^q=0(?:\.0*)?$/.test(option))]
  }))
  return offered.find(name => wants.get(name))
}

// Browsers may keep the page's own code and pictures, but ask every time whether they changed.
const kept = route => ({ ...route, etag: `"${createHash('sha256').update(route.handler()).digest('base64url')}"` })
// Whether anybody answers here. The page at an address from before may ask this too (`askedFrom`), and it says nothing else.
const isReached = {
  method: 'GET', public: true, outside: true, body: noBody, type: json, handler: () => ({})
}
const readCode = (file, type) => kept(readAsset(file, type))

function read(needs, handler) {
  return { method: 'GET', needs, body: noBody, type: json, handler }
}

// An open page asks for the list of photos every few seconds, also over mobile data. Its mark says whether anything
// changed: it's made from the whole answer, and from who asks and what they may do, so it's never good for anybody else.
// Which photo is on the TV changes all the time, so that's not in the mark, and goes along with every answer instead.
// The days a deleted photo has left are in it: they change once a day, and the page has to hear that.
function markPhotoList(list, identity) {
  const onTV = list.shown.filter(photo => photo.onTV)
  for (const photo of onTV) photo.onTV = false
  const mark = createHash('sha256').update(JSON.stringify([identity.id, accessLine(identity), list])).digest('base64url')
  for (const photo of onTV) photo.onTV = true
  return { ETag: `W/"${mark}"`, 'Hafa-On-TV': onTV.map(photo => photo.id).join(' ') }
}

function write(needs, handler) {
  return { method: 'POST', needs, body: jsonBody, type: json, handler }
}

const photoAccess = ({ id, identity, store }) => store.visiblePhoto(id, identity)
const photoImage = thumbnail => ({
  ...read('member', ({ id, store }) => store.photoBytes(id, thumbnail)),
  type: 'image/jpeg', param: PHOTO_ID, visible: photoAccess, photoState: true,
  query: { turned: /[1-3]/ } // Only there to give a turned picture an address of its own.
})
const photoChange = action => ({
  ...write('photos', ({ id, data, identity, store }) => store.changePhoto(id, action, data.version, identity.id)),
  param: PHOTO_ID, photoState: true,
  visible: context => context.payload ? context.store.confirmPhotoResult(context.payload) : photoAccess(context)
})
const manyPhotos = action => ({
  ...write('photos', ({ data, identity, store }) =>
    store.changePhotos(action, data.photos, identity.id, { allowEmpty: data.allowEmpty })),
  body: manyPhotosBody, photoState: true
})
const reviewAccess = ({ id, store }) => store.visibleReview(id)
const reviewImage = size => ({
  ...read('photos', ({ prepared }) => prepared?.bytes),
  type: ['image/jpeg', 'image/webp'],
  param: REVIEW_ID,
  photoState: true,
  visible: reviewAccess,
  prepare: ({ id, identity, reviewPicture }, signal) => reviewPicture(id, size, { signal, actor: identity.id })
})
const reviewChange = method => ({
  ...write('photos', ({ id, data, identity, store }) => store[method](id, data.version, identity.id)),
  param: REVIEW_ID,
  photoState: true
})

const tvView = ({ available, stateAge, state }) => available ? { available, stateAge, state } : { available, state: null }
const tvState = needs => ({
  ...read(needs, ({ acted }) => tvView(acted)),
  act: ({ tv, recheck }, signal) => tv.readState({ signal, recheck })
})
const tvReturn = needs => ({
  ...write(needs, ({ data, identity, store }) => store.prepareTvReturn(data, identity)),
  tvAction: true,
  act: ({ identity, tv, recheck }, signal) => tv.ask('return', identity.id, { signal, recheck })
})
const tvGo = (needs, prepare) => ({
  ...write(needs, ({ data, identity, store }) => store[prepare](data, identity)),
  tvAction: true,
  act: ({ prepared, identity, tv, recheck }, signal) => tv.go(prepared.ticket, identity.id, { signal, recheck })
})
const gamesCommand = command => ({
  ...write('games', ({ data, identity, store }) => store.prepareGames(command, data, identity)),
  act: ({ prepared, games, recheck }, signal) => games.send(command, prepared, { signal, recheck })
})

// An evening with people far away is for whoever can manage: who knocks, who's in, and the link are for nobody else.
const farCommand = command => ({
  ...write('owner', ({ data, identity, store }) => store.prepareFar(command, data, identity)),
  act: ({ prepared, games, recheck }, signal) => games.sendFar(command, prepared, { signal, recheck })
})

const peopleCommand = command => ({
  ...write('games', ({ data, store }) => store.preparePeople(command, data)),
  act: ({ prepared, games, recheck }, signal) => games.sendPeople(command, prepared, { signal, recheck })
})

const readPhotoUpload = (chunks, onCleanup, signal, identity, readUpload) =>
  readUpload(chunks, onCleanup, signal, identity)

const shell = readAsset('index.html', 'text/html; charset=utf-8')
export const controlRoutes = new Map(Object.entries({
  '/': shell,
  '/photos': shell,
  '/check': shell,
  '/tv': shell, // Remote's old address. The page goes on to `/`.
  '/settings': shell,
  '/games': shell,
  '/albums': shell,
  '/played': shell,
  '/join': shell,
  '/devices': shell,
  '/across': shell,
  '/control.js': readCode('control.js', 'text/javascript; charset=utf-8'),
  '/parts.js': readCode('parts.js', 'text/javascript; charset=utf-8'),
  '/dates.js': readCode('dates.js', 'text/javascript; charset=utf-8'),
  '/live.js': readCode('live.js', 'text/javascript; charset=utf-8'),
  '/tv-now.js': readCode('tv-now.js', 'text/javascript; charset=utf-8'),
  '/screen-settings.js': readCode('screen-settings.js', 'text/javascript; charset=utf-8'),
  '/sign-back.js': readCode('sign-back.js', 'text/javascript; charset=utf-8'),
  '/screen-height.js': readCode('screen-height.js', 'text/javascript; charset=utf-8'),
  '/settings-page.js': readCode('settings-page.js', 'text/javascript; charset=utf-8'),
  '/photos-page.js': readCode('photos-page.js', 'text/javascript; charset=utf-8'),
  '/people-page.js': readCode('people-page.js', 'text/javascript; charset=utf-8'),
  '/entry.js': readCode('entry.js', 'text/javascript; charset=utf-8'),
  '/qr.js': readCode('qr.js', 'text/javascript; charset=utf-8'),
  '/albums.js': readCode('albums.js', 'text/javascript; charset=utf-8'),
  '/albums-look.js': readCode('albums-look.js', 'text/javascript; charset=utf-8'),
  '/camera-row.js': readCode('camera-row.js', 'text/javascript; charset=utf-8'),
  '/house-people.js': readCode('house-people.js', 'text/javascript; charset=utf-8'),
  '/far-evening.js': readCode('far-evening.js', 'text/javascript; charset=utf-8'),
  '/games-page.js': readCode('games-page.js', 'text/javascript; charset=utf-8'),
  '/tap-guard.js': readCode('tap-guard.js', 'text/javascript; charset=utf-8'),
  '/tv-shared.js': readCode('tv-shared.js', 'text/javascript; charset=utf-8'),
  '/game-photos.js': readCode('game-photos.js', 'text/javascript; charset=utf-8'),
  '/photo-changes.js': readCode('photo-changes.js', 'text/javascript; charset=utf-8'),
  '/photo-select.js': readCode('photo-select.js', 'text/javascript; charset=utf-8'),
  '/photo-grid.js': readCode('photo-grid.js', 'text/javascript; charset=utf-8'),
  '/photo-date.js': readCode('photo-date.js', 'text/javascript; charset=utf-8'),
  '/photo-icons.js': readCode('photo-icons.js', 'text/javascript; charset=utf-8'),
  '/played-page.js': readCode('played-page.js', 'text/javascript; charset=utf-8'),
  '/photo-list.js': readCode('photo-list.js', 'text/javascript; charset=utf-8'),
  '/photo-viewer.js': readCode('photo-viewer.js', 'text/javascript; charset=utf-8'),
  '/show-now.js': readCode('show-now.js', 'text/javascript; charset=utf-8'),
  '/check-page.js': readCode('check-page.js', 'text/javascript; charset=utf-8'),
  '/people.js': readCode('people.js', 'text/javascript; charset=utf-8'),
  '/rights.js': readCode('rights.js', 'text/javascript; charset=utf-8'),
  '/review.js': readCode('review.js', 'text/javascript; charset=utf-8'),
  '/remote.js': readCode('remote.js', 'text/javascript; charset=utf-8'),
  '/tv-page.js': readCode('tv-page.js', 'text/javascript; charset=utf-8'),
  '/upload-page.js': readCode('upload-page.js', 'text/javascript; charset=utf-8'),
  '/dropped-photos.js': readCode('dropped-photos.js', 'text/javascript; charset=utf-8'),
  '/upload-pictures.js': readCode('upload-pictures.js', 'text/javascript; charset=utf-8'),
  '/away.js': readCode('away.js', 'text/javascript; charset=utf-8'),
  '/updates.js': readCode('updates.js', 'text/javascript; charset=utf-8'),
  '/base.css': readCode('base.css', 'text/css; charset=utf-8'),
  '/entry.css': readCode('entry.css', 'text/css; charset=utf-8'),
  '/photos.css': readCode('photos.css', 'text/css; charset=utf-8'),
  '/albums.css': readCode('albums.css', 'text/css; charset=utf-8'),
  '/check.css': readCode('check.css', 'text/css; charset=utf-8'),
  '/tv.css': readCode('tv.css', 'text/css; charset=utf-8'),
  '/games.css': readCode('games.css', 'text/css; charset=utf-8'),
  '/people.css': readCode('people.css', 'text/css; charset=utf-8'),
  ...Object.fromEntries([...readGameIcons()].map(([id, bytes]) =>
    [`/game-icons/${id}.svg`, kept(publicAsset(bytes, 'image/svg+xml; charset=utf-8'))])),
  '/api/reach': isReached,
  '/api/session': { ...read('anyone', ({ identity, place, otherAddress, gamesConfigured, address, store }) => {
    const where = {
      ...(otherAddress && (identity.state === 'active' || place === 'away') && { place }),
      ...(address && { address })
    }
    // A phone whose browser has stopped sending the cookie answers the question with its key.
    if (identity.state !== 'active') return { ...identity, ...where, ...(identity.state === 'signed-out' && { question: store.comeBackQuestion(place), page: pageVersion }) }
    const { id, name, role, rights, state } = identity
    return { id, name, role, rights, state, keys: store.keyIds(id, place), ...where, ...(gamesConfigured ? { games: true } : {}) }
  }), renewsCookie: true },
  '/api/key': { ...write('member', ({ data, identity, place, store, tellKey }) => {
    const kept = store.keepKey(identity.id, place, data.key)
    tellKey()
    return kept
  }), harmless: true },
  // Without a key the page only says that it was signed in here once, for the log.
  '/api/come-back': {
    ...write('anyone', ({ data, identity, place, session, store, tellComeBack }) => {
      if (identity.state === 'active') return { device: identity.id } // The cookie is back by itself.
      if (identity.state !== 'signed-out') throw new ControlError(409, 'fresh-cookie-required')
      if (data.key === null) {
        tellComeBack('noKey')
        throw new ControlError(409, 'ask-again')
      }
      const fresh = token()
      let back
      try { back = store.comeBack(data, hashFor(place, fresh)) } catch (error) {
        tellComeBack('refused')
        throw error
      }
      session.token = fresh
      session.hash = hashFor(place, fresh)
      tellComeBack('signedIn')
      return back
    }),
    signsIn: true, harmless: true, renewsCookie: true
  },
  '/api/crossing': write('member', ({ identity, otherAddress, store }) => {
    if (!otherAddress) throw new ControlError(404, 'not-found')
    const origin = otherAddress.origin()
    if (!origin) throw new ControlError(503, 'away-off')
    const { secret, expires } = store.startCrossing(identity.id, otherAddress.place)
    return { link: new URL(`/across#${secret}`, origin).href, expires }
  }),
  // Which device the link is for, so a person can say yes before this browser becomes it.
  '/api/cross-preview': {
    ...write('anyone', ({ data, place, session, store }) => store.crossingPreview(data.secret, place, session.hash)),
    harmless: true
  },
  // Afterwards the browser is another device than before. Only a route that signs in may do that.
  '/api/cross': {
    ...write('anyone', ({ data, session, store }) => store.cross(data.secret, session.hash)),
    signsIn: true, renewsCookie: true
  },
  // Harmless: doing it twice changes nothing, so a repeat just runs again.
  '/api/join-cookie': {
    ...write('joining', ({ identity, session }) => {
      if (!session.token || (identity.state !== 'signed-out' && identity.state !== 'waiting')) {
        session.token = token()
      }
      return {}
    }),
    harmless: true, renewsCookie: true
  },
  '/api/join-preview': { ...write('joining', ({ data, place, store }) => store.invitePreview(data.secret, place)), harmless: true },
  '/api/join': { ...write('joining', ({ data, session, store }) => store.join(data.secret, data.name, session.hash)), renewsCookie: true },
  // A TV that's off or shows something else can leave a new report behind. So a photo is only on the TV when the TV
  // itself says the photos are on. The list doesn't wait long for that: until it's known, no photo is.
  '/api/photos': {
    ...read('member', ({ identity, store, acted }) => {
      const list = store.listPhotos(identity)
      if (tvShowsPhotos(acted) !== true) for (const photo of list.shown) photo.onTV = false
      return list
    }),
    act: askTvBriefly,
    photoState: true, mark: markPhotoList
  },
  // Small enough to ask for every few seconds. Everybody hears whether the TV itself says the photos are on. Whoever may
  // use the TV hears here what else is on, too, so an open page doesn't have to ask for that as well.
  '/api/now': {
    ...read('member', ({ identity, store, acted }) => ({
      ...store.readNow(identity, tvShowsPhotos(acted)), showing: tvShowsPhotos(acted), ...(can(identity, 'tv-apps') && { tv: tvView(acted) })
    })),
    act: ({ tv, recheck }, signal) => tv.readState({ signal, recheck })
  },
  // Every photo that was in front on the TV since this server started, and how long ago. `/api/now` has the last few.
  '/api/played': { ...read('member', ({ store, acted }) => store.justPlayed(tvShowsPhotos(acted))), act: askTvBriefly, photoState: true },
  '/api/photos/:id/thumb': photoImage(true),
  '/api/photos/:id/full': photoImage(false),
  '/api/photos/upload/:id': {
    ...write('member', ({ id, data, identity, store, askDeleted }) => store.uploadPhoto(id, identity, data, { askDeleted })),
    param: PHOTO_ID,
    photoState: true,
    body: {
      kind: 'raw', size: MAX_INPUT_BYTES, type: 'application/octet-stream', ...uploadDeadlines,
      read: readPhotoUpload
    }
  },
  '/api/photos/receipt/:id': {
    ...read('member', ({ id, identity, store }) => store.uploadReceipt(id, identity)),
    param: PHOTO_ID,
    photoState: true
  },
  '/api/photos/:id/show': photoChange('show'),
  '/api/photos/:id/skip': photoChange('skip'),
  '/api/photos/:id/reconsider': photoChange('reconsider'),
  '/api/photos/:id/hide': { ...photoChange('hide'), allowWhileUpdating: true },
  '/api/photos/:id/restore': photoChange('restore'),
  '/api/photos/:id/delete': { ...photoChange('delete'), allowWhileUpdating: true },
  '/api/photos/:id/games': {
    ...write('photos', ({ id, data, identity, store }) => store.useInGames(id, data, identity.id)),
    param: PHOTO_ID, photoState: true, visible: photoAccess
  },
  '/api/photos/:id/games-remove': {
    ...write('photos', ({ id, data, identity, store }) => store.stopUsingInGames(id, data.version, identity.id)),
    param: PHOTO_ID, photoState: true, visible: photoAccess, allowWhileUpdating: true
  },
  '/api/photos/:id/undelete': photoChange('undelete'),
  '/api/photos/:id/turn': {
    ...write('photos', ({ id, data, identity, prepared, store }) =>
      store.turnPhoto(id, data.version, prepared, identity.id)),
    param: PHOTO_ID, photoState: true,
    first: ({ id, data, turnedPhoto }, signal) => turnedPhoto(id, data.version, data.to, signal),
    visible: context => context.payload ? context.store.confirmPhotoResult(context.payload) : photoAccess(context)
  },
  '/api/photos/:id/taken': {
    ...write('photos', ({ id, data, identity, store }) => store.setTaken(id, data, identity.id)),
    param: PHOTO_ID, photoState: true,
    visible: context => context.payload ? context.store.confirmPhotoResult(context.payload) : photoAccess(context)
  },
  '/api/photos/many/hide': { ...manyPhotos('hide'), allowWhileUpdating: true },
  '/api/photos/many/restore': manyPhotos('restore'),
  '/api/photos/many/delete': { ...manyPhotos('delete'), allowWhileUpdating: true },
  '/api/photos/many/undelete': manyPhotos('undelete'),
  '/api/photos/many/remove': {
    ...write('owner', ({ data, identity, store }) => store.removePhotos(data.photos, identity.id)),
    body: manyPhotosBody, photoState: true
  },
  '/api/albums': { ...read('photos', ({ store }) => store.listAlbums()), photoState: true },
  '/api/albums/create': {
    ...write('photos', ({ data, store }) => store.createAlbum(data.name)),
    photoState: true
  },
  '/api/albums/:id/rename': {
    ...write('photos', ({ id, data, store }) => store.renameAlbum(id, data.version, data.name)),
    param: ALBUM_ID,
    photoState: true
  },
  '/api/albums/:id/remove': {
    ...write('photos', ({ id, data, store }) => store.removeAlbum(id, data.version, {
      allowEmpty: data.allowEmpty, choiceVersion: data.choiceVersion
    })),
    param: ALBUM_ID,
    photoState: true
  },
  '/api/albums/:id/photos': {
    ...write('photos', ({ id, data, store }) => store.changeAlbumPhotos(id, {
      add: data.add, remove: data.remove, allowEmpty: data.allowEmpty, choiceVersion: data.choiceVersion
    })),
    param: ALBUM_ID,
    body: manyPhotosBody,
    photoState: true
  },
  '/api/tv-choice': {
    ...write('photos', ({ data, store }) => store.chooseTv(data.version, data.mode, data.albums, {
      allowEmpty: data.allowEmpty
    })),
    body: choiceBody,
    photoState: true
  },
  '/api/review': {
    ...read('photos', ({ identity, store, query }) => store.reviewOverview(identity.id, query.current)),
    query: { current: REVIEW_ID },
    photoState: true
  },
  '/api/review/skipped': { ...read('photos', ({ store }) => store.listReviewSkipped()), photoState: true },
  '/api/review/skipped/:id': {
    ...read('photos', ({ id, store }) => store.listReviewSkipped(id)),
    param: SKIPPED_CURSOR,
    photoState: true
  },
  // The page adds the version so a changed photo gets a new address. The server always sends today's picture.
  '/api/review/:id/preview': { ...reviewImage('preview'), query: { v: /[0-9]{1,16}/ } },
  '/api/review/:id/thumb': reviewImage('thumb'),
  '/api/review/:id/approve': reviewChange('approveReview'),
  '/api/review/:id/skip': reviewChange('skipReview'),
  '/api/review/:id/back': reviewChange('backReview'),
  '/api/review/check': { ...write('photos', ({ store }) => store.checkReview()), photoState: true },
  '/api/settings': read('tv-apps', ({ identity, store }) => store.readSettings(identity)),
  '/api/settings/speed': {
    ...write('tv', ({ data, identity, store }) => store.setSpeed(data.seconds, data.version, identity)),
    allowPendingPublish: true
  },
  '/api/settings/theme': {
    ...write('tv', ({ data, identity, store }) => store.setTheme(data.theme, data.version, identity)),
    allowPendingPublish: true
  },
  '/api/settings/dates': {
    ...write('tv', ({ data, identity, store }) => store.setDates(data.dates, data.version, identity)),
    allowPendingPublish: true
  },
  '/api/settings/message': {
    ...write('tv-apps', ({ data, identity, store }) => store.setMessage(data.text, data.expiry, data.version, identity)),
    allowPendingPublish: true
  },
  '/api/settings/message/clear': {
    ...write('tv-apps', ({ data, identity, store }) => store.clearMessage(data.version, identity)),
    allowPendingPublish: true
  },
  '/api/tv': tvState('tv-apps'),
  '/api/tv/open': {
    ...write('tv-apps', ({ data, identity, store }) => store.prepareTvOpen(data, identity)),
    tvAction: true,
    act: ({ prepared, identity, tv, recheck }, signal) => tv.ask(prepared.app, identity.id, { signal, recheck })
  },
  '/api/tv/return': tvReturn('tv-apps'),
  '/api/tv/game': {
    ...write('games', ({ data, identity, store }) => store.prepareTvGame(data, identity)),
    tvAction: true,
    act: ({ identity, tv, recheck }, signal) => tv.ask('game', identity.id, { signal, recheck })
  },
  '/api/tv/key': {
    ...write('tv-remote', ({ data, identity, store }) => store.prepareTvKey(data, identity)),
    tvKey: true,
    act: ({ prepared, tv, recheck }, signal) => tv.key(prepared.key, { signal, recheck })
  },
  '/api/tv/go': tvGo('tv-apps', 'prepareTvGo'),
  // "Show on the TV now": the photo goes on the TV only when Hafa TV is on the screen. The answer is
  // { sent } or { refused }, and /api/tv/showing follows it until the TV's own report says it's on and over.
  '/api/tv/show': {
    ...write('tv-remote', ({ data, identity, store }) => store.prepareTvShow(data, identity)),
    tvAction: true,
    photoState: true,
    async act({ prepared, identity, tv, store, recheck }, signal) {
      if (prepared.refused) return { refused: prepared.refused }
      const refused = tvShowRefusal(await tv.readState({ signal, recheck }))
      if (refused) return { refused }
      recheck()
      return store.showOnTv(prepared.photo, identity)
    }
  },
  '/api/tv/showing': read('tv-remote', ({ store }) => store.tvShowing()),
  '/api/tv/pause': {
    ...write('tv', ({ data, identity, store }) => store.prepareTvPause(data, identity)),
    tvAction: true,
    act: ({ prepared, tv, recheck }, signal) => tv.pause(prepared.minutes, { signal, recheck })
  },
  '/api/tv/resume': {
    ...write('tv', ({ data, identity, store }) => store.prepareTvResume(data, identity)),
    tvAction: true,
    act: ({ tv, recheck }, signal) => tv.resume({ signal, recheck })
  },
  '/api/games': {
    ...read('games', ({ acted }) => ({
      configured: acted.configured,
      available: acted.available,
      ...(acted.available ? { stateAge: acted.stateAge } : acted.outdated && { outdated: true }),
      state: acted.state,
      guestUrl: acted.guestUrl,
      ...(acted.available ? { passes: acted.passes, seat: acted.seat, now: acted.now } : {})
    })),
    act: ({ identity, games, recheck }, signal) => games.readState({ signal, recheck }, identity.id)
  },
  '/api/games/choose': gamesCommand('choose'),
  '/api/games/set': gamesCommand('set'),
  '/api/games/start': gamesCommand('start'),
  '/api/games/play': gamesCommand('play'),
  '/api/games/stop': gamesCommand('stop'),
  '/api/games/pause': gamesCommand('pause'),
  '/api/games/go-on': gamesCommand('go-on'),
  '/api/games/skip': gamesCommand('skip'),
  '/api/games/remove': gamesCommand('remove'),
  '/api/games/end': gamesCommand('end'),
  // For whoever may not run games: only whether there's a room to join.
  '/api/games/room': {
    ...read('member', ({ acted }) => {
      const { configured, available, state, guestUrl, passes, seat } = acted
      const room = state?.room
      const id = room && (room.game ?? state.chosen)
      const game = room && state.games.find(item => item.id === id)
      return {
        configured, available,
        room: room ? { id: room.id, status: room.status, game: id, title: game?.title ?? null, ...(game?.picture && { picture: game.picture }) } : null,
        guestUrl, ...(available ? { passes, seat } : {})
      }
    }),
    act: ({ identity, games, recheck }, signal) => games.readState({ signal, recheck }, identity.id)
  },
  // A picture that's new or different at the games service. All others are this server's own, at /game-icons/.
  '/api/games/picture/:id': {
    ...read('member', ({ acted }) => acted),
    type: 'image/svg+xml; charset=utf-8', param: /[a-z][a-z0-9-]{1,19}/, query: { v: /[0-9a-f]{16}/ }, visible: () => true,
    act({ id, games }) {
      const svg = games.picture(id)
      if (!svg) throw new ControlError(404, 'not-found')
      return svg
    }
  },
  // The way into the room for this phone, which everybody who's signed in may have, or for the one a guest points at
  // the page of somebody who runs games. The games have only a home address, so away from home there's none.
  '/api/games/pass': {
    ...write('member', ({ data, identity, place, store }) => {
      const prepared = store.prepareGamesPass(data)
      const runs = can(identity, 'games')
      if (prepared.guest && !runs) throw new ControlError(403, 'access-denied')
      if (place !== 'home') throw new ControlError(409, 'home-only')
      return { ...prepared, runs }
    }),
    // Such a pass chooses the game or lets a guest in, so the right has to be there until it's handed over.
    also: ({ runs }) => runs ? 'games' : null,
    secret: true,
    act: ({ prepared, identity, games, home, recheck }, signal) => games.pass(prepared, identity.id, home, { signal, recheck })
  },
  // The house's camera (games/house-camera.mjs). Whoever may run games may add, change and remove it. A code is for a
  // device at home, so there's none away from there.
  '/api/games/camera': {
    ...read('games', ({ acted }) => acted),
    act: ({ games, recheck }, signal) => games.readCamera({ signal, recheck })
  },
  '/api/games/camera/code': {
    ...write('games', ({ data, place, store }) => {
      const prepared = store.prepareCameraCode(data)
      if (place !== 'home') throw new ControlError(409, 'home-only')
      return prepared
    }),
    secret: true,
    act: ({ prepared, games, recheck }, signal) => games.cameraCode(prepared, { signal, recheck })
  },
  '/api/games/camera/remove': {
    ...write('games', ({ data, identity, store }) => store.prepareCameraRemove(data, identity)),
    act: ({ prepared, games, recheck }, signal) => games.removeCamera(prepared, { signal, recheck })
  },
  // The people of the house (games/people.mjs), and who's in tonight.
  '/api/games/people': {
    ...read('games', ({ acted }) => acted),
    act: ({ games, recheck }, signal) => games.readPeople({ signal, recheck })
  },
  '/api/games/people/in': peopleCommand('in'),
  '/api/games/people/out': peopleCommand('out'),
  '/api/games/people/guest': peopleCommand('guest'),
  '/api/games/people/add': peopleCommand('add'),
  '/api/games/people/change': peopleCommand('change'),
  '/api/games/people/remove': peopleCommand('remove'),
  '/api/games/people/medals': peopleCommand('medals'),
  // Whoever may start games hears that an evening is open and until when. The rest never leaves here for them.
  '/api/games/far': {
    ...read('games', ({ acted, identity }) => can(identity, 'owner') ? acted : { phase: acted.phase, msLeft: acted.msLeft }),
    act: ({ games, recheck }, signal) => games.readFar({ signal, recheck })
  },
  '/api/games/far/open': farCommand('open'),
  '/api/games/far/close': farCommand('close'),
  '/api/games/far/new-link': farCommand('new-link'),
  '/api/games/far/names': farCommand('names'),
  '/api/games/far/let-in': farCommand('let-in'),
  '/api/games/far/remove': farCommand('remove'),
  '/api/games/far/link': {
    ...write('owner', ({ data, store }) => store.prepareFarLink(data)),
    secret: true,
    act: ({ prepared, games, recheck }, signal) => games.farLink(prepared, { signal, recheck })
  },
  // Starting games takes the TV from whatever is on, so whoever may do that sees what's on and confirms the
  // switch here, also without the switch for the TV itself.
  '/api/games/tv': tvState('games'),
  '/api/games/tv/return': tvReturn('games'),
  '/api/games/tv/go': tvGo('games', 'prepareGamesGo'),
  '/api/devices': read('owner', ({ store }) => store.overview()),
  // With one address for everything, every link is for that one, also when it's made at the old address.
  '/api/invites': write('owner', ({ data, identity, place, store, address }) =>
    store.createInvite(data.role, identity.id, data.name, data.rights, address ? 'home' : place)),
  '/api/invites/cancel': write('owner', ({ data, store }) => store.cancelInvite(id(data))),
  '/api/joins/confirm': write('owner', ({ data, identity, store }) =>
    store.confirm(id(data), data.code, data.name, identity.id)),
  '/api/devices/rename': write('owner', ({ data, identity, store }) => store.rename(id(data), data.name, identity.id)),
  '/api/devices/right': write('owner', ({ data, identity, store }) =>
    store.setRight(id(data), data.right, data.on, identity.id)),
  '/api/devices/role': {
    ...write('owner', ({ data, identity, store }) => store.setRole(id(data), data.role, identity.id)),
    allowSelfRemoval: true
  },
  '/api/devices/remove': {
    ...write('owner', ({ data, identity, store }) => store.remove(id(data), identity.id)),
    allowSelfRemoval: true
  }
}))

// Which page this server has: it's another one as soon as any of its files is. index.html says which one a page is from,
// and the answers say which one there is now (public/updates.js).
export const versionOfPage = (html, routes) => createHash('sha256').update(JSON.stringify([
  html, ...[...routes].filter(([, route]) => route.etag).map(([path, { etag }]) => [path, etag])
])).digest('base64url').slice(0, 16)
const html = shell.handler().toString()
export const pageVersion = versionOfPage(html, controlRoutes)
// The version is in the address of every script and style: /at/<version>/control.js, and that one's imports are relative.
// A browser that opens its tabs again (Chrome on an iPhone, each time it starts) takes files it still has without asking
// whether they changed. With one address for all versions, a phone went on running the old scripts in the new page.
Object.assign(shell, publicAsset(Buffer.from(html.replace('name="hafa-page" content=""', `name="hafa-page" content="${pageVersion}"`)
  .replace(/ (href|src)="(\/[\w-]+\.(?:css|js))"/g, ` $1="/at/${pageVersion}$2"`)), shell.type))
// A page that was opening just when an update came asks for the scripts of before. It gets this instead of its main script,
// and loads itself again: index.html is never kept, so then it's the new one.
const startOver = publicAsset(Buffer.from('location.reload()\n'), 'text/javascript; charset=utf-8')
const versioned = /^\/at\/([\w-]{1,32})(\/[\w-]+\.(?:css|js))$/

function validRouteType(type) {
  if (typeof type === 'string') return mediaType.test(type.split(';')[0]) && !/[^ -~]/.test(type)
  if (!Array.isArray(type) || !type.length) return false
  const seen = new Set()
  for (const item of type) {
    if (typeof item !== 'string' || !sniffableTypes.has(item) || seen.has(item)) return false
    seen.add(item)
  }
  return true
}

function sniffImageType(bytes) {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (bytes.length >= 12 &&
      bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    return 'image/webp'
  }
  return null
}

function validateRoutes(routes) {
  const exact = new Map()
  const parameterized = []
  const segment = /^[-a-zA-Z0-9_~.]+$/
  const queryKey = /^[a-zA-Z0-9_]+$/
  for (const [path, route] of routes) {
    if (typeof path !== 'string') throw Error('invalid-route')
    const segments = path.split('/').slice(1)
    const idIndex = segments.indexOf(':id')
    const takesId = idIndex !== -1
    const validPath = path.startsWith('/') && (path === '/' ||
      segments.every((part, index) => (index === idIndex || segment.test(part)) && part !== '.' && part !== '..'))
    const validQuery = !('query' in route) || (
      route.method === 'GET' &&
      route.query !== null &&
      typeof route.query === 'object' &&
      !Array.isArray(route.query) &&
      Object.keys(route.query).length > 0 &&
      Object.entries(route.query).every(([key, pattern]) =>
        queryKey.test(key) && pattern instanceof RegExp && ['', 'u'].includes(pattern.flags))
    )
    if (!route || Object.keys(route).some(key => !routeKeys.has(key)) ||
        !validPath || !methods.has(route.method) ||
        (takesId ? !(route.param instanceof RegExp) || !['', 'u'].includes(route.param.flags) : 'param' in route) ||
        !validQuery ||
        typeof route.handler !== 'function' ||
        !validRouteType(route.type) ||
        ('visible' in route && typeof route.visible !== 'function') ||
        ('prepare' in route && (typeof route.prepare !== 'function' || route.method !== 'GET' || !route.visible || route.public === true)) ||
        ('first' in route && (typeof route.first !== 'function' || route.method === 'GET' || !route.visible || route.public === true)) ||
        ('act' in route && (typeof route.act !== 'function' || route.public === true)) ||
        ('tvAction' in route && (route.tvAction !== true || route.method === 'GET' || route.public === true)) ||
        ('tvKey' in route && (route.tvKey !== true || !route.act || route.tvAction || route.body?.kind !== 'json' || route.public === true)) ||
        (route.public !== true && route.type !== json && !route.visible) ||
        ('allowSelfRemoval' in route && (route.allowSelfRemoval !== true || route.method === 'GET')) ||
        ('allowPendingPublish' in route && (route.allowPendingPublish !== true || route.method === 'GET')) ||
        ('allowWhileUpdating' in route && (route.allowWhileUpdating !== true || route.method === 'GET')) ||
        ('renewsCookie' in route && (route.renewsCookie !== true || route.public === true)) ||
        ('signsIn' in route && (route.signsIn !== true || route.method === 'GET')) ||
        ('also' in route && (typeof route.also !== 'function' || !route.act || route.method === 'GET')) ||
        ('secret' in route && (route.secret !== true || route.method === 'GET')) ||
        ('outside' in route && (route.outside !== true || route.public !== true || route.method !== 'GET')) ||
        ('harmless' in route && (route.harmless !== true || route.method === 'GET')) ||
        ('mark' in route && (typeof route.mark !== 'function' || route.method !== 'GET' || route.type !== json || route.public === true)) ||
        ('photoState' in route && (route.photoState !== true || route.public === true))) {
      throw Error('invalid-route')
    }
    if ('public' in route
      ? route.public !== true || 'needs' in route
      : !accessNeeds.has(route.needs)) {
      throw Error('invalid-route-access')
    }
    const rule = route.body
    const deadlineKeys = Object.keys(uploadDeadlines)
    if (!rule || !Number.isSafeInteger(rule.size) || !['none', 'json', 'raw'].includes(rule.kind) ||
        Object.keys(rule).some(key => !['kind', 'size', ...(rule.kind === 'raw' ? ['type', 'read', ...deadlineKeys] : [])].includes(key)) ||
        (rule.kind === 'none' ? rule.size !== 0 : rule.size <= 0 || route.method === 'GET') ||
        (rule.kind === 'raw' && (typeof rule.read !== 'function' || typeof rule.type !== 'string' || !mediaType.test(rule.type) ||
          deadlineKeys.some(key => !Number.isInteger(rule[key]) || rule[key] <= 0 || rule[key] > 2 ** 31 - 1)))) {
      throw Error('invalid-route-body')
    }
    if (takesId) parameterized.push({ route, segments, idIndex })
    else exact.set(path, route)
  }
  function parseQuery(route, rawQuery) {
    if (rawQuery === null) return {}
    if (!route.query || !rawQuery) throw new ControlError(404, 'not-found')
    const parsed = {}
    for (const part of rawQuery.split('&')) {
      const eq = part.indexOf('=')
      if (eq <= 0) throw new ControlError(404, 'not-found')
      const key = part.slice(0, eq)
      const value = part.slice(eq + 1)
      if (!Object.hasOwn(route.query, key) || Object.hasOwn(parsed, key)) {
        throw new ControlError(404, 'not-found')
      }
      if (route.query[key].exec(value)?.[0] !== value) {
        throw new ControlError(404, 'not-found')
      }
      parsed[key] = value
    }
    return parsed
  }

  return rawUrl => {
    const qIndex = rawUrl.indexOf('?')
    const path = qIndex === -1 ? rawUrl : rawUrl.slice(0, qIndex)
    const rawQuery = qIndex === -1 ? null : rawUrl.slice(qIndex + 1)
    const literal = exact.get(path)
    if (literal) return { route: literal, query: parseQuery(literal, rawQuery) }
    if (!path.startsWith('/')) throw new ControlError(404, 'not-found')
    const parts = path.split('/').slice(1)
    let match
    for (const { route, segments, idIndex } of parameterized) {
      const id = parts[idIndex]
      if (parts.length !== segments.length || !segment.test(id) || id === '.' || id === '..' ||
          !segments.every((part, index) => index === idIndex || parts[index] === part) || route.param.exec(id)?.[0] !== id) continue
      if (match) throw new ControlError(404, 'not-found')
      match = { route, id }
    }
    if (match) return { ...match, query: parseQuery(match.route, rawQuery) }
    throw new ControlError(404, 'not-found')
  }
}

function id(data) {
  if (typeof data.id !== 'string' || !/^[0-9a-f-]{36}$/.test(data.id)) {
    throw new ControlError(400, 'invalid-id')
  }
  return data.id
}

// Old addresses that people may still have saved, and the page that does their work now.
const movedPages = { '/review': '/check', '/people': '/devices', '/remote': '/', '/tv': '/' }
const pages = new Set(['/', '/photos', '/check', '/albums', '/games', '/devices', '/settings', '/across', '/join'])

// Somebody who opens an address that isn't there gets a page they can use, and Home when it's none we know.
// Requests from the page itself and the API keep their 404.
function pageInstead(req) {
  if (req.method !== 'GET') return null
  const wanted = req.headers['sec-fetch-dest']
  if (wanted === undefined ? !/\btext\/html\b/.test(req.headers.accept ?? '') : wanted !== 'document') return null
  let path = req.url.split('?', 1)[0].toLowerCase()
  if (path === '/api' || path.startsWith('/api/')) return null
  let end = path.length
  while (end > 1 && path[end - 1] === '/') end--
  path = path.slice(0, end)
  const page = Object.hasOwn(movedPages, path) ? movedPages[path] : pages.has(path) ? path : '/'
  return page === req.url ? null : page
}

function mayUse(route, identity) {
  if (route.public === true || route.needs === 'anyone') return true
  const signedIn = identity.state === 'active'
  return route.needs === 'joining' ? !signedIn : signedIn && can(identity, route.needs)
}

// `also` is a right this one request needs beside the route's own.
function authorize(route, identity, also = null) {
  if (mayUse(route, identity) && (also === null || can(identity, also))) return
  if (route.needs === 'joining') throw new ControlError(409, 'already-approved')
  throw new ControlError(403, 'access-denied')
}

// Tells an open page what it may do now, so it follows a change without asking for it, and which page there is by now.
function showAccess(response, identity) {
  if (identity.state === 'active') {
    response.setHeader('Hafa-Access', accessLine(identity))
    response.setHeader('Hafa-Page', pageVersion)
  } else hideAccess(response)
}

function hideAccess(response) {
  response.removeHeader('Hafa-Access')
  response.removeHeader('Hafa-Page')
}

const sentCookies = req => (req.headers.cookie ?? '').split(';').map(part => part.trim())
  .filter(part => part.startsWith(`${cookieName}=`)).map(part => part.slice(cookieName.length + 1))

// A browser that mixed up its cookies may send an old one too. That's fine as long as they're all for one device.
function sessionCookie(req, place, identify) {
  const sent = [...new Set(sentCookies(req).filter(isToken))].map(raw => ({ token: raw, hash: hashFor(place, raw) }))
  if (sent.length < 2) return sent[0] ?? { token: null, hash: null }
  const active = sent.length > 5 ? [] : sent.map(session => ({ session, device: identify(session.hash) })).filter(({ device }) => device.state === 'active')
  return new Set(active.map(({ device }) => device.id)).size === 1 ? active[0].session : { token: null, hash: null }
}

// What may explain why a browser stopped sending its cookie, for the log. Nothing in it says whose phone it is.
function browserOf(agent = '') {
  const [, name, version] = /\b(CriOS|FxiOS|EdgiOS|Chrome|Firefox|Version)\/(\d{1,4})/.exec(agent) ?? []
  const [, major, minor] = /\bOS (\d{1,3})_(\d{1,3})/.exec(agent) ?? []
  return [name ? `${name}/${version}` : 'other', major && `iOS/${major}.${minor}`].filter(Boolean).join(' ')
}

// What the page found of what it keeps in the browser: whether it was signed in here before, and how reading its key went.
const keptThere = data => ['been', 'storage'].filter(name => typeof data[name] === 'string' && /^\w{1,40}$/.test(data[name]))
  .map(name => `${name}:${data[name]}`)

function setCookie(response, raw) {
  response.setHeader('Set-Cookie', `${cookieName}=${raw}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=34560000`)
}

function checkBody(req, rule) {
  const length = req.headers['content-length']
  if (rule.kind === 'none') {
    if (req.headers['transfer-encoding'] || Number(length) > 0) throw new ControlError(400, 'unexpected-body')
    return
  }
  const contentType = req.headers['content-type'] ?? ''
  const compatible = rule.kind === 'json'
    ? /^application\/json(?:\s*;\s*charset\s*=\s*(?:"utf-8"|utf-8))?$/i.test(contentType)
    : contentType.toLowerCase() === rule.type.toLowerCase()
  if (!compatible || req.headers['content-encoding']) {
    throw new ControlError(415, rule.kind === 'json' ? 'json-required' : 'unsupported-content-type')
  }
  if (length && Number(length) > rule.size) throw new ControlError(413, 'body-too-large')
}

async function* bodyChunks(req, limit, progress) {
  let length = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length
    if (length > limit) {
      progress.exceeded = true
      throw new ControlError(413, 'body-too-large')
    }
    yield chunk
  }
}

async function discard(chunks, signal) {
  signal.throwIfAborted()
  for await (const _ of chunks) signal.throwIfAborted()
}

function errorBody(error) {
  if (!(error instanceof ControlError)) return JSON.stringify({ error: 'try-again' })
  try { return JSON.stringify({ ...error.details, error: error.message }) } catch {
    return JSON.stringify({ error: error.message })
  }
}

async function raceSignal(pending, signal) {
  if (signal.aborted) {
    Promise.resolve(pending).catch(() => {})
    throw signal.reason
  }
  const abort = Promise.withResolvers()
  const cancel = () => abort.reject(signal.reason)
  signal.addEventListener('abort', cancel, { once: true })
  try { return await Promise.race([abort.promise, pending]) } finally {
    signal.removeEventListener('abort', cancel)
  }
}

async function readBody(req, rule, onCleanup, signal, identity, readUpload) {
  if (rule.kind === 'none') return null
  const progress = { exceeded: false }
  const chunks = bodyChunks(req, rule.size, progress)
  if (rule.kind === 'raw') {
    // Keep ownership of the iterator so returning early from a reader cannot bypass the ceiling.
    const next = () => signal.aborted ? Promise.reject(signal.reason) : raceSignal(chunks.next(), signal)
    const stream = { [Symbol.asyncIterator]: () => ({ next }) }
    let result
    try { result = await rule.read(stream, onCleanup, signal, identity, readUpload) } catch (error) {
      // Browsers can miss an answer sent while they are still uploading.
      if (error instanceof ControlError) {
        try { await discard(stream, signal) } catch { /* keep the reader's reason */ }
      }
      throw error
    }
    signal.throwIfAborted()
    await discard(stream, signal)
    if (progress.exceeded) throw new ControlError(413, 'body-too-large')
    if (!req.complete) throw new ControlError(400, 'incomplete-body')
    return result
  }
  const parts = []
  for await (const chunk of chunks) parts.push(chunk)
  try {
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts)))
    if (value && typeof value === 'object' && !Array.isArray(value)) return value
  } catch {
    throw new ControlError(400, 'invalid-json')
  }
  throw new ControlError(400, 'invalid-json')
}

function requestBudget(req, rule, timeout) {
  const controller = new AbortController()
  const { signal } = controller
  const expire = () => controller.abort(new ControlError(408, 'request-timeout'))
  let deadline = setTimeout(expire, rule.kind === 'raw' ? rule.receiveMs : timeout)
  let idle
  let receiving = rule.kind === 'raw'
  function progress() {
    if (!receiving) return
    clearTimeout(idle)
    if (req.complete) {
      // The parser can finish while the reader is still handling a buffered chunk.
      receiving = false
      clearTimeout(deadline)
      deadline = setTimeout(expire, rule.processMs)
    } else {
      idle = setTimeout(expire, rule.idleMs)
    }
  }
  if (receiving) {
    req.on('readable', progress)
    req.once('end', progress)
    progress()
  }
  // A queued pipelined response emits no close event, so follow the connection.
  req.socket.once('close', expire)
  if (req.socket.destroyed) expire()
  return {
    signal,
    wait(pending) { return raceSignal(pending, signal) },
    clear() {
      clearTimeout(deadline)
      clearTimeout(idle)
      req.off('readable', progress)
      req.off('end', progress)
      req.socket.off('close', expire)
    }
  }
}

export function rateLimits(now) {
  const minute = 60_000
  const counts = new Map()
  let nextSweep = 0
  function recent(key) {
    const time = now()
    if (time >= nextSweep) {
      for (const [entry, hits] of counts) if (hits.at(-1) <= time - minute) counts.delete(entry)
      nextSweep = time + minute
    }
    return (counts.get(key) ?? []).filter(hit => hit > time - minute)
  }
  return {
    check(key, limit) {
      const hits = recent(key)
      if (hits.length < limit) return
      const error = new ControlError(429, 'slow-down')
      error.retryAfter = Math.max(1, Math.ceil((hits.at(-limit) + minute - now()) / 1000)) // Seconds.
      throw error
    },
    take(key) {
      counts.set(key, [...recent(key), now()])
    }
  }
}

function changeNumber(req) {
  const number = req.headers['hafa-change']
  if (number === undefined) return null // A page that was open before the server learned this.
  if (!/^[0-9a-f]{32}$/.test(number)) throw new ControlError(400, 'invalid-change-number')
  return number
}

// When an answer gets lost, the page sends the change again with the same number. The change happens once:
// the repeat waits for the first one and gets its result. A refused change did nothing, so it isn't kept,
// and a repeat is judged anew.
function rememberedChanges(keepFor) {
  const changes = new Map()

  function makeRoom(device) {
    const mine = [...changes].filter(([, change]) => change.device === device)
    const full = mine.length >= rememberedPerDevice ? mine : changes.size >= rememberedInAll ? [...changes] : null
    if (!full) return
    const oldest = full.find(([, change]) => change.finished)
    if (!oldest) throw new ControlError(429, 'slow-down')
    clearTimeout(oldest[1].timer)
    changes.delete(oldest[0])
  }

  return (device, number, content, perform) => {
    const key = device + ':' + number
    const known = changes.get(key)
    if (known) {
      if (known.content !== content) throw new ControlError(409, 'change-number-used')
      return known.result
    }
    makeRoom(device)
    const change = { device, content, finished: false, result: perform() }
    changes.set(key, change)
    // Only this change, never a newer one with the same number.
    const forget = () => { if (changes.get(key) === change) changes.delete(key) }
    change.result.then(() => {
      change.finished = true
      change.timer = setTimeout(forget, keepFor).unref()
    }, forget)
    return change.result
  }
}

// One memory for all addresses of the page: a phone may send a change over the home Wi-Fi, lose it, and ask again over Tailscale.
export function changeMemory(keepFor = rememberFor) {
  return { doOnce: rememberedChanges(keepFor), pressOnce: rememberedChanges(rememberKeyFor) }
}

function runHandler(handler, context) {
  if (types.isAsyncFunction(handler)) throw Error('invalid-handler')
  let running = true
  const store = new Proxy(context.store, {
    get(target, key) {
      const value = Reflect.get(target, key)
      if (typeof value !== 'function') return value
      return (...args) => {
        if (!running) throw Error('store-used-after-handler')
        return Reflect.apply(value, target, args)
      }
    }
  })
  try {
    const result = handler({ ...context, store })
    if (typeof result?.then === 'function') {
      if (types.isPromise(result)) Promise.prototype.then.call(result, undefined, () => {})
      throw Error('invalid-handler-result')
    }
    return result
  } finally {
    running = false
  }
}

export function controlHTTP({
  tls, getOrigin, allowedPeer, store, transaction, now, report, beforeReply,
  routes = controlRoutes, readUpload = () => { throw new ControlError(503, 'converter-unavailable') },
  reviewPicture = () => { throw new ControlError(503, 'picture-unavailable') },
  turnedPhoto = () => { throw new ControlError(503, 'converter-unavailable') },
  tv = createTvClient(), games = createGamesClient(),
  place = 'home', otherAddress = null, limits = rateLimits(now),
  // The one address of the page, when it has one that works everywhere. Every answer says whether its caller came over
  // Tailscale.
  address = () => null, strict = false, connectTo = [], askedFrom = () => [], sharedPeer = null, isFar = peer => peer === sharedPeer,
  photoReady = () => {}, sockets = new Set(), timeout = requestDeadline, socketIdle = requestDeadline,
  restFor = restDeadline, keepChanges = rememberFor, memory = changeMemory(keepChanges)
}) {
  const headers = {
    ...pageHeaders,
    'Content-Security-Policy': [pageHeaders['Content-Security-Policy'], connectTo.length && `connect-src 'self' ${connectTo.join(' ')}`].filter(Boolean).join('; '),
    ...(strict && { 'Strict-Transport-Security': strictTransport })
  }
  const matchRoute = validateRoutes(routes)
  const pending = new WeakMap()
  // Connections waiting for their next request, the longest first, with the bytes they had received by then.
  const resting = new Map()
  const latest = new WeakMap() // The last response of each connection.
  const { doOnce, pressOnce } = memory

  function gate(req, response) {
    const origin = getOrigin()
    if (req.headers.host !== origin.host) throw new ControlError(421, 'wrong-host')
    if (!allowedPeer(req.socket.remoteAddress)) throw new ControlError(403, 'peer-denied')
    let found
    try {
      const [, version = pageVersion, file = req.url] = versioned.exec(req.url) ?? []
      // The files of another version aren't here any more, and a mix of two could break the page.
      if (version !== pageVersion && file !== '/control.js') throw new ControlError(404, 'not-found')
      found = version === pageVersion ? matchRoute(file) : { route: startOver }
    } catch (error) {
      if (error instanceof ControlError && error.status === 404) error.goTo = pageInstead(req)
      throw error
    }
    const { route, id, query } = found
    if (req.method !== route.method) throw new ControlError(405, 'method-denied')
    const session = sessionCookie(req, place, hash => store.identity(hash))
    const identity = route.public ? { state: 'signed-out' } : store.identity(session.hash)
    showAccess(response, identity)
    authorize(route, identity)
    const site = req.headers['sec-fetch-site']
    if (!route.public && site !== undefined && site !== 'same-origin') {
      throw new ControlError(403, 'site-denied')
    }
    if (req.method !== 'GET' && req.headers.origin !== origin.origin) throw new ControlError(403, 'origin-denied')
    checkBody(req, route.body)
    return { route, session, id, query, identity }
  }

  function checkVisibility(route, context) {
    if (route.visible && route.visible(context) !== true) {
      throw context.id === undefined ? new ControlError(403, 'access-denied') : new ControlError(404, 'not-found')
    }
  }

  // Looking at an invite and using one share one allowance of wrong links.
  function inviteState(secret, caller) {
    const state = store.joinInviteState(secret, place)
    if (state === 'invalid-invite') wrongLink(caller, state)
    return state
  }

  function wrongLink(caller, problem) {
    countTry(caller, 'failed', 5, sharedWrongLinks)
    throw new ControlError(404, problem)
  }

  // Phones that share an address also count each for itself, so one of them can't use up what the others have.
  function countTry({ peer, phone }, kind, each, together, inAll = []) {
    const counted = [...(peer === sharedPeer ? [[`${kind}:${peer}:${phone}`, each], [`${kind}:${peer}`, together]] : [[`${kind}:${peer}`, each]]), ...inAll]
    for (const [key, most] of counted) limits.check(key, most)
    for (const [key] of counted) limits.take(key)
  }

  function mutate(req, route, session, data, id, uploadSender, prepared) {
    const options = route.allowPendingPublish
      ? { onPublishError: value => ({ ...value, result: { ...value.result, published: false } }) }
      : undefined
    return transaction(() => {
      const identity = store.identity(session.hash)
      authorize(route, identity)
      if (uploadSender && identity.id !== uploadSender.id) throw new ControlError(403, 'access-denied')
      const caller = { peer: req.socket.remoteAddress, phone: session.hash }
      if (req.url === '/api/join-preview') inviteState(data.secret, caller)
      if (['/api/cross', '/api/cross-preview'].includes(req.url) && !store.crossingWorks(data.secret, place)) {
        wrongLink(caller, 'link-finished')
      }
      if (req.url === '/api/come-back') countTry({ ...caller, phone: String(data.key).slice(0, 87) }, 'come-back', 10, sharedComingBack)
      const joining = req.url === '/api/join'
      if (joining) {
        if (!session.hash) throw new ControlError(409, 'cookie-required')
        const state = inviteState(data.secret, caller)
        if (state === 'open') countTry(caller, 'join', 10, sharedJoins, [['join-all', 30]])
      }
      if (route.tvKey) {
        limits.check(`key:${identity.id}`, keysPerMinute)
        limits.take(`key:${identity.id}`)
      } else if (identity.state === 'active' && !uploadSender) { // A photo was counted before it was read.
        const bucket = `device:${identity.id}`
        limits.check(bucket, 120)
        if (route.tvAction) limits.check(`tv:${identity.id}`, 10)
        limits.take(bucket)
        if (route.tvAction) limits.take(`tv:${identity.id}`)
      }
      const context = {
        identity, session, data, store, id, place, otherAddress, address: address(), ...(route.first && { prepared }),
        askDeleted: req.headers['hafa-deleted'] === 'ask', // The page can say that a photo was deleted before, and ask.
        tellComeBack: how => report(['controlComeBack', new Date(now()).toISOString(), how, 'cookies:' + sentCookies(req).length,
          comeBackTimes.includes(data.when) ? data.when : 'unknown', browserOf(req.headers['user-agent']), ...keptThere(data)].join(' ')),
        tellKey: () => report(['controlKey', new Date(now()).toISOString(), browserOf(req.headers['user-agent']), ...keptThere(data)].join(' '))
      }
      checkVisibility(route, context)
      const result = runHandler(route.handler, context)
      if (identity.state === 'active' && store.identity(session.hash).state === 'active') store.touch(identity.id, session.hash)
      return {
        result,
        selfRemoval: route.allowSelfRemoval && identity.id === data?.id,
        also: route.also?.(result) ?? null,
        actorId: identity.id
      }
    }, options)
  }

  async function change(req, route, { session, data, id, uploadSender }, signal) {
    // Taking a photo off the TV never waits for an earlier change to get there.
    const ready = () => {
      if ((route.photoState || req.url.startsWith('/api/settings/')) && !route.allowWhileUpdating) photoReady()
    }
    ready()
    let prepared
    if (route.first) {
      checkVisibility(route, { identity: store.identity(session.hash), session, store, data, id })
      prepared = await route.first({ id, data, turnedPhoto }, signal)
      signal.throwIfAborted()
      ready()
    }
    const mutation = mutate(req, route, session, data, id, uploadSender, prepared)
    const done = types.isPromise(mutation) ? await mutation : mutation
    if (!route.act) return done
    const recheck = () => {
      const current = store.identity(session.hash)
      authorize(route, current, done.also)
      if (current.id !== done.actorId) throw new ControlError(403, 'access-denied')
    }
    signal.throwIfAborted()
    recheck()
    try {
      const result = await route.act({
        id, data, identity: { id: done.actorId }, prepared: done.result, tv, games, recheck, store, home: getOrigin().origin + '/'
      }, signal)
      return { ...done, result }
    } catch (failure) {
      // The TV may have done it all the same. So this is an outcome to remember, not a refusal.
      return { ...done, failure }
    }
  }

  // A numbered change goes on when the connection breaks, because the page will ask for its result.
  async function changeForRepeats(...args) {
    const controller = new AbortController()
    const deadline = setTimeout(() => controller.abort(new ControlError(408, 'request-timeout')), timeout)
    try { return await change(...args, controller.signal) } finally { clearTimeout(deadline) }
  }

  async function handle(req, response, expect = false) {
    const socket = req.socket
    resting.delete(socket)
    latest.set(socket, response)
    response.once('finish', () => {
      if (latest.get(socket) === response && !socket.destroyed) resting.set(socket, socket.bytesRead)
    })
    pending.set(socket, (pending.get(socket) ?? 0) + 1)
    const cleanup = []
    let budget, replyAt, signedIn
    let number = null
    async function dispose(job) {
      try { await job() } catch { report('controlRequestCleanupFailed') }
    }
    async function drainCleanup() {
      while (cleanup.length) await dispose(cleanup.pop())
    }
    for (const [key, value] of Object.entries(headers)) response.setHeader(key, value)
    if (isFar(req.socket.remoteAddress)) response.setHeader('Hafa-Way', 'tailscale')
    try {
      const { route, session, id, query, identity: sender } = gate(req, response)
      if (!route.public) signedIn = session.hash
      // Photos count on their own, so sending hundreds of them never holds up anything else. One too many is refused
      // before any of it is read, and the connection closes.
      if (route.body.read === readPhotoUpload) {
        limits.check(`upload:${sender.id}`, uploadsPerMinute)
        limits.take(`upload:${sender.id}`)
      }
      budget = requestBudget(req, route.body, timeout)
      if (expect) response.writeContinue()
      const data = await budget.wait(readBody(req, route.body, job => {
        if (budget.signal.aborted) void dispose(job)
        else cleanup.push(job)
      }, budget.signal, sender, readUpload))
      budget.signal.throwIfAborted()
      if (response.destroyed || socket.destroyed) return
      const photoRoute = route.photoState === true
      const settingsWrite = req.method !== 'GET' && req.url.startsWith('/api/settings/')
      const uploadSender = route.body.read === readPhotoUpload ? sender : null
      // Whoever can't see hidden photos gets every answer after the same time, repeats included.
      if (uploadSender && !can(uploadSender, 'photos')) replyAt = performance.now() + 350
      let result
      let prepared
      let acted
      if (req.method !== 'GET') {
        if ((photoRoute || settingsWrite) && !response.socket) {
          await once(response, 'socket', { signal: budget.signal })
        }
        const details = { session, data, id, uploadSender }
        if (route.body.kind === 'json' && !route.harmless && session.hash) number = changeNumber(req)
        // A browser may send a request again by itself when the connection breaks. For a key that must show.
        if (route.tvKey && !number) throw new ControlError(400, 'invalid-change-number')
        // A secret is for this answer only. Nothing keeps it, and a repeat gets a new one.
        result = await budget.wait(number && !route.secret
          ? (route.tvKey ? pressOnce : doOnce)(session.hash, number, hash(req.url + '\n' + JSON.stringify(data)),
            () => changeForRepeats(req, route, details))
          : change(req, route, details, budget.signal))
        if (result?.failure) throw result.failure
      } else if (route.prepare) {
        if (photoRoute) photoReady()
        checkVisibility(route, { identity: sender, session, store, data, id })
        prepared = await budget.wait(route.prepare({ id, identity: sender, reviewPicture }, budget.signal))
      } else if (route.act) {
        const recheck = () => {
          const current = store.identity(session.hash)
          authorize(route, current)
          if (current.id !== sender.id) throw new ControlError(403, 'access-denied')
        }
        recheck()
        acted = await budget.wait(route.act({ id, data, identity: sender, tv, games, recheck }, budget.signal))
      }

      if (replyAt) await delay(Math.max(0, replyAt - performance.now()), undefined, { signal: budget.signal })
      if (beforeReply) await budget.wait(beforeReply(req.url))
      // A pipelined response can be queued behind another request on this connection.
      // Wait until it owns the socket before checking access and reading private bytes.
      if (photoRoute && !response.socket) await once(response, 'socket', { signal: budget.signal })
      budget.signal.throwIfAborted()
      if (response.destroyed || socket.destroyed) return
      let identity = route.public ? { state: 'signed-out' } : store.identity(session.hash)
      showAccess(response, identity)
      if (result?.selfRemoval && !mayUse(route, identity)) {
        response.writeHead(204)
        response.end()
        return
      }
      authorize(route, identity, result?.also)
      if (uploadSender && identity.id !== uploadSender.id) throw new ControlError(403, 'access-denied')
      if (result && route.signsIn) {
        if (identity.state !== 'active' || identity.id !== result.result.device) throw new ControlError(403, 'access-denied')
      } else if (result && (route.act || number) && identity.id !== result.actorId) {
        throw new ControlError(403, 'access-denied')
      }
      if (req.method === 'GET' && identity.state === 'active' && identity.last_seen <= now() - 60_000) {
        transaction(() => {
          const current = store.identity(session.hash)
          authorize(route, current)
          if (current.state === 'active') store.touch(current.id, session.hash)
        })
        identity = store.identity(session.hash)
        authorize(route, identity)
      }
      // Something taken off the TV or out of the games is gone already, so say so.
      if (photoRoute && !route.allowWhileUpdating) photoReady()
      // Both reads and serialization are synchronous after this check.
      const context = {
        identity, session, store, data, id, query, place, otherAddress, address: address(),
        gamesConfigured: Boolean(games?.configured),
        ...(route.prepare && { prepared }),
        ...(route.act && req.method === 'GET' && { acted })
      }
      // Photo writes also check that the result still describes the photo at reply time.
      if (id !== undefined && (photoRoute || !result)) {
        checkVisibility(route, { ...context, payload: result?.result })
      }
      let payload = result ? result.result : runHandler(route.handler, context)
      // Rights can change while a photo is on its way, and the receipt follows them.
      if (uploadSender) payload = store.uploadReceipt(id, identity)
      if (req.url === '/api/join') payload = identity
      if (id === undefined) checkVisibility(route, { ...context, payload })
      // Not with every answer: an open page asks every two seconds, and a phone that's put away while its browser writes
      // cookies may lose them.
      if (route.renewsCookie && session.token && (identity.state === 'active' || identity.state === 'waiting' ||
        req.url === '/api/join-cookie' || req.url === '/api/join')) setCookie(response, session.token)
      if (route.type !== json && !Buffer.isBuffer(payload)) throw Error('invalid-byte-response')
      const contentType = Array.isArray(route.type) ? sniffImageType(payload) : route.type
      if (!contentType || (Array.isArray(route.type) && !route.type.includes(contentType))) {
        throw Error('invalid-byte-response')
      }
      const packed = route.packed && packing(req.headers['accept-encoding'])
      if (route.packed) response.setHeader('Vary', 'Accept-Encoding')
      if (route.etag) {
        // Other bytes, so another mark.
        const etag = packed ? route.etag.slice(0, -1) + '-' + packed + '"' : route.etag
        response.setHeader('Cache-Control', 'no-cache')
        response.setHeader('ETag', etag)
        if (req.headers['if-none-match'] === etag) {
          response.writeHead(304)
          response.end()
          return
        }
      }
      if (route.mark) {
        // Still no-store: the browser keeps nothing. The page has the list, and says which one with its next request.
        const marks = route.mark(payload, identity)
        for (const [name, value] of Object.entries(marks)) response.setHeader(name, value)
        response.setHeader('Vary', 'Accept-Encoding')
        if (req.headers['if-none-match'] === marks.ETag) {
          response.writeHead(304)
          response.end()
          return
        }
        if (packing(req.headers['accept-encoding'], ['gzip'])) {
          response.setHeader('Content-Type', contentType)
          response.setHeader('Content-Encoding', 'gzip')
          response.end(gzipSync(JSON.stringify(payload)))
          return
        }
      }
      response.setHeader('Content-Type', contentType)
      if (route.outside) {
        response.setHeader('Vary', 'Origin')
        if (askedFrom().includes(req.headers.origin)) response.setHeader('Access-Control-Allow-Origin', req.headers.origin)
      }
      if (packed) {
        response.setHeader('Content-Encoding', packed)
        payload = route.packed[packed]
      }
      response.end(route.type === json ? JSON.stringify(payload) : payload)
    } catch (error) {
      if (replyAt && !budget.signal.aborted) {
        await delay(Math.max(0, replyAt - performance.now()), undefined, { signal: budget.signal }).catch(() => {})
      }
      if (budget?.signal.aborted) error = budget.signal.reason
      await drainCleanup()
      if (response.destroyed || socket.destroyed) return
      const known = error instanceof ControlError
      if (!known) report('controlRequestFailed')
      const status = known ? error.goTo ? 302 : error.status : 500
      // What this device may do can have changed since the request came in, and that may be why it is refused.
      if (status === 403 && signedIn) {
        try { showAccess(response, store.identity(signedIn)) } catch { hideAccess(response) }
      }
      if (!req.complete || expect || status === 400 || status === 408) response.setHeader('Connection', 'close')
      if (status === 302) {
        response.writeHead(status, { Location: error.goTo })
        response.end()
        return
      }
      if (error.retryAfter) response.setHeader('Retry-After', error.retryAfter)
      response.writeHead(status, { 'Content-Type': json })
      response.end(errorBody(error),
        status === 400 ? () => req.socket.destroy() : undefined)
    } finally {
      budget?.clear()
      const left = pending.get(socket) - 1
      if (left) pending.set(socket, left)
      else pending.delete(socket)
      await drainCleanup()
    }
  }

  const server = createServer({
    ...tls, handshakeTimeout: headerDeadline, requestTimeout: 0,
    headersTimeout: headerDeadline, connectionsCheckingInterval: 250
  }, handle)
  server.keepAliveTimeout = restFor
  const peers = new Map()
  // A phone that lost its Wi-Fi leaves connections behind. They must not keep it, or anyone else, out.
  function closeLongestResting(isTheirs) {
    for (const [socket, received] of resting) {
      if (!isTheirs(socket.remoteAddress)) continue
      if (socket.bytesRead !== received) continue // Its next request is on its way.
      resting.delete(socket)
      socket.destroy()
      return true
    }
    return false
  }
  server.prependListener('connection', socket => {
    const peer = socket.remoteAddress
    const count = peers.get(peer) ?? 0
    const isShared = peer === sharedPeer
    const isFull = () => count >= (isShared ? socketLimit : peerLimit) && !closeLongestResting(other => other === peer)
    const isHomeFull = () => !isShared && sockets.size - (peers.get(sharedPeer) ?? 0) >= socketLimit && !closeLongestResting(other => other !== sharedPeer)
    // In this order: whoever gets no connection anyway closes nobody else's.
    if (!allowedPeer(peer) || isFull() || isHomeFull()) {
      socket.destroy()
      return
    }
    sockets.add(socket)
    peers.set(peer, count + 1)
    socket.once('close', () => {
      sockets.delete(socket)
      const remaining = peers.get(peer) - 1
      if (remaining) peers.set(peer, remaining)
      else peers.delete(peer)
    })
  })
  server.on('secureConnection', socket => socket.once('close', () => resting.delete(socket)))
  server.setTimeout(socketIdle, socket => {
    if (!pending.has(socket)) socket.destroy()
  })
  server.on('checkContinue', (req, response) => void handle(req, response, true))
  server.on('checkExpectation', (_req, response) => {
    response.writeHead(417, { ...headers, Connection: 'close' })
    response.end()
  })
  server.on('tlsClientError', (_error, socket) => socket.destroy())
  server.on('clientError', (error, socket) => {
    const fields = Object.entries(headers).map(([key, value]) => `${key}: ${value}\r\n`).join('')
    const status = error.code === 'ERR_HTTP_REQUEST_TIMEOUT' ? '408 Request Timeout' : '400 Bad Request'
    if (!socket.writable || socket.writableEnded) {
      socket.destroy()
      return
    }
    socket.end(`HTTP/1.1 ${status}\r\n${fields}Connection: close\r\nContent-Length: 0\r\n\r\n`,
      () => socket.destroy())
  })
  return server
}
