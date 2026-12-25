// Beach Ball: two teams of crabs, one big ball, two goals. Coral has the goal on the left, lagoon the one on the right.
//
// ready -> play, a live round from a kick-off to a goal or the whistle -> play again, or half, the break -> play.
// After the last part: play once more when it's level, where the next goal wins -> end, the final score -> over.
// wait: nobody there, because the phones are locked. The room ends the game after a while.
//
// Everybody keeps their team, so everybody knows where to go. Only when one team has two people fewer does
// somebody change, and never in the middle of a round.

import { computerThumb, newMind, pictureOf } from './computer.mjs'
import { COURT, CRAB, clamp, goalLine, goingIn, inGoal, move, wallAt } from './court.mjs'
import { RIVAL_NAMES, computerPlayers, endAgainst, firstStrength, nextStrength, seeLate } from '../../rivals.mjs'
import { littleOnes, shuffle, whoPlays } from '../../rounds.mjs'

export const STEPS = 30 // in a second
const READY_MS = 7_500
const HALF_MS = 6_000
const END_MS = 6_000
// Seconds the ball is in play. With the counting in, the goals and the breaks the whole game takes about what the setting says.
const TIMES = { two: [38, 38], three: [65, 65], five: [54, 54, 54, 54] }
export const EXTRA = 30 // The next goal wins, for so long.
const SHORT = 3 * STEPS // With less than this left after a goal there's no kick-off any more.
const TEAMS = ['Coral', 'Lagoon']
const GOAL = 10
const LAST_TOUCH = 5
const SAVE = 3
const WIN = 20
const DRAW = 10
const LOSE = 5
const ENOUGH = 1 / 3 // Whoever was there for less of the game than this gets no points for how it ended.

export const actions = {}

// How good the computer is goes along from game to game of an evening, in the room's list of what was used.
const [LITTLE, BIG] = ['little-', 'big-']
function strengthOf(who, used) {
  const last = used.filter(id => id.startsWith(who)).at(-1)
  return last ? Number(last.slice(who.length)) / 100 : firstStrength(who === LITTLE)
}

// So does how well everybody plays, compared with the others: 1 is like most people. Ids of players begin again in a
// new room, so there somebody may start with another one's number. That mixes the teams no worse than chance does.
const OWN = 'own-'
const formOf = (id, used) => {
  const last = used.findLast(one => one.startsWith(`${OWN}${id}-`))
  return last ? Number(last.slice(OWN.length + id.length + 1)) / 100 : undefined
}
const LITTLE_FORM = 0.6 // Until there's a game to go by.
const formNow = ({ form }, id, little) => form[id] ?? (little ? LITTLE_FORM : 1)

export function start({ seats, options, used, now, random }) {
  const state = {
    step: 'ready', parts: TIMES[options.time].map(seconds => seconds * STEPS), part: 0, left: TIMES[options.time][0] * STEPS, extra: false,
    ball: options.ball, rivals: options.rivals, strength: { [BIG]: strengthOf(BIG, used), [LITTLE]: strengthOf(LITTLE, used) },
    form: Object.fromEntries(used.filter(one => one.startsWith(OWN)).map(one => one.split('-')[1]).map(id => [id, formOf(id, used)])),
    teams: {}, moved: [], crabs: [], small: -1, score: [0, 0], atHalf: [0, 0], scorer: null,
    goals: {}, saves: {}, lines: {}, // What each did, for each team: somebody may change over.
    total: {}, // Everybody's points, for the order at the end.
    ran: 0, played: {}, // Steps the ball was in play, and how many of them each was there.
    alone: null, kickOffs: 0, playedAt: null, result: null, dueAt: now + READY_MS,
  }
  return { state: withTeams(state, seats, random) }
}

const other = team => 1 - team
const count = (list, team) => list.filter(one => one === team).length

// Everybody here gets a team and a crab, and the computer's crabs make the teams even where the setting has them.
function withTeams(state, seats, random) {
  const here = whoPlays(seats)
  const little = littleOnes(seats)
  const teams = Object.fromEntries(seats.filter(({ id }) => id in state.teams).map(({ id }) => [id, state.teams[id]]))
  const people = team => count(here.map(id => teams[id]), team)
  const fresh = here.filter(id => !(id in teams))
  if (fresh.length > 0) Object.assign(teams, fairest(state, here, little, teams, fresh, random))
  // Somebody alone plays the way the explaining on the TV shows it: from left to right.
  if (here.length === 1 && state.step === 'ready') teams[here[0]] = 0
  const moved = []
  while (Math.abs(people(0) - people(1)) > 1) {
    const from = people(0) > people(1) ? 0 : 1
    const id = here.findLast(one => teams[one] === from) // Whoever came last.
    teams[id] = other(from)
    moved.push(id)
  }
  const free = [7, 6, 5, 4, 3, 2, 1, 0].filter(slot => !seats.some(({ colorSlot }) => colorSlot === slot))
  const n = computerPlayers({ people: here.length, rivals: state.rivals, free: free.length, room: Math.max(4, here.length + here.length % 2) })
  const crabs = here.map(id => ({ id, key: id, name: null, slot: seats.find(seat => seat.id === id).colorSlot, team: teams[id], little: little.includes(id) }))
  for (let i = 0; i < n; i++) {
    const [a, b] = [0, 1].map(team => count(crabs.map(crab => crab.team), team))
    // Somebody alone gets the first one as a rival.
    const team = a < b ? 0 : b < a ? 1 : 0
    crabs.push({ id: null, key: `computer-${i}`, name: RIVAL_NAMES[i], slot: free[i], team, little: false })
  }
  const [a, b] = [0, 1].map(team => count(crabs.map(crab => crab.team), team))
  return {
    ...state, teams, crabs, moved: state.step === 'ready' ? [] : moved,
    small: a === b || a === 0 || b === 0 ? -1 : a < b ? 0 : 1,
    against: here.some(id => little.includes(id)) ? LITTLE : BIG,
  }
}

// Of all the ways to give these a team: as many people on both sides, then the little ones shared out, then two teams
// that have been about as good this evening. Without an evening so far, that's chance.
const ABOUT = 0.25
function fairest(state, here, little, teams, fresh, random) {
  const ways = []
  for (let n = 0; n < 2 ** fresh.length; n++) {
    const given = Object.fromEntries(fresh.map((id, i) => [id, n >> i & 1]))
    const [many, small, good] = [0, 0, 0].map(() => [0, 0])
    for (const id of here) {
      const team = given[id] ?? teams[id]
      many[team] += 1
      if (little.includes(id)) small[team] += 1
      good[team] += formNow(state, id, little.includes(id))
    }
    const apart = ([a, b]) => Math.abs(a - b)
    ways.push({ given, cost: apart(many) * 1000 + apart(small) * 100 + apart(good) })
  }
  const least = Math.min(...ways.map(({ cost }) => cost))
  return shuffle(ways.filter(({ cost }) => cost <= least + ABOUT), random)[0].given
}

export const deadline = state => state.dueAt

export function advance(state, given) {
  const result = goOn(state, given)
  if (!result.points) return result
  const total = { ...state.total }
  for (const [id, n] of Object.entries(result.points)) total[id] = (total[id] ?? 0) + n
  return { ...result, state: { ...result.state, total } }
}

function goOn(state, { seats, now, random, outcome }) {
  if (state.step === 'ready') return kickOff(state, seats, now, random)
  if (state.step === 'play') return played(state, outcome, seats, now, random)
  if (state.step === 'half') return nextPart(state, seats, now, random)
  return { state: { ...state, step: 'over', dueAt: null }, window: true }
}

function kickOff(state, seats, now, random) {
  const here = whoPlays(seats)
  if (here.length === 0) return { state: { ...state, step: 'wait', dueAt: null }, window: true }
  const next = withTeams({ ...state, step: 'play', playedAt: now, dueAt: null }, seats, random)
  // Who played the whole game alone, or false.
  const alone = here.length === 1 && [null, here[0]].includes(state.alone) ? here[0] : false
  return { state: { ...next, alone, kickOffs: state.kickOffs + 1, result: null }, window: true }
}

const nextPart = (state, seats, now, random) => kickOff({ ...state, part: state.part + 1, left: state.parts[state.part + 1], atHalf: state.score }, seats, now, random)

const sum = list => (list ? list[0] + list[1] : 0)
const add = (list, id, team, n) => (n > 0 ? { ...list, [id]: [0, 1].map(one => (list[id]?.[one] ?? 0) + (one === team ? n : 0)) } : list)

// A kick-off's round is over: a goal, the whistle, or a team without anybody.
function played(state, outcome, seats, now, random) {
  const points = {}
  let { goals, saves, lines, scorer } = state
  const played = { ...state.played }
  const score = [...state.score]
  const people = state.crabs.flatMap(({ id, team }, i) => (id === null ? [] : [{ id, team, i }]))
  if (outcome.goal !== -1) {
    score[outcome.goal] += 1
    for (const { id, team, i } of people) if (team === outcome.goal && outcome.there[i]) points[id] = GOAL
    const by = outcome.by === -1 ? null : state.crabs[outcome.by].key
    if (by !== null) goals = add(goals, by, outcome.goal, 1)
    if (by in points) points[by] += LAST_TOUCH
    scorer = by
  }
  for (const { id, team, i } of people) {
    played[id] = (played[id] ?? 0) + outcome.played[i]
    saves = add(saves, id, team, outcome.saves[i])
    lines = add(lines, id, team, outcome.lines[i])
    if (outcome.saves[i] > 0) points[id] = (points[id] ?? 0) + outcome.saves[i] * SAVE
  }
  const next = { ...state, score, goals, saves, lines, scorer, played, ran: state.ran + outcome.ran, left: outcome.left }
  const over = state.extra ? outcome.goal !== -1 || outcome.left <= 0 : outcome.left < SHORT
  if (!over) return { ...kickOff(next, seats, now, random), points }
  return { ...endPart(next, seats, now, random, points) }
}

function endPart(state, seats, now, random, points, skipped = false) {
  const last = state.extra || state.part === state.parts.length - 1
  if (last && !state.extra && !skipped && state.score[0] === state.score[1]) {
    return { ...kickOff({ ...state, extra: true, left: EXTRA * STEPS }, seats, now, random), points }
  }
  const { strength, used } = stronger(state)
  const next = { ...state, strength, step: last ? 'end' : 'half', dueAt: now + (last ? END_MS : HALF_MS) }
  if (!last) return { state: next, points, window: true, used }
  const [a, b] = state.score
  const won = a === b ? -1 : a > b ? 0 : 1
  const result = {}
  // For whoever was in it for a good part, also when their phone is locked just now.
  if (!skipped) for (const { id } of seats) if (id in state.teams && (state.played[id] ?? 0) > state.ran * ENOUGH) result[id] = won === -1 ? DRAW : state.teams[id] === won ? WIN : LOSE
  if (!skipped) used.push(...formsAfter(state))
  const all = { ...points }
  for (const [id, n] of Object.entries(result)) all[id] = (all[id] ?? 0) + n
  return { state: { ...next, result }, points: all, window: true, used }
}

// How good each was in this game: what they did themselves, next to the others, and how it went for their team. A
// quick thumb that only gets in the way isn't a good one. Half of it is what they did before.
function formsAfter(state) {
  const { crabs, goals, saves, score } = state
  const people = crabs.flatMap(({ id, team, little }) => (id === null ? [] : [{ id, team, little, did: 2 + sum(goals[id]) * 2 + sum(saves[id]) }]))
  if (people.length < 2) return []
  const usual = people.reduce((all, { did }) => all + did, 0) / people.length
  return people.map(({ id, team, little, did }) => {
    const went = (score[team] + 1) / (score[0] + score[1] + 2) * 2
    return `${OWN}${id}-${Math.round((formNow(state, id, little) + did / usual * went) * 50)}`
  })
}

// After each part the computer gets better or worse, but only when it was people against computers.
function stronger(state) {
  const sides = [0, 1].map(team => state.crabs.filter(crab => crab.team === team))
  const mine = sides.findIndex(crabs => crabs.some(({ id }) => id !== null))
  const rivals = sides.findIndex(crabs => crabs.length > 0 && crabs.every(({ id }) => id === null))
  if (mine === -1 || rivals === -1) return { strength: state.strength, used: [] }
  const lead = (state.score[mine] - state.atHalf[mine]) - (state.score[rivals] - state.atHalf[rivals])
  const { against } = state
  const strength = nextStrength(state.strength[against], lead === 0 ? null : lead > 0, against === LITTLE)
  return { strength: { ...state.strength, [against]: strength }, used: [`${against}${Math.round(strength * 100)}`] }
}

export const act = () => ({ refuse: 'unknown' })

// Whoever comes in the middle of a round is in it from the next kick-off.
export function seat(state, { seats, now, random }) {
  if (state.step === 'ready') return { state: withTeams(state, seats, random) }
  if (state.step === 'wait' && whoPlays(seats).length > 0) return kickOff(state, seats, now, random)
  return { state }
}

export function skip(state, { seats, now, random }) {
  if (state.step === 'wait') return { refuse: 'not-now' }
  if (state.step === 'ready') return kickOff(state, seats, now, random)
  if (state.step === 'play') return endPart(state, seats, now, random, {}, true)
  return advance(state, { seats, now, random })
}

export function finished(state, { seats, early }) {
  if (state.step !== 'over' && !early) return null
  const here = seats.map(({ id }) => id).filter(id => id in state.teams)
  if (here.length === 0 || (early && state.score[0] === 0 && state.score[1] === 0)) return early ? null : {}
  const [a, b] = state.score
  const [most, least] = [Math.max(a, b), Math.min(a, b)]
  const alone = state.alone !== false && here.includes(state.alone) ? state.alone : null
  if (alone) {
    const [mine, theirs] = state.teams[alone] === 0 ? [a, b] : [b, a]
    if (mine !== theirs) return endAgainst(alone, mine, theirs)
    return { ...endAgainst(alone, 0, 1), moment: { text: `Level with the computer, ${mine} each!`, ids: [alone] } }
  }
  // The team decides, so everybody in it has the same place, and each of their phones says that they won.
  const placed = placeOf => [...here].sort((x, y) => placeOf(x) - placeOf(y) || (state.total[y] ?? 0) - (state.total[x] ?? 0)).map(id => ({ id, place: placeOf(id) }))
  if (a === b) return { moment: { title: `Level, ${a} to ${b}!`, text: 'Nobody could win it.', ids: here }, standings: placed(() => 1) }
  const won = a > b ? 0 : 1
  const winners = here.filter(id => state.teams[id] === won)
  const goalsFor = id => state.goals[id]?.[won] ?? 0
  const best = Math.max(0, ...winners.map(goalsFor))
  const title = `${TEAMS[won]} team ${early ? 'led!' : 'wins!'}`
  const why = early ? ''
    : winners.length > 1 && most > 2 && best >= most * 0.7 ? `, and one crab made ${best} of them!`
      : most - least === 1 && winners.some(id => state.lines[id]?.[won] > 0) ? ', and saved on the line!' : ''
  return { moment: { title, text: `${most} to ${least}${why}`, ids: winners }, standings: placed(id => (state.teams[id] === won ? 1 : 2)) }
}

const ORDINAL = ['First', 'Second']
function pill({ step, part, parts, extra }) {
  if (step === 'ready') return ''
  if (extra) return 'Next goal wins'
  return parts.length === 2 ? `${ORDINAL[part]} half` : `Part ${part + 1} of ${parts.length}`
}

export const tv = state => ({
  step: state.step,
  crabs: state.crabs.map(({ id, name, slot, team }) => ({ id, name, slot, team })),
  score: state.score,
  small: state.small,
  big: state.ball === 'big',
  extra: state.extra,
  first: state.kickOffs === 1,
  scorer: state.crabs.findIndex(({ key }) => key === state.scorer),
  goals: state.crabs.map(({ key }) => sum(state.goals[key])),
  saves: state.crabs.map(({ key }) => sum(state.saves[key])),
  points: state.result ?? {},
  pill: pill(state),
})

export function phone(state, { player, now }) {
  const me = state.crabs.find(({ id }) => id === player.id)
  if (!me) return null
  const mine = state.crabs.filter(({ team }) => team === me.team).length
  return {
    step: state.step,
    slot: me.slot,
    team: me.team,
    mates: mine - 1,
    moved: state.moved.includes(player.id),
    small: state.small,
    score: state.score,
    goals: sum(state.goals[player.id]),
    saves: sum(state.saves[player.id]),
    points: state.result?.[player.id] ?? null,
    extra: state.extra,
    goMs: state.step === 'play' ? Math.max(0, state.playedAt + WAIT_STEPS * 1000 / STEPS - now) : 0,
    fullMs: FULL_STEPS * 1000 / STEPS,
    pill: pill(state),
  }
}

// --- The live round ---

export const WAIT_STEPS = 3 * STEPS // 3, 2, 1: crabs only turn and hop, so everyone finds their own.
export const GOAL_STEPS = 65 // Time to be happy,
export const WHISTLE_STEPS = 45 // or to see that it's over.
const REMEMBER_STEPS = 31 // `frame` is never asked for changes older than one second.
const FLIGHT_STEPS = 45 // A ball that's going in when the time is up may still go in.

export const BALLS = { normal: 27, big: 36 } // Half as wide
const OPEN = { normal: 76, big: 86 } // How far a goal is open, up and down from its middle.
const ROOM = 4 // More for each crab over four: with many there's always somebody in the way.
const SMALL = 0.82 // The goal of a team with one crab fewer is this much of that.
const WIDEST = 104 // And what it grows to in the extra round.

const WALK = 5.7 // Pixels a step.
const FULL_PUSH = 0.7 // This far out is full speed, as in the other games.
const GRIP = 0.22
const CHARGING = 0.72 // It walks this fast with the button down.

export const FULL_STEPS = STEPS // The button down for this long is a full kick.
const REST_STEPS = 10
const LATE_STEPS = 12 // A kick that finds no ball waits this long for one,
export const REACH = 38 // and the ball is near enough with this much room between.
const LITTLE_REACH = 52
const SOFTEST = 7.5 // Pixels a step,
const LITTLE_SOFTEST = 9 // because a small thumb only taps.
const HARDEST = 18
const HELP = 0.45 // How much of the way from "away from me" to "where I steer" a kick turns,
const HELP_LEAVES = 0.7 // and never less than leaves it this near to that, in radians: a ball just behind goes forward too.
const OVER_STEPS = 20 // Such a ball may go over its own crab. After this at the latest they touch again.
const HOLD = 0.22 // With the button down the ball in front stays a little.

const LITTLE_NEAR = 120 // A slow ball this near rolls to a little player.
const LITTLE_PULL = 0.13
const LITTLE_AIM = 0.6 // So much of a little player's kick goes to the goal by itself.

// Within so many pixels for so many steps with crabs on it, and the ball hops free. The second is for one that is
// held and creeps along a wall.
const STUCK = [{ near: 45, steps: 2.7 * STEPS }, { near: 100, steps: 3.3 * STEPS }]
const TOUCH_LASTS = 6 * STEPS // Whoever touched it before this has nothing to do with a goal.
const EMPTY_STEPS = 3 * STEPS // A team without anybody for this long, and there's a new kick-off with new teams.
const ON_LINE = 95 // This near its own goal a save is one on the line.

export const EVENTS = { hop: 0, kick: 1, touch: 2, wall: 3, post: 4, save: 5, goal: 6, miss: 7, free: 8 }

export function world(state, { random }) {
  if (state.step !== 'play') return null
  const base = OPEN[state.ball] + Math.max(0, state.crabs.length - 4) * ROOM
  const goals = [0, 1].map(team => (state.small === team ? Math.round(base * SMALL) : base))
  const sides = [0, 1].map(team => shuffle(state.crabs.map((_, i) => i).filter(i => state.crabs[i].team === team), random))
  const made = {
    step: 0,
    left: state.left,
    extra: state.extra,
    base: goals,
    goals: [...goals],
    strength: state.strength[state.against],
    ball: { x: COURT.x, y: COURT.y, dx: 0, dy: 0, r: BALLS[state.ball] },
    crabs: state.crabs.map(({ id, team, little }, i) => ({
      id, team, little, ...placeOf(team, sides[team].indexOf(i), sides[team].length),
      dx: 0, dy: 0, faceX: team === 0 ? 1 : -1, faceY: 0, held: false, gone: false,
      charge: 0, kick: 0, wait: 0, rest: 0, over: 0, loose: 0, played: 0, touched: -99, saves: 0, lines: 0, mind: id === null ? newMind() : null,
    })),
    seen: [],
    last: [null, null], // The newest touch of each team: { by, at }
    lastTeam: -1,
    still: STUCK.map(() => ({ x: COURT.x, y: COURT.y, at: 0 })),
    empty: 0,
    knocked: 0, // The newest bounce off a wall that could be heard.
    late: 0,
    ran: 0, // Steps the ball was in play.
    there: [], // Who was there when it ended.
    ended: null, // The step it ended,
    goal: -1, // and the team that scored,
    by: -1, // with whose touch.
    events: [], // [step, event, crab or -1, how hard]
  }
  return made
}

// Everybody is as far from the ball as the others.
function placeOf(team, place, many) {
  const turn = (place - (many - 1) / 2) * Math.min(1, 2.2 / Math.max(1, many - 1))
  const side = team === 0 ? -1 : 1
  return { x: COURT.x + side * Math.cos(turn) * 190, y: COURT.y + Math.sin(turn) * 170 }
}

export function step(world, inputs, random) {
  world.step += 1
  const { crabs, ball, goals } = world
  const waiting = world.step <= WAIT_STEPS
  const playing = !waiting && world.ended === null
  const say = (event, crab = -1, hard = 0) => world.events.push([world.step, event, crab, Math.round(hard)])
  const picture = crabs.some(({ id }) => id === null) ? seeLate(world.seen, pictureOf(world)) : null

  crabs.forEach((crab, i) => {
    const thumb = crab.id !== null ? inputs[crab.id]
      : waiting ? NOBODY : computerThumb(crab.mind, i, picture, world.step, world.strength, random)
    steer(world, crab, i, thumb, waiting, playing, say)
  })
  if (!waiting) {
    const danger = playing ? goingIn(ball, goals) : -1
    const here = crabs.filter(crab => !crab.gone)
    const touches = []
    if (playing) for (const [i, crab] of crabs.entries()) if (!crab.gone && swing(world, crab, i, say)) touches.push(i)
    for (const crab of here) {
      const [x, y] = [ball.x - crab.x, ball.y - crab.y]
      const gone = Math.hypot(x, y) >= ball.r + CRAB && x * (ball.dx - crab.dx) + y * (ball.dy - crab.dy) > 0
      crab.loose = Math.max(0, crab.loose - 1)
      crab.over = gone && crab.loose === 0 ? 0 : Math.max(0, crab.over - 1)
    }
    move(ball, here, goals, {
      touch(n, hard) {
        const crab = here[n]
        const i = crabs.indexOf(crab)
        if (hard > 2.5 && world.step - crab.touched > 6) say(EVENTS.touch, i, hard)
        crab.touched = world.step
        touches.push(i)
      },
      wall(hard, post) {
        if (hard > 1.8 && world.step - world.knocked > 5) say(post ? EVENTS.post : EVENTS.wall, -1, hard)
        if (hard > 1.8) world.knocked = world.step
      },
    })
    if (playing) {
      credit(world, touches, danger, say)
      if (crabs.some(crab => crab.little)) helpLittle(world)
      getFree(world, say, random)
      clock(world, inputs, say)
      if (world.ended !== null) world.there = crabs.map(crab => !crab.gone)
    } else if (world.goal !== -1) {
      ball.dx *= 0.86
      ball.dy *= 0.86
    }
  }
  while (world.events.length > 0 && world.events[0][0] <= world.step - REMEMBER_STEPS) world.events.shift()
  return world
}

const NOBODY = { x: 0, y: 0, held: false, button: false, pressed: false, away: false }

function steer(world, crab, i, thumb, waiting, playing, say) {
  const gone = !thumb || Boolean(thumb.away)
  if (gone) {
    Object.assign(crab, { gone, held: false, charge: 0, kick: 0, dx: 0, dy: 0 })
    return
  }
  if (crab.gone) Object.assign(crab, { gone: false, ...freePlace(world, crab) })
  const far = Math.hypot(thumb.x, thumb.y)
  crab.held = thumb.held && far > 0
  if (crab.held) {
    crab.faceX = thumb.x / far
    crab.faceY = thumb.y / far
  }
  if (waiting) {
    if (thumb.pressed) say(EVENTS.hop, i)
    return
  }
  crab.rest = Math.max(0, crab.rest - 1)
  if (playing && crab.rest === 0 && crab.kick === 0) {
    // A press that's over before the server saw it is the softest kick.
    if (thumb.button || thumb.pressed) crab.charge = Math.min(FULL_STEPS, crab.charge + 1)
    if (!thumb.button && crab.charge > 0) Object.assign(crab, { kick: crab.charge, charge: 0, wait: LATE_STEPS })
  }
  if (!playing) Object.assign(crab, { charge: 0, kick: 0 })
  const speed = crab.held ? Math.min(1, far / FULL_PUSH) * WALK * (crab.charge > 0 ? CHARGING : 1) : 0
  crab.dx += (crab.faceX * speed - crab.dx) * GRIP
  crab.dy += (crab.faceY * speed - crab.dy) * GRIP
}

// Back from a locked phone: just before their own goal, or next to whoever stands there.
function freePlace({ crabs, ball }, crab) {
  const side = crab.team === 0 ? 1 : -1
  for (let i = 0; i < 40; i++) {
    const [x, y] = [goalLine(crab.team) + side * (60 + (i % 4) * 60), COURT.y + Math.ceil(i / 8) * 52 * (i % 2 ? 1 : -1)]
    const free = Math.hypot(ball.x - x, ball.y - y) > ball.r + CRAB + 4 &&
      crabs.every(other => other === crab || other.gone || Math.hypot(other.x - x, other.y - y) > CRAB * 2 + 4)
    if (free && !wallAt(x, y, CRAB)) return { x, y }
  }
  return { x: goalLine(crab.team) + side * 60, y: COURT.y }
}

const turnTo = (from, to) => Math.atan2(Math.sin(to - from), Math.cos(to - from))

// With the button down the ball in front stays near, and letting go sends it off. True when it did.
function swing(world, crab, i, say) {
  const { ball } = world
  const [x, y] = [ball.x - crab.x, ball.y - crab.y]
  const near = Math.hypot(x, y) - ball.r - CRAB < (crab.little ? LITTLE_REACH : REACH)
  if (crab.charge > 0 && near && crab.loose === 0) {
    ball.dx += (crab.dx - ball.dx) * HOLD
    ball.dy += (crab.dy - ball.dy) * HOLD
  }
  if (crab.kick === 0) return false
  if (!near) {
    crab.wait -= 1
    if (crab.wait > 0) return false
    say(EVENTS.miss, i)
    Object.assign(crab, { kick: 0, rest: REST_STEPS })
    return false
  }
  let way = Math.atan2(y, x)
  if (crab.held) {
    const turn = turnTo(way, Math.atan2(crab.faceY, crab.faceX))
    way += Math.sign(turn) * Math.max(Math.abs(turn) * HELP, Math.abs(turn) - HELP_LEAVES)
  }
  if (crab.little) way += turnTo(way, Math.atan2(COURT.y - ball.y, goalLine(other(crab.team)) - ball.x)) * LITTLE_AIM
  const softest = crab.little ? LITTLE_SOFTEST : SOFTEST
  const hard = softest + (HARDEST - softest) * Math.min(1, crab.kick / FULL_STEPS) +
    (Math.cos(way) * x + Math.sin(way) * y < 0 ? Math.hypot(crab.dx, crab.dy) : 0) // From behind it has to get past the crab.
  ball.dx = Math.cos(way) * hard + ball.dx * 0.1
  ball.dy = Math.sin(way) * hard + ball.dy * 0.1
  say(EVENTS.kick, i, hard)
  Object.assign(crab, { kick: 0, rest: REST_STEPS, over: OVER_STEPS })
  return true
}

// Who touched it, and whether that kept it out of their own goal.
function credit(world, touches, danger, say) {
  const { crabs, ball, goals } = world
  for (const i of new Set(touches)) {
    const crab = crabs[i]
    if (danger === crab.team && world.lastTeam === other(crab.team) && goingIn(ball, goals) !== crab.team && inGoal(ball) === -1) {
      crab.saves += 1
      if (Math.abs(ball.x - goalLine(crab.team)) < ON_LINE) crab.lines += 1
      say(EVENTS.save, i)
    }
    world.last[crab.team] = { by: i, at: world.step }
    world.lastTeam = crab.team
  }
}

function helpLittle({ crabs, ball }) {
  if (Math.hypot(ball.dx, ball.dy) > 6) return
  for (const crab of crabs) {
    const [x, y] = [crab.x - ball.x, crab.y - ball.y]
    const far = Math.hypot(x, y)
    if (!crab.little || crab.gone || far > LITTLE_NEAR || far < ball.r + CRAB + 6) continue
    ball.dx += x / far * LITTLE_PULL
    ball.dy += y / far * LITTLE_PULL
  }
}

// Crabs on both sides of it, or one that has it at a wall, and nobody gets it out: it hops off sideways, where there's
// the most room, and those crabs are pushed back a little.
const WAYS = 16
const HOP = 13
const LOOSE_STEPS = 24 // So long nobody near has the ball: it goes over them, and a held button doesn't keep it.
function getFree(world, say, random) {
  const { ball, still, crabs, step } = world
  const held = crabs.some(crab => step - crab.touched < STEPS)
  const here = { x: ball.x, y: ball.y, at: step }
  STUCK.forEach(({ near }, i) => { if (!held || Math.hypot(ball.x - still[i].x, ball.y - still[i].y) > near) still[i] = here })
  if (!STUCK.some(({ steps }, i) => step - still[i].at >= steps)) return
  still.fill(here)
  const others = crabs.filter(crab => !crab.gone).map(crab => ({ crab, x: crab.x - ball.x, y: crab.y - ball.y, far: Math.hypot(crab.x - ball.x, crab.y - ball.y) }))
  const near = others.filter(({ far }) => far < ball.r + CRAB + 30)
  // How good a way is: far from the crabs on it, no wall soon, and few crabs over there. Chance decides between equals.
  let [best, most] = [0, -Infinity]
  const turn = near.length > 0 ? Math.atan2(near[0].y, near[0].x) : 0 // So that straight to the side is one of them.
  for (let n = 0; n < WAYS; n++) {
    const way = turn + n / WAYS * Math.PI * 2
    const [ux, uy] = [Math.cos(way), Math.sin(way)]
    let room = 0
    while (room < 160 && !wallAt(ball.x + ux * (room + 20), ball.y + uy * (room + 20), ball.r)) room += 20
    const beside = Math.min(1, ...near.map(({ x, y }) => Math.abs(turnTo(way, Math.atan2(y, x))) / (Math.PI / 2)))
    const crowd = others.filter(({ x, y, far }) => far < 260 && x * ux + y * uy > far * 0.5).length
    const good = beside * 2 + room / 160 - crowd * 0.15 + random() * 0.05 -
      (goingIn({ ...ball, dx: ux * HOP, dy: uy * HOP }, world.goals) === -1 ? 0 : 5) // It's nobody's goal.
    if (good > most) [best, most] = [way, good]
  }
  ball.dx = Math.cos(best) * HOP
  ball.dy = Math.sin(best) * HOP
  for (const { crab, x, y, far } of near) {
    crab.dx = x / (far || 1) * 9
    crab.dy = y / (far || 1) * 9
    crab.over = crab.loose = LOOSE_STEPS
  }
  say(EVENTS.free)
}

function clock(world, inputs, say) {
  const { ball, crabs, goals, last, step } = world
  world.left = Math.max(0, world.left - 1)
  world.ran += 1
  for (const crab of crabs) if (!crab.gone) crab.played += 1
  if (world.extra) {
    const part = clamp(1 - world.left / (EXTRA * STEPS), 0, 1)
    world.goals = world.base.map(open => Math.round(open + (WIDEST - open) * part))
  }
  const into = inGoal(ball)
  if (into !== -1) {
    world.goal = other(into)
    const touch = last[world.goal]
    world.by = touch && step - touch.at <= TOUCH_LASTS ? touch.by : -1
    world.ended = step
    say(EVENTS.goal, world.by, world.goal)
    return
  }
  const flying = world.left === 0 && world.late < FLIGHT_STEPS && goingIn(ball, goals) !== -1
  if (flying) world.late += 1
  else if (world.left === 0) world.ended = step
  world.empty = [0, 1].some(team => !crabs.some(crab => crab.team === team && !crab.gone)) || !crabs.some(crab => crab.id !== null && !crab.gone)
    ? world.empty + 1 : 0
  if (world.empty > EMPTY_STEPS) world.ended ??= step
}

export const STATES = { gone: 1 }

// [[what's on: 0 wait, 1 play, 2 the end, its seconds left, how far each goal is open], [the ball's x and y],
//  [x, y, way, state, for each crab], [event, crab or -1, how hard, for each new one], [the team that scored, or -1, whose touch]]
// A crab's way is 0 to 35, or -1 without a thumb. Its state is 1 when it's gone, and 2 times how full its kick is, 0 to 10.
export function frame(world, since) {
  const { step, left, ended, ball, goals, crabs, events, goal, by } = world
  const clock = step < WAIT_STEPS ? [0, Math.ceil((WAIT_STEPS - step) / STEPS)] : [ended === null ? 1 : 2, Math.ceil(left / STEPS)]
  return [
    [...clock, ...goals],
    [Math.round(ball.x * 10) / 10, Math.round(ball.y * 10) / 10],
    crabs.flatMap(crab => [
      Math.round(crab.x), Math.round(crab.y),
      crab.held ? (Math.round(Math.atan2(crab.faceY, crab.faceX) / Math.PI * 18) + 36) % 36 : -1,
      (crab.gone ? STATES.gone : 0) + Math.ceil(crab.charge / FULL_STEPS * 10) * 2,
    ]),
    events.filter(([at]) => at > since).flatMap(([, ...event]) => event),
    [goal, by],
  ]
}

export const scene = ({ ball, left }) => ({ r: ball.r, left: Math.ceil(left / STEPS) })

export function over({ step, ended, goal, by, left, ran, there, crabs }) {
  if (ended === null || step < ended + (goal === -1 ? WHISTLE_STEPS : GOAL_STEPS)) return null
  return { goal, by, left, ran, there, played: crabs.map(crab => crab.played), saves: crabs.map(crab => crab.saves), lines: crabs.map(crab => crab.lines) }
}
