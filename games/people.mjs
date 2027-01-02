// The people of the house: a name, an animal, a colour, and little or not. Kept here like the house's camera, so nobody
// types a name twice. They're for the screens in the house alone: no name of theirs is in a log, in an answer to somebody
// far away, or in what reports itself (`report` only ever gets a fixed word).
//
// Each has a place, `h0` to `h11`. The TV may only sign what's on a fixed list (screen.mjs), and the places are on it.
//
// Who is in tonight is here too, because a room closes whenever the TV goes back to the photos and the evening goes on.
// After EVENING_MS without a change nobody is in any more: whoever played last is then offered first, and not put in.
// A guest is a place as well, `g0` to `g7`, and nothing else is kept of them.
//
// How far everybody is in a game with levels is here too, as numbers alone (`progress`, by their place, and the house's own
// where nobody said who plays). It goes with the person.
//
// And which games this house plays, so that they come first on every list (`againOf` in shelf.mjs).

import { chmodSync, constants, linkSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { DEFAULT_AVATARS, validateName } from './packs.mjs'
import { playedOnce } from './shelf.mjs'

export const MAX_PEOPLE = 12
export const MAX_GUESTS = 8
export const COLORS = 8
export const EVENING_MS = 4 * 60 * 60_000
export const PEOPLE = Object.freeze(Array.from({ length: MAX_PEOPLE }, (_, i) => `h${i}`))
export const GUESTS = Object.freeze(Array.from({ length: MAX_GUESTS }, (_, i) => `g${i}`))

const FILE = 'people.json'
const MOST_BYTES = 16 * 1024
const isPlace = id => PEOPLE.includes(id) || GUESTS.includes(id)
const isSlot = n => Number.isInteger(n) && n >= 0 && n < COLORS

// Exactly these fields, whoever wrote them down, or null.
function personFrom({ person, name, avatar, colorSlot, little } = {}) {
  const given = validateName(name)
  const isRight = PEOPLE.includes(person) && given.ok && given.name !== null && DEFAULT_AVATARS.includes(avatar) &&
    isSlot(colorSlot) && typeof little === 'boolean'
  return isRight ? Object.freeze({ person, name: given.name, avatar, colorSlot, little }) : null
}

const MOST_KEPT = 9
const GAME = /^[a-z0-9-]{1,32}$/
const MOST_GAMES = 64
const latest = played => Object.fromEntries(Object.entries(played).sort(([, [, a]], [, [, b]]) => b - a).slice(0, MOST_GAMES))

// What a game may say about how far somebody is: { level: 4, best: [3200, 2100] } or one such thing for each of a few names.
const isWhole = n => Number.isSafeInteger(n) && n >= 0
const isNumbers = (value, deep = 1) => value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length <= 4 &&
  Object.entries(value).every(([key, one]) => /^[a-z]{1,12}$/.test(key) &&
    (isWhole(one) || (Array.isArray(one) && one.length <= 20 && one.every(isWhole)) || (deep > 0 && isNumbers(one, deep - 1))))
export const isProgress = value => isNumbers(value) && JSON.stringify(value).length <= 400
const HOUSE = 'house' // Whoever plays where nobody said who.
const progressFrom = (given, people) => Object.fromEntries(Object.entries(given ?? {})
  .filter(([who]) => who === HOUSE || people.some(({ person }) => person === who))
  .map(([who, games]) => [who, Object.fromEntries(Object.entries(games ?? {}).filter(([id, value]) => GAME.test(id) && isProgress(value)).slice(0, 4))]))

const EMPTY = { people: [], tonight: { at: 0, in: [], won: {} }, last: [], medals: true, played: {}, progress: {} }

// Without a folder they last as long as the server does.
export function createPeopleFile(dir, report = () => {}) {
  if (typeof dir !== 'string' || !isAbsolute(dir)) return { read: () => EMPTY, write: () => true }
  const path = join(dir, FILE)
  let isLocked = false
  // What can't be read may be from a newer version, and is the only list this house has. It stays beside under another
  // name, which nothing here ever writes to. Without a place for it nothing is written at all.
  function keepBeside() {
    for (let n = 1; n <= MOST_KEPT; n++) {
      try {
        linkSync(path, join(dir, `people.kept-${n}.json`)) // Never over one that's there.
        rmSync(path)
        return report('gamesPeopleFileKept')
      } catch (error) {
        if (error?.code !== 'EEXIST') break
      }
    }
    isLocked = true
    report('gamesPeopleFileFailed')
  }
  return {
    read() {
      try {
        const bytes = readFileSync(path, { flag: constants.O_RDONLY | constants.O_NOFOLLOW })
        const { v, people, tonight, last, medals, played, progress } = bytes.length > MOST_BYTES ? {} : JSON.parse(bytes.toString('utf8'))
        const read = people?.map(personFrom)
        const isRight = v === 1 && read.every(Boolean) && new Set(read.map(({ person }) => person)).size === read.length &&
          Number.isFinite(tonight.at) && [...tonight.in, ...last].every(isPlace)
        if (!isRight) throw new Error('not people')
        const won = Object.entries(tonight.won ?? {}).filter(([person, count]) => PEOPLE.includes(person) && Number.isInteger(count) && count > 0)
        const isCount = n => Number.isSafeInteger(n) && n > 0
        const games = Object.entries(played ?? {}).filter(([id, often]) => GAME.test(id) && Array.isArray(often) && often.length === 2 && often.every(isCount))
        return {
          people: read, tonight: { at: tonight.at, in: tonight.in, won: Object.fromEntries(won) }, last, medals: medals !== false,
          played: latest(Object.fromEntries(games)),
          progress: progressFrom(progress, read),
        }
      } catch (error) {
        if (error?.code !== 'ENOENT') keepBeside()
        return EMPTY
      }
    },
    write(all) {
      if (isLocked) return false
      const next = `${path}.new`
      try {
        writeFileSync(next, JSON.stringify({ v: 1, ...all }), { mode: 0o600 })
        chmodSync(next, 0o600)
        renameSync(next, path)
        return true
      } catch {
        report('gamesPeopleFileFailed')
        try { rmSync(next, { force: true }) } catch { /* It was never there. */ }
        return false
      }
    },
  }
}

// `now` is the calendar's clock and not the room's: an evening goes on over a restart.
export function createPeople({ file = createPeopleFile(null), now = Date.now } = {}) {
  let all = file.read()
  const keep = next => {
    all = { ...all, ...next }
    return file.write(all)
  }
  const refuse = code => ({ ok: false, code })
  function isEvening() {
    const ago = now() - all.tonight.at
    return ago >= 0 && ago < EVENING_MS
  }
  const wonTonight = () => (isEvening() ? { ...all.tonight.won } : {})
  // A change that couldn't be written down isn't one: after a restart it would be gone without a word.
  function keepPeople(people, more = {}) {
    const before = all
    if (keep({ people, ...more })) return { ok: true }
    all = before
    return refuse('not-saved')
  }
  const firstFree = (from, key) => from.find(one => !all.people.some(person => person[key] === one)) ?? from[0]

  return {
    list: () => all.people,
    // Whoever played last time, for a page that offers them first.
    last: () => all.last,
    tonight() {
      const { in: places } = all.tonight
      return isEvening() ? places.filter(id => GUESTS.includes(id) || all.people.some(({ person }) => person === id)) : []
    },
    // The room says who's in now, and whether a game has just begun with them.
    sat(places, played) {
      keep({
        tonight: { at: now(), in: places.filter(isPlace), won: wonTonight() },
        ...(played ? { last: places.filter(id => PEOPLE.includes(id)) } : {}),
      })
    },

    // What this house plays, as in shelf.mjs, and that a game has just begun.
    played: () => all.played,
    plays(game) { keep({ played: latest(playedOnce(all.played, game)) }) },

    // How far everybody is, { h0: { lantern: {…} }, house: {…} }, and what a game has just said about some of them.
    progress: () => all.progress,
    cameTo(game, changes) {
      const next = { ...all.progress }
      for (const [who, value] of Object.entries(changes)) next[who] = { ...next[who], [game]: value }
      keep({ progress: progressFrom(next, all.people) })
    },

    // How many games everybody has won tonight, { h0: 2 }, and null for a house that doesn't count.
    medals: () => (all.medals ? wonTonight() : null),
    won(people) {
      const won = wonTonight()
      for (const person of people) won[person] = (won[person] ?? 0) + 1
      keep({ tonight: { ...all.tonight, at: now(), won } })
    },
    // Switched off and on again it begins with nothing.
    countMedals(on) {
      const before = all
      if (keep({ medals: on, tonight: { ...all.tonight, won: {} } })) return { ok: true }
      all = before
      return refuse('not-saved')
    },

    add({ name, avatar, little = false }) {
      const person = PEOPLE.find(id => !all.people.some(other => other.person === id))
      if (!person) return refuse('house-full')
      const given = personFrom({
        person, name, little,
        avatar: avatar ?? firstFree(DEFAULT_AVATARS, 'avatar'),
        colorSlot: firstFree(Array.from({ length: COLORS }, (_, i) => i), 'colorSlot'),
      })
      if (!given) return refuse('bad-person')
      if (all.people.some(other => other.name === given.name)) return refuse('name-taken')
      const kept = keepPeople([...all.people, given])
      return kept.ok ? { ok: true, person } : kept
    },
    change(person, { name, avatar, little }) {
      const before = all.people.find(one => one.person === person)
      if (!before) return refuse('unknown-person')
      const next = personFrom({ ...before, name: name ?? before.name, avatar: avatar ?? before.avatar, little: little ?? before.little })
      if (!next) return refuse('bad-person')
      if (all.people.some(other => other.person !== person && other.name === next.name)) return refuse('name-taken')
      return keepPeople(all.people.map(one => (one.person === person ? next : one)))
    },
    remove(person) {
      if (!all.people.some(one => one.person === person)) return refuse('unknown-person')
      const { [person]: _, ...progress } = all.progress
      return keepPeople(all.people.filter(one => one.person !== person), {
        progress,
        last: all.last.filter(id => id !== person),
        tonight: { ...all.tonight, in: all.tonight.in.filter(id => id !== person), won: Object.fromEntries(Object.entries(all.tonight.won).filter(([id]) => id !== person)) },
      })
    },
  }
}
