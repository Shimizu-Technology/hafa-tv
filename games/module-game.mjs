// THE CONTRACT for a new game. A game is one folder, and nothing outside it:
//
//   games/modules/<id>/game.json              what it is, its goal in one line, its place on the shelf, its
//                                             settings and its files (checked in modules.mjs)
//   games/modules/<id>/rules.mjs              the rules, below
//   games/modules/<id>/phone.js, phone.css    the panel on each phone
//   games/modules/<id>/screen.js, screen.css  the panel on the TV
//   games/modules/<id>/icon.svg               its picture
//   games/modules/<id>/data/*.json            words and questions: only the rules ever see them
//   games/modules/<id>/*.test.mjs             never served
//
// games/samples/sample-secret is a whole game to copy, and games/modules/README.md says how.
//
// rules.mjs exports pure functions. `state` is the game's own plain data (what JSON can hold) and is
// frozen: return a new one. No clock, no files: time and chance come in as `now` (ms) and `random`.
//
//   start({ seats, options, data, used, kept, now, random })  -> result
//   advance(state, { seats, now, random })                    -> result   the deadline has come. One change
//   act(state, { seats, player, action, now, random })        -> result or { refuse }
//   seat(state, { seats, player, change, now, random })       -> result   joined, left, removed, away, back
//   skip(state, { seats, by, now, random })                   -> result or { refuse }   by: crown, owner
//   deadline(state)                                           -> ms or null
//   tv(state, { seats, now })                                 -> what the TV panel gets
//   phone(state, { seats, player, now })                      -> what this phone's panel gets, or null:
//                                                                "You're in next"
//   finished(state, { seats, early })                         -> null, or { moment, standings? }. `early` is
//                                                                true when too few players are left: the
//                                                                ending so far, or null for just the points
//   actions = { vote: { from: 'any', fields: { entry: { min: 0, max: 7 } } } }
//     from:   'any' or 'crown'
//     fields: { min, max } a whole number · { words: [...] } one of them · { letters: 30 } typed text, tidied
//
//   result = { state,                 what the game is now
//              points?: { p1: 2 },    added once by the room. Points for someone who left are dropped
//              window?: true,         a new stage or a fresh prompt: taps from the one before no longer count
//              reply?: {...},         act only: just for the player who acted, at most 512 bytes
//              used?: ['q12'],        ids not to use again this evening, each up to 40 letters. The next
//                                     game's `start` gets them back as `used`, the oldest first
//              keep?: {...},          something small for this game's next `start`, which gets it as `kept`, or null.
//                                     It takes the place of what was kept before. Null forgets it
//              progress?: {...} }     how far somebody is: `reached`, below
//   refuse = 'not-now' | 'not-you' | 'already' | 'bad-choice' | 'unknown'     nothing changes
//   moment = { text, ids?, title? }   the one clear ending: why, and who (first place when left out). `title` is for
//                                     a team: 'Coral team wins!', where it would say who won or tied
//   standings = [{ id, place, note? }]  only when points don't decide. place: null ranks nobody
//
// A game with `"needs": ["photos"]` plays with the family photos an owner chose for the games. Its `start` and
// `advance` also get `photos`, [{ id, kind: 'person'|'place'|'event', name, year }] with `year` a number or null,
// and `year`, the calendar year it is now. It exports three more functions:
//   checkPhotos(photos, year)                                 -> { ok, reason }   can it start with these?
//   photosNeeded(photos, year)                                -> what's missing when it can't, for every screen:
//                                                                { more: 2, what: 'photos of 2 more people' }
//   photos(state, { seats, photos, year, now, random })       -> result   the list changed. A photo that isn't in
//                                                                it any more must be gone from both views
// Its `tv` says which picture may be seen now: `photoId`, and `photoStep` from 0, a blur, to 4, sharp. The TV's
// panel gets it with ctx.photo(photoId, photoStep). A phone's view must never have the photoId, nor a name or
// year that's still to be guessed. How far the round is, `photoStep`, is no secret.
//
// A game with `"body"` is played in front of a camera. games/body/body.mjs makes everything it exports, `body` too. Such a
// game, and Pier Run, get `house` in every call: the house's one camera (house-camera.mjs) as { id, name, doing, away,
// isNew? }, or null when there's none. It's nobody's seat and never in `seats`. What its page asks for comes to `act` with
// `house` as the `player`, and `seat` hears when it goes away, comes back or is removed. `start` gets `first` too: the
// first screen has to stay for whoever never saw it.
//
// A live game (kind "live") also exports world, step, frame, scene and over, and may export note, or tell and told: games/modules/README.md. When a
// round's world is over, `advance` is called with its `outcome` as well, and a new stage always begins.
// A game with `"points": false` in game.json has no points and no places: returning either is an error, every
// `score` and `place` that leaves the server is null, and the results show the notes in the order people sit.
//
// In front of a camera a seat has three more: `person` says who it is ('h1', or 'g0' for a guest) when they said that they're in,
// `phone` when they have one here, and `remote` for a phone that's nobody's: it may be the camera and plays nothing. With at least
// one `person` in, the rules give everybody their turns (games/turns.mjs), and may end with places there too: such a
// standing has its `score`, what they reached.
//
// `seats` is [{ id, colorSlot, connected, away, little, crown }], everyone in the room in the order they joined,
// and `player` is one of them. An id never changes and is never given to anyone else. `colorSlot`, 0 to 7, is
// the player's colour: theirs until they leave, and different for everyone in the room. A place in `seats`
// isn't: it changes when somebody leaves.
//
// THE ROOM DOES THE REST, the same for every game (this file and room.mjs):
//   - Every command goes in this order: due deadlines, who's asking, the stage number, the fields, `act`.
//     The same action again after a lost reply gets the same reply and never reaches `act`.
//   - It holds the points, equal scores share a place, and the standings are fixed when the results appear.
//   - It keeps the last 300 `used` ids of each game and hands them to the next room, in memory only, until
//     the game has used nothing for 12 hours. They are in no view, answer or log.
//   - It holds what each game last asked to `keep` until the room ends. That is in no view, answer or log either, and
//     never goes on into the next room: there the same id is somebody else.
//   - A game whose levels go on from one evening to the next exports `reached(progress, options)`: how far this one is, as a
//     number. Then `start`, `advance`, `act`, `skip` and `seat` get `progress` too, { house, [seat id] }: what the game last said about
//     each person who's in, or null. `house` is for when nobody said who plays. It answers with `progress` in the same shape, for
//     whoever it's about, and each is an object of a few whole numbers and lists of them (isProgress in people.mjs). The
//     server keeps it with the people of the house, a guest's only as long as they're in, and no view, answer or log has it.
//     A row in game.json with `"reached": true` shows only the levels that somebody who's in has reached.
//   - Skip ends the round without points and always starts a new stage.
//   - Fewer players than the game needs: over at once when they left. When they're only away it stands still, and after
//     a few minutes it's over the same way (standstill.mjs). In front of the camera nobody needs a phone, so there a
//     phone that's away is nobody who's missing.
//   - A game can stand still: because somebody asked, or because too few phones are here. Your rules never hear of
//     it: their `now` stands still too (games/standstill.mjs).
//   - What a game must do itself, because only it knows its rounds: keep latecomers out until the next one,
//     stop waiting for whoever left, and read `little` when a round starts. games/rounds.mjs has the helpers.
//   - A view is at most 6 KiB and names nothing `players`, `you`, `timeLeftMs`, `stageNumber` or `photo`: the
//     page adds those (names, animals and scores, this phone's player, time to the deadline, the stage number,
//     where the TV finds a family photo).
//     Two names mean something to the page: `durationMs` draws a timer bar, `pill` is the small "2 of 3".
//   - Anything outside these rules throws, so a test sees it. In the real server the game ends with the
//     scores so far instead.

import { HOUSE } from './house-camera.mjs'
import { cleanText } from './packs.mjs'
import { computeStandings } from './scoring.mjs'
import { endGameToResults, newStage } from './stages.mjs'
import { PEOPLE, isProgress } from './people.mjs'
import { howMany } from './standstill.mjs'
import { everyone, inTurn, phonesOf, sidesOf } from './who.mjs'

export const MAX_VIEW_BYTES = 6 * 1024
export const MAX_REPLY_BYTES = 512
export const MAX_KEEP_BYTES = 512
export const MAX_NOTE_LETTERS = 40
const MAX_TITLE_LETTERS = 24
export const MAX_USED = 300
export const USED_MS = 12 * 60 * 60_000
const MAX_USED_LETTERS = 40
export const REFUSALS = Object.freeze(['not-now', 'not-you', 'already', 'bad-choice', 'unknown'])
export const RULE_FUNCTIONS = Object.freeze([
  'start', 'deadline', 'advance', 'act', 'seat', 'skip', 'tv', 'phone', 'finished',
])

export const PHOTO_FUNCTIONS = Object.freeze(['checkPhotos', 'photosNeeded', 'photos'])
export const LIVE_FUNCTIONS = Object.freeze(['world', 'step', 'frame', 'scene', 'over']) // and `note`, or `tell` and `told`, if it has them

const RESULT_KEYS = new Set(['state', 'points', 'window', 'reply', 'used', 'keep', 'progress'])
const SHELL_KEYS = ['players', 'you', 'timeLeftMs', 'stageNumber', 'photo']
const FIELD_KINDS = new Set(['max,min', 'words', 'letters'])

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

// Plain data, all the way down, and frozen so a rule can't change it by accident.
function plain(value, path) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)) return value
  const proto = typeof value === 'object' ? Object.getPrototypeOf(value) : undefined
  if (!Array.isArray(value) && proto !== Object.prototype && proto !== null) {
    throw new TypeError(`${path} isn't plain data`)
  }
  if (Object.isFrozen(value)) return value
  for (const [key, item] of Object.entries(value)) plain(item, `${path}.${key}`)
  return Object.freeze(value)
}

function atMost(value, bytes, what) {
  const size = Buffer.byteLength(JSON.stringify(plain(value, what)), 'utf8')
  if (size > bytes) throw new RangeError(`${what} is ${size} bytes, more than ${bytes}`)
  return value
}

export function validateActions(actions) {
  if (!isObject(actions)) throw new TypeError('actions must be an object')
  for (const [name, spec] of Object.entries(actions)) {
    const kinds = isObject(spec?.fields) ? Object.values(spec.fields) : [null]
    const ok = (spec?.from === 'any' || spec?.from === 'crown') && kinds.every(kind =>
      isObject(kind) &&
      FIELD_KINDS.has(Object.keys(kind).sort().join()) &&
      (!('max' in kind) || (Number.isInteger(kind.min) && Number.isInteger(kind.max) && kind.min <= kind.max)) &&
      (!('letters' in kind) || (Number.isInteger(kind.letters) && kind.letters >= 1 && kind.letters <= 60)) &&
      (!('words' in kind) || (Array.isArray(kind.words) && kind.words.every(word => typeof word === 'string'))))
    if (!ok) throw new TypeError(`action "${name}" needs from and fields the contract knows`)
  }
}

// Exactly the declared fields, or null.
function readFields(spec, given) {
  if (!isObject(given)) return null
  const names = Object.keys(spec)
  if (Object.keys(given).length !== names.length || !names.every(name => Object.hasOwn(given, name))) return null
  const fields = {}
  for (const name of names) {
    const { min, max, words, letters } = spec[name]
    let value = given[name]
    if (letters !== undefined) value = cleanText(value, letters)
    else if (words !== undefined) value = words.includes(value) ? value : null
    else value = Number.isInteger(value) && value >= min && value <= max ? value : null
    if (value === null) return null
    fields[name] = value
  }
  return fields
}

// By this computer's own calendar, asked anew each time, so it changes at New Year in the middle of a game too.
export const yearNow = () => new Date().getFullYear()

// Who does what, and with what, in the line every playing screen has in the same place. By the view's phase or step.
const DOING = Object.freeze({
  slide: 'Everybody: slide your thumb on your phone',
  steer: 'Everybody: steer with your thumb on your phone',
  none: 'Everybody: play on your phone',
})
function doingNow({ doing, kind, thumb = kind === 'live' ? 'steer' : 'none' }, view) {
  // The house has its camera, so nobody picks one.
  if (view.house && ['ready', 'camera'].includes(view.step)) return ['asleep', 'tap', 'stuck'].includes(view.house.doing) ? 'Somebody: open the camera' : 'Everybody: stand in front of the TV'
  const at = [view.phase, view.stage, view.step].find(name => typeof name === 'string')
  if (doing) return doing[at] ?? 'Everybody: watch the TV'
  return kind === 'live' && at !== 'play' ? 'Everybody: watch the TV' : DOING[thumb]
}

export function moduleGame({ manifest, rules, data = {}, year = yearNow }) {
  const { id, title } = manifest
  const withPhotos = manifest.needs.includes('photos')
  const { min } = manifest.players
  const hasPoints = manifest.points !== false
  // What everybody can set for their own thumb, on their own phone: steering, sliding or nothing.
  const thumb = manifest.kind !== 'live' || manifest.thumb === 'none' ? null : manifest.thumb ?? 'steer'

  // Only for a game in front of a camera, and only where the server has the camera's page.
  const hasCamera = Boolean(manifest.body) || id === 'pier'
  const houseSeat = camera => (camera
    ? Object.freeze({ id: HOUSE, rev: camera.rev, name: camera.name, doing: camera.doing, away: camera.doing === 'asleep', ...(camera.isNew ? { isNew: true } : {}), colorSlot: null, little: false })
    : null)
  const houseFor = state => (hasCamera ? { house: houseSeat(state.house) } : {})
  // Whose progress it is: a person's of the house by their place, a guest's as long as they're in, and the house's own
  // where nobody said who plays.
  const keyOf = ({ person, who }) => (PEOPLE.includes(person) ? person : who)
  const inWithName = state => everyone(state).filter(({ person }) => person)
  const progressFor = state => (rules.reached ? { progress: Object.freeze({
    [HOUSE]: state.progress[HOUSE]?.[id] ?? null,
    ...Object.fromEntries(inWithName(state).map(seat => [seat.id, state.progress[keyOf(seat)]?.[id] ?? null])),
  }) } : {})
  function withProgress(state, changes, events) {
    const kept = {}, all = { ...state.progress }
    for (const [who, value] of Object.entries(changes)) {
      const seat = inWithName(state).find(one => one.id === who)
      if (!seat && who !== HOUSE) continue // They have just left.
      if (!isProgress(value)) throw new TypeError(`${id}: progress must be a few whole numbers`)
      const key = seat ? keyOf(seat) : who
      all[key] = { ...all[key], [id]: value }
      if (key === HOUSE || PEOPLE.includes(key)) kept[key] = value
    }
    if (Object.keys(kept).length > 0) events.push({ type: 'progress', game: id, progress: kept })
    return all
  }
  const seatOf = (player, hostId) => Object.freeze({
    id: player.id,
    colorSlot: player.colorSlot,
    connected: player.connected,
    away: player.away,
    little: Boolean(player.little),
    crown: player.id === hostId,
    ...(hasCamera ? { person: player.who ?? null, remote: player.remote === true, phone: player.tokenHash !== null } : {}),
  })
  // What everybody who has been in this game is called. The rules never hear it: where they name somebody they say { id, or },
  // and `or` is for whoever has no name.
  const called = (state, gone = []) => ({
    ...state.game.names,
    ...Object.fromEntries([...gone, ...everyone(state)].filter(({ name }) => name).map(({ id: seat, name }) => [seat, name])),
  })
  const inWords = (words, state) => (rules.namesPeople && Array.isArray(words)
    ? words.map(part => (isObject(part) ? called(state)[part.id] ?? part.or : part)).join('') : words)
  // For the lanes, or whatever a game has, of those who aren't in the room any more.
  const goneNames = state => Object.fromEntries(Object.entries(called(state)).filter(([seat]) => !everyone(state).some(one => one.id === seat)))
  const seated = state => (hasCamera ? [...inTurn(state, sidesOf(state, { id })), ...state.remotes] : state.players)
  const seatsOf = state => Object.freeze(seated(state).map(player => seatOf(player, state.hostId)))
  const photosFor = state => (withPhotos ? { photos: state.photos, year: year() } : {})
  const inFront = { inFront: hasCamera }

  function panel(view, who) {
    if (!isObject(view)) throw new TypeError(`${id}: ${who} must return an object`)
    const taken = SHELL_KEYS.find(key => Object.hasOwn(view, key))
    if (taken) throw new TypeError(`${id}: ${who} can't use the name ${taken}`)
    return atMost(view, MAX_VIEW_BYTES, `${id}: the ${who} view`)
  }
  const tvPanel = (state, now) => {
    const view = rules.tv(state.game.state, { seats: seatsOf(state), now, ...houseFor(state) })
    return panel(rules.namesPeople ? { ...view, names: goneNames(state) } : view, 'tv')
  }
  function phonePanel(state, player, now) {
    const view = rules.phone(state.game.state, { seats: seatsOf(state), player: player.id === HOUSE ? player : seatOf(player, state.hostId), now, ...houseFor(state) })
    return view === null ? null : panel(view, 'phone')
  }

  function dueAt(state) {
    const due = rules.deadline(state)
    if (due !== null && !Number.isFinite(due)) throw new TypeError(`${id}: deadline must be a time or null`)
    return due
  }
  // A live game's own first screen shows the thumb and whose colour is whose, so there's no how-to before it. The first
  // time it stays long enough to read, whatever the rules say.
  const withHold = ({ state, hold }) => {
    const due = dueAt(state)
    return due === null ? null : due + (hold ?? 0)
  }
  function timeLeft(state, now) {
    const due = withHold(state.game)
    return due === null ? null : Math.max(0, due - now)
  }

  // What somebody reached in front of the camera.
  const isReached = score => hasCamera && Number.isInteger(score) && score >= 0

  function end(state, reason, message, events, { moment = null, standings: given = null } = {}) {
    if (given !== null && new Set(given.map(entry => entry.id)).size < given.length) {
      throw new TypeError(`${id}: standings name a player twice`)
    }
    const players = hasCamera ? everyone(state) : state.players
    const byPoints = computeStandings(players, state.hostId)
      .map(entry => (hasPoints ? entry : { ...entry, place: null, score: null }))
    let standings = byPoints
    if (given !== null) {
      const listed = given.flatMap(({ id: seat, place = null, note = null, score = null }) => {
        if (place !== null && !(Number.isInteger(place) && place >= 1)) throw new TypeError(`${id}: a place is 1 or more, or null`)
        if (place !== null && !hasPoints && !isReached(score)) throw new TypeError(`${id}: a game without points has no places`)
        const entry = byPoints.find(other => other.id === seat)
        return entry ? [{ ...entry, place, ...(hasPoints || place === null ? {} : { score }), ...(note === null ? {} : { note: shortText(note) }) }] : []
      })
      const rest = byPoints.filter(entry => !listed.some(other => other.id === entry.id))
      standings = [...listed, ...rest.map(entry => ({ ...entry, place: null }))]
    }
    if (!hasPoints && !standings.some(({ place }) => place !== null)) standings = players.map(player => standings.find(entry => entry.id === player.id))
    return endGameToResults(state, reason, message, events, {
      title,
      standings,
      moment: moment && {
        text: shortText(inWords(moment.text, state), rules.namesPeople ? 160 : MAX_NOTE_LETTERS),
        ...(moment.title === undefined ? {} : { title: shortText(inWords(moment.title, state), MAX_TITLE_LETTERS) }),
        ids: moment.ids ?? standings.filter(entry => entry.place === 1).map(entry => entry.id),
      },
    })
  }

  function shortText(text, most = MAX_NOTE_LETTERS) {
    if (typeof text !== 'string' || text === '' || [...text].length > most) {
      throw new TypeError(`${id}: a moment, its title or a note needs 1 to ${most} letters`)
    }
    return text
  }

  // How the game itself says it ended, or null.
  function ending(state, early) {
    const over = rules.finished(state.game.state, { seats: seatsOf(state), early, ...houseFor(state) })
    if (over !== null && !isObject(over)) throw new TypeError(`${id}: finished must return null or { moment, standings }`)
    return over
  }

  const tooFew = (state, events) =>
    end(state, 'too-few-players', `${title} needs ${min} player${min === 1 ? '' : 's'}.`, events, ending(state, true) ?? {})

  // state.used is { [game id]: { ids, at } }, and `at` is when the game last used something.
  function usedBefore(state, now) {
    const mine = state.used[id]
    return mine && now - mine.at < USED_MS ? mine.ids : Object.freeze([])
  }

  function remember(state, ids, now) {
    if (!Array.isArray(ids) || !ids.every(one => typeof one === 'string' && one !== '' && one.length <= MAX_USED_LETTERS)) {
      throw new TypeError(`${id}: used must list ids of 1 to ${MAX_USED_LETTERS} letters`)
    }
    if (ids.length === 0) return state.used
    const all = [...new Set([...usedBefore(state, now).filter(one => !ids.includes(one)), ...ids])]
    return { ...state.used, [id]: Object.freeze({ ids: Object.freeze(all.slice(-MAX_USED)), at: now }) }
  }

  function keepsake(keep) {
    if (keep !== null && !isObject(keep)) throw new TypeError(`${id}: keep must be an object or null`)
    return atMost(keep, MAX_KEEP_BYTES, `${id}: keep`)
  }

  // The one place where what a rule returned becomes the room's new state.
  function apply(state, result, now, events, { fresh = false, points: withPoints = true } = {}) {
    if (!isObject(result) || !isObject(result.state) || Object.keys(result).some(key => !RESULT_KEYS.has(key))) {
      throw new TypeError(`${id}: a rule must return { state, points, window, reply, used, keep, progress }`)
    }
    let { players } = state
    if (withPoints && result.points !== undefined) {
      if (!hasPoints) throw new TypeError(`${id}: game.json says this game has no points`)
      for (const n of Object.values(result.points)) {
        if (!Number.isInteger(n) || n < 0) throw new TypeError(`${id}: points must be whole numbers from 0`)
      }
      players = players.map(player => (Object.hasOwn(result.points, player.id)
        ? { ...player, score: player.score + result.points[player.id] }
        : player))
    }
    const game = { ...state.game, state: plain(result.state, `${id}: state`) }
    let next = {
      ...state, players, game,
      ...(result.used === undefined ? {} : { used: remember(state, result.used, now) }),
      ...(result.keep === undefined ? {} : { kept: { ...state.kept, [id]: keepsake(result.keep) } }),
      ...(result.progress === undefined ? {} : { progress: withProgress(state, result.progress, events) }),
    }
    const over = ending(next, false)
    if (over !== null) return end(next, 'completed', null, events, over)
    if (fresh || result.window) next = { ...newStage(next, 'playing', events), game: { ...next.game, hold: null } }
    // The clock and every screen must work with the new state before it counts.
    dueAt(next.game.state)
    tvPanel(next, now)
    for (const player of hasCamera ? phonesOf(next) : next.players) phonePanel(next, player, now)
    return next
  }

  function seat(before, player, change, now, random, events) {
    if (change === 'back' && !player.away) return before
    const state = rules.namesPeople ? { ...before, game: { ...before.game, names: called(before, [player]) } } : before
    const gone = change === 'left' || change === 'removed'
    if (gone && howMany(inFront, state, () => true) < min) return tooFew(state, events)
    const current = everyone(state).find(other => other.id === player.id) ?? player
    return apply(state, rules.seat(state.game.state, {
      seats: seatsOf(state),
      player: seatOf(current, state.hostId),
      change,
      now,
      random,
      ...houseFor(state),
      ...progressFor(state),
    }), now, events)
  }

  return Object.freeze({
    id,
    title,
    goal: manifest.goal,
    group: manifest.group,
    body: manifest.body ?? null, // Somebody plays it in front of a camera.
    inFront: hasCamera, // So nobody needs a phone in the hand: standstill.mjs.
    camera: manifest.camera ?? false, // So it is here too, by the game's own page.
    plays: manifest.plays ?? null,
    alone: manifest.alone ?? false,
    order: manifest.order,
    needs: manifest.needs,
    min,
    options: manifest.options,
    manifest,
    thumb,

    // How far anybody who's in is, for the settings. 1 where nobody counts.
    reached(state) {
      if (!rules.reached) return 1
      const all = Object.entries(progressFor(state).progress)
      const own = all.filter(([who]) => who !== HOUSE)
      return Math.max(...(own.length > 0 ? own : all).map(([, one]) => rules.reached(one, state.settings.options[id])))
    },

    // Null when it can start with these photos, or { short }: what's still needed, or null without any photo.
    // Every screen's list of games asks this. A mistake in here must not take the other games away.
    missingPhotos(photos) {
      try {
        if (rules.checkPhotos(photos, year()).ok === true) return null
        if (photos.length === 0) return { short: null }
        const { more, what } = rules.photosNeeded(photos, year())
        if (!Number.isInteger(more) || more < 1) throw new TypeError(`${id}: photosNeeded must say how many more`)
        return { short: { more, what: shortText(what) } }
      } catch {
        return { short: null }
      }
    },

    // `readMs` is how long a first screen (`step: 'ready'`) stays at the least.
    start(state, options, now, random, events, readMs = 0) {
      const game = { kind: id, stage: 'playing', state: null, lastActs: {}, hold: null }
      const result = rules.start({
        seats: seatsOf(state), options, data, used: usedBefore(state, now), kept: state.kept[id] ?? null, now, random, ...photosFor(state),
        ...houseFor(state), ...progressFor(state), ...(hasCamera ? { first: readMs > 0 } : {}),
      })
      const next = apply({ ...state, game }, result, now, events, { fresh: true })
      if (manifest.kind !== 'live' || next.status !== 'playing' || next.game.state.step !== 'ready') return next
      return { ...next, game: { ...next.game, hold: Math.max(0, readMs - (timeLeft(next, now) ?? readMs)) } }
    },

    // Still on the first screen, which OK goes past.
    isReadyScreen: ({ hold }) => hold !== null,

    deadline: withHold,

    advance(state, now, random, events, wentAway) {
      let next = state
      for (const player of wentAway) {
        if (next.status === 'playing') next = seat(next, player, 'away', now, random, events)
      }
      if (wentAway.length > 0) return next
      const due = withHold(state.game)
      if (due === null || now < due) return state
      return apply(state, rules.advance(state.game.state, { seats: seatsOf(state), now, random, ...photosFor(state), ...houseFor(state), ...progressFor(state) }), now, events)
    },

    // Too few phones have been here for so long that it ends with what there is.
    tooFew,

    // The list of family photos changed.
    photos: (state, now, random, events) => (withPhotos
      ? apply(state, rules.photos(state.game.state, { seats: seatsOf(state), now, random, ...photosFor(state) }), now, events)
      : state),

    seat,

    // A live round runs outside the room (games/live/world.mjs) and comes back here once, with its outcome.
    live: manifest.kind !== 'live' ? null : Object.freeze({
      ...Object.fromEntries(LIVE_FUNCTIONS.map(name => [name, rules[name]])),
      note: rules.note ?? null,
      intent: rules.intent ?? null,
      late: rules.late ?? null,
      hasCamera, // Then the world hears the house's camera too.
      tell: rules.tell ?? null,
      world: (state, random) => rules.world(state.game.state, { seats: seatsOf(state), random, ...houseFor(state) }),
    }),
    worldOver: (state, outcome, now, random, events) => apply(state,
      rules.advance(state.game.state, { seats: seatsOf(state), now, random, outcome: plain(outcome, `${id}: outcome`), ...houseFor(state), ...progressFor(state) }),
      now, events, { fresh: true }),
    // In the middle of a round, which goes on: its stage stays.
    worldTold: (state, told, now, random, events) => apply(state,
      rules.told(state.game.state, { seats: seatsOf(state), now, random, told, ...houseFor(state) }), now, events),

    act(state, player, { stage, action: name, fields: given = {} }, now, random, events) {
      const refuse = (status, code) => ({ ok: false, status, code })
      const spec = typeof name === 'string' && Object.hasOwn(rules.actions, name) ? rules.actions[name] : null
      if (spec?.from === 'crown' && player.id !== state.hostId) return refuse(403, 'not-you')

      const key = JSON.stringify([stage, name, given])
      const last = state.game.lastActs[player.id]
      if (last?.key === key) return { ok: true, reply: last.reply, state }

      if (stage !== state.stageNumber) {
        return { ...refuse(409, 'stale-stage'), details: { expectedStage: state.stageNumber, stage: 'playing' } }
      }
      if (!spec) return refuse(400, 'unknown')
      const fields = readFields(spec.fields, given)
      if (!fields) return refuse(400, 'bad-fields')

      const result = rules.act(state.game.state, {
        seats: seatsOf(state),
        player: player.id === HOUSE ? player : seatOf(player, state.hostId),
        action: Object.freeze({ type: name, ...fields }),
        now,
        random,
        ...houseFor(state),
        ...progressFor(state),
      })
      if (isObject(result) && Object.hasOwn(result, 'refuse')) {
        if (!REFUSALS.includes(result.refuse)) throw new TypeError(`${id}: unknown refusal "${result.refuse}"`)
        return refuse(409, result.refuse)
      }
      const next = apply(state, result, now, events)
      const reply = { reply: atMost(result.reply ?? null, MAX_REPLY_BYTES, `${id}: the reply`) }
      if (next.status !== 'playing') return { ok: true, reply, state: next }
      const lastActs = { ...next.game.lastActs, [player.id]: { key, reply } }
      return { ok: true, reply, state: { ...next, game: { ...next.game, lastActs } } }
    },

    // The house's camera went to sleep, woke up, or is another one. The hub never makes one another in a single step.
    ...(hasCamera ? {
      house(state, before, now, random, events) {
        const [was, is] = [houseSeat(before), houseSeat(state.house)]
        const change = was && !is ? 'removed' : was && is && was.away !== is.away ? (is.away ? 'away' : 'back') : null
        if (!change) return state
        const next = apply(state, rules.seat(state.game.state, { seats: seatsOf(state), player: is ?? was, change, now, random, ...houseFor(state), ...progressFor(state) }), now, events)
        if (is || next.status !== 'playing') return next
        const { [HOUSE]: _, ...lastActs } = next.game.lastActs // Nothing said by this one is an answer to the next.
        return { ...next, game: { ...next.game, lastActs } }
      },
      // Its page turns it on and off, and both arms up in front of it go on. Nothing else is for it to choose.
      houseAct(state, command, now, random, events) {
        if (!['camera', 'again'].includes(command.action)) return { ok: false, status: 403, code: 'not-you' }
        return this.act(state, houseSeat(state.house), command, now, random, events)
      },
      housePhone: (state, now) => ({ game: id, title, panel: phonePanel(state, houseSeat(state.house), now) }),
    } : {}),

    // Asking costs nothing: the rules are pure.
    canSkip: (state, now, by = 'crown') => !Object.hasOwn(
      rules.skip(state.game.state, { seats: seatsOf(state), by, now, random: () => 0, ...houseFor(state), ...progressFor(state) }), 'refuse'),
    skip: (state, now, random, by, events) => {
      const result = rules.skip(state.game.state, { seats: seatsOf(state), by, now, random, ...houseFor(state), ...progressFor(state) })
      return apply(state, result, now, events, { fresh: result.window !== false, points: false })
    },

    end,

    tv(state, now) {
      const view = tvPanel(state, now)
      return {
        game: id,
        title,
        stage: 'playing',
        timeLeftMs: timeLeft(state, now),
        ...(this.isReadyScreen(state.game) ? { ready: true } : {}),
        doing: doingNow(manifest, view),
        ...(manifest.look ? { look: true } : {}), // So the TV knows it before it has the game's files.
        panel: view,
      }
    },
    phone(state, player, now) {
      return {
        game: id,
        title,
        stage: 'playing',
        timeLeftMs: timeLeft(state, now),
        little: Boolean(player.little),
        ...(thumb ? { thumb } : {}),
        canSkip: player.id === state.hostId && this.canSkip(state, now),
        panel: phonePanel(state, player, now),
      }
    },
  })
}
