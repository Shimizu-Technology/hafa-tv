// Who is in the room. A person isn't a phone: somebody can play in front of the camera without one, and a phone can
// belong to nobody. So the room has three lists, and each of them means one thing:
//
//   players   whoever plays and has a phone. The games on the phones know these and nobody else
//   noPhone   whoever is in without one: a person of the house (`person`: h0 to h11) or a guest (g0 to g7)
//   remotes   the phones that are nobody's: they choose, start and stop, and play nothing
//
// A seat in `players` and `noPhone` is the same thing and keeps its id, colour and points when its phone comes or goes.
// In front of the camera everybody counts (everyone()).
//
// A place like h1 or g0 is somebody else's as soon as it's free. So each seat also says `who`: the same for somebody of the
// house as long as they're on the list, whatever they're called, and a new one for every guest. `known` keeps them by place.
//
// `people` is the list of the house (people.mjs), which the server tells the room. Pure, like room.mjs.

import { GUESTS, PEOPLE } from './people.mjs'
import { afterStart, shownOptions } from './settings.mjs'
import { howToPictures } from './shelf.mjs'
import { firstTime } from './turns.mjs'

export const MAX_SEATS = 8
export const MAX_REMOTES = 8

export const everyone = ({ players, noPhone }) =>
  (noPhone.length === 0 ? players : [...players, ...noPhone].sort((a, b) => a.joinedOrder - b.joinedOrder))
export const phonesOf = ({ players, remotes }) => (remotes.length === 0 ? players : [...players, ...remotes])
export const phoneWith = (state, tokenHash) => phonesOf(state).find(phone => phone.tokenHash === tokenHash)
export const isRemote = phone => phone?.remote === true
// The names of the house only count once somebody of them, or a guest, is in. Until then everything is as it was: every
// phone is a player, and nobody asks who stands in front of the TV.
export const hasPeople = state => everyone(state).some(({ person }) => person)
export const whoIsIn = state => everyone(state).flatMap(({ person }) => person ?? [])

// The lists with this phone changed, wherever it is.
export function withPhone({ players, remotes }, id, change) {
  const to = list => list.map(one => (one.id === id ? { ...one, ...change } : one))
  return remotes.some(one => one.id === id) ? { remotes: to(remotes) } : { players: to(players) }
}

const PHONE = ['tokenHash', 'runs', 'connected', 'away', 'disconnectedAt', 'awayAt', 'connectionId']
const phonePart = from => Object.fromEntries(PHONE.map(key => [key, from[key]]))
const NO_PHONE = Object.freeze({ tokenHash: null, runs: false, connected: true, away: false, disconnectedAt: null, awayAt: null, connectionId: null })

const inOrder = list => [...list].sort((a, b) => a.joinedOrder - b.joinedOrder)
const crownTo = (state, from, to) => ({
  hostId: state.hostId === from ? to : state.hostId,
  lent: state.lent.map(id => (id === from ? to : id)),
})

export function newRemote(state, phone) {
  const seq = state.nextRemoteSeq
  return {
    state: { ...state, nextRemoteSeq: seq + 1 },
    remote: {
      id: `r${seq}`, remote: true, avatar: null, colorSlot: null, name: null, little: false, score: 0, joinedOrder: state.nextPlayerSeq,
      ...phonePart(phone),
    },
  }
}

// Ones that went away make room for the next. Never the phone that chooses, and none that's in the game as its camera or
// its thumb: those are three at the most.
function roomForOne({ remotes, hostId, game }) {
  if (remotes.length < MAX_REMOTES) return remotes
  const free = remotes.filter(({ id }) => ![hostId, game?.state?.camera, game?.state?.thumb].includes(id))
  const out = free.find(({ connected }) => !connected) ?? free[0]
  return remotes.filter(one => one !== out)
}

export function addRemote(before, phone) {
  const { state, remote } = newRemote(before, phone)
  return { state: { ...state, remotes: [...roomForOne(state), remote] }, remote }
}

const freeSlot = (state, wanted) => {
  const taken = everyone(state).map(({ colorSlot }) => colorSlot)
  if (wanted !== undefined && !taken.includes(wanted)) return wanted
  return Array.from({ length: MAX_SEATS }, (_, i) => i).find(slot => !taken.includes(slot))
}

const sidesKey = ({ options }) => options.find(({ key }) => key === 'people')

// Side by side as soon as there are two, in every game that can. Whoever wants it otherwise changes it, and that holds
// until there's one again.
function sidesFor(before, state) {
  const [was, is] = [before, state].map(one => everyone(one).length > 1)
  return was === is || !hasPeople(state) ? state : { ...state, settings: sideBySide(state, is) }
}

export function sideBySide({ settings, games }, isOn) {
  const options = { ...settings.options }
  for (const game of games.values()) {
    if (sidesKey(game)) options[game.id] = { ...options[game.id], people: isOn ? 'two' : 'one' }
  }
  return { ...settings, options }
}

const refuse = code => ({ ok: false, code })
const done = (before, state, more = {}) => ({ ok: true, state: sidesFor(before, state), ...more })

// A person of the house, or a guest, is in. Twice is once.
export function comeIn(state, place) {
  if (everyone(state).some(({ person }) => person === place)) return { ok: true, state }
  const known = state.people.find(({ person }) => person === place)
  if (!known && !GUESTS.includes(place)) return refuse('unknown-person')
  if (everyone(state).length >= MAX_SEATS) return refuse('room-full')
  const taken = everyone(state).map(({ avatar }) => avatar)
  const isFree = avatar => !taken.includes(avatar)
  // A guest isn't the animal of somebody who lives here, as long as there's another.
  const others = state.people.map(({ avatar }) => avatar)
  const anyFree = state.avatars.find(avatar => isFree(avatar) && !others.includes(avatar)) ?? state.avatars.find(isFree)
  const seq = state.nextPlayerSeq
  const id = `p${seq}` // No seat ever has it again, so the first one somebody has says who they are.
  const who = (known && state.known[place]) ?? id
  const seat = {
    id, person: place, who, ...NO_PHONE,
    avatar: known && isFree(known.avatar) ? known.avatar : anyFree,
    colorSlot: freeSlot(state, known?.colorSlot),
    name: known?.name ?? null,
    little: known?.little ?? false,
    score: 0,
    joinedOrder: seq,
  }
  return done(state, { ...state, noPhone: [...state.noPhone, seat], nextPlayerSeq: seq + 1, ...(known ? { known: { ...state.known, [place]: who } } : {}) }, { came: seat })
}

export function guestIn(state) {
  const place = GUESTS.find(id => !everyone(state).some(({ person }) => person === id))
  return place ? comeIn(state, place) : refuse('room-full')
}

// They're out. If they had a phone, that's nobody's now, and still chooses if it did.
export function goOut(state, place) {
  const seat = everyone(state).find(({ person }) => person === place)
  if (!seat) return { ok: true, state }
  return { ...letGo(state, seat, false), went: seat }
}

// A phone stops being somebody's. `stays`: they play on without it.
function letGo(before, seat, stays) {
  const without = {
    ...before,
    players: before.players.filter(({ id }) => id !== seat.id),
    noPhone: before.noPhone.filter(({ id }) => id !== seat.id),
  }
  const next = stays ? { ...without, noPhone: [...without.noPhone, { ...seat, ...NO_PHONE }] } : without
  if (seat.tokenHash === null) return done(before, next)
  const { state, remote } = addRemote(next, seat)
  return done(before, { ...state, ...crownTo(state, seat.id, remote.id) }, { phone: remote })
}

// This phone is that person's from now on, a new guest's, or nobody's (null).
export function phoneIs(state, phone, place) {
  const had = isRemote(phone) ? null : phone
  if (place === null) return had ? { ...letGo(state, had, Boolean(had.person)), ...(had.person ? {} : { went: had }) } : { ok: true, state, phone }
  if (had?.person === place) return { ok: true, state, phone }
  const guest = place === 'guest'
  const owner = guest ? null : everyone(state).find(({ person }) => person === place)
  if (owner?.tokenHash && owner.connected) return refuse('person-taken')

  // Whatever it was before, it's nobody's first. So is the phone that person had.
  let next = { ok: true, state, phone }
  let went
  if (had) {
    next = letGo(state, had, Boolean(had.person))
    if (!had.person) went = had
  }
  if (owner?.tokenHash) next = { ...next, state: letGo(next.state, owner, true).state }
  const came = guest ? guestIn(next.state) : comeIn(next.state, place)
  if (!came.ok) return came
  const seat = came.came ?? everyone(came.state).find(({ person }) => person === place)
  const mine = { ...seat, ...phonePart(next.phone) }
  const attached = {
    ...came.state,
    ...crownTo(came.state, next.phone.id, seat.id),
    players: inOrder([...came.state.players, mine]),
    noPhone: came.state.noPhone.filter(({ id }) => id !== seat.id),
    remotes: came.state.remotes.filter(({ id }) => id !== next.phone.id),
  }
  return done(state, attached, { phone: mine, ...(came.came ? { came: mine } : {}), ...(went ? { went } : {}) })
}

// The list of the house changed: whoever is in hears their new name, and who isn't on it any more is out.
export function tellPeople(before, people) {
  const isListed = ([place]) => people.some(({ person }) => person === place)
  let state = { ...before, people, known: Object.fromEntries(Object.entries(before.known).filter(isListed)) }
  const went = []
  for (const seat of everyone(before)) {
    if (!seat.person || GUESTS.includes(seat.person)) continue
    const now = people.find(({ person }) => person === seat.person)
    if (!now) {
      state = goOut(state, seat.person).state
      went.push(seat)
      continue
    }
    const change = one => (one.id === seat.id ? { ...one, name: now.name, little: now.little } : one)
    state = { ...state, players: state.players.map(change), noPhone: state.noPhone.map(change) }
  }
  return { ok: true, state, went }
}

// ---- The order, and the screen before a game

// Whoever began last time isn't first again, as soon as there are more than can stand there at once.
export function inTurn(state, sides) {
  const all = everyone(state)
  if (!hasPeople(state) || all.length <= sides) return all
  const from = state.beganWith % all.length
  return [...all.slice(from), ...all.slice(0, from)]
}

export const sidesOf = (state, game) => (state.settings.options[game.id].people === 'two' ? 2 : 1)

// How many a game has a place for. In bowling six have a lane each, and whoever comes after them watches this one.
const placesIn = ({ plays }) => (plays?.how === 'turns' ? plays.most : MAX_SEATS)
// So many further begins the next one, and whoever watched is the first in it.
export const goOnBy = (state, game) => (everyone(state).length > placesIn(game) ? placesIn(game) : sidesOf(state, game))

// Nobody's level is left for somebody who isn't that far.
export const withinReach = state => [...state.games.values()].filter(game => game.reached)
  .reduce((all, game) => { const settings = afterStart(all.games, all.settings, game.id, game.reached(all)); return settings === all.settings ? all : { ...all, settings } }, state)
export const optionsNow = state => shownOptions(state.games, state.settings, state.games.get(state.settings.chosen).reached?.(state))

// Nobody reads a list of settings before a game: two things to choose at most, and who plays side by side comes first.
// The rest stays in the settings. How many bowl is who's in, once people are.
const BOWLERS = ['bowlers', 'party']
const LAST = ['time', 'rivals']
function choicesOf(state, sides) {
  const keys = optionsNow(state).map(({ key }) => key)
    .filter(key => (key === 'people' ? sides : !(hasPeople(state) && BOWLERS.includes(key))))
  const later = key => (key === 'people' ? -1 : LAST.includes(key) ? 1 : 0)
  return [...keys].sort((a, b) => later(a) - later(b)).slice(0, 2)
}

// What everybody needs to know before the chosen game begins, and nothing about how it's drawn.
export function beforeOf(state, icon) {
  if (!state.before) return {}
  const game = state.games.get(state.settings.chosen)
  const inFront = Boolean(game.inFront)
  const sides = sidesOf(state, game)
  const order = inFront && hasPeople(state) ? inTurn(state, sides).map(({ id }) => id) : []
  const most = placesIn(game)
  // Where nobody says who plays, it's whoever stands there.
  const canShare = inFront && Boolean(sidesKey(game)) && (state.people.length === 0 && !hasPeople(state) ? true : order.length > 1)
  return {
    before: {
      game: game.id,
      title: game.title,
      goal: game.goal,
      icon,
      // Without one of its own a game shows a thumb on a phone, and nobody has a phone in front of the camera.
      pictures: inFront && !game.manifest.howTo ? [{ src: icon, size: 92, x: 50, y: 50, move: 'still' }] : howToPictures(game.manifest ?? game),
      choices: choicesOf(state, canShare),
      camera: inFront,
      turns: firstTime(order.slice(0, most), sides),
      ...(order.length > most ? { most, watch: order.slice(most) } : {}),
      ...(canShare ? { sides } : {}),
      ...(inFront ? {} : { noPhone: state.noPhone.map(({ id }) => id) }),
    },
  }
}

// ---- Tonight's medals

// Who of the house has won the game that's just over. It takes two with a place, and somebody who did better than another.
export function winnersOf(standings, seats) {
  const placed = standings.filter(({ place }) => place)
  const first = placed.filter(({ place, score }) => place === 1 && score > 0)
  if (first.length === 0 || first.length === placed.length) return []
  return first.map(({ id }) => seats.find(seat => seat.id === id)?.person).filter(person => PEOPLE.includes(person))
}

// For the TV's results: whoever has won tonight, most of all first. Nobody is last in it, because nobody without one is there.
export const medalsOf = ({ people, medals }) => people.filter(({ person }) => medals?.[person] > 0)
  .map(({ person, name, avatar, colorSlot }) => ({ person, name, avatar, colorSlot, won: medals[person] }))
  .sort((a, b) => b.won - a.won)

// The people of the house for every screen in it, and which of them played last time. Only with somebody on the list, or
// a guest who's in: a house that never used it sees nothing new.
export const peopleView = ({ people, lastPlayed }) => (people.length === 0 ? {} : {
  people: people.map(one => ({ ...one, ...(lastPlayed.includes(one.person) ? { last: true } : {}) })),
})
