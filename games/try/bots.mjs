// The people who play: how fast and how well, and where a game's own way of playing comes from.
// README.md in this folder says how to write that part.

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { MODULES_DIR, SAMPLES_DIR } from '../modules.mjs'

const OWN_BOTS = fileURLToPath(new URL('./bots', import.meta.url))

// `react`: from seeing a button to touching it. `think`: from a new question to knowing what to do.
// `right`: how often they know the answer. `wander`: every so often they put the phone down for a while.
export const TYPES = Object.freeze({
  normal: { react: [200, 400], think: [600, 2_500], right: 0.75 },
  good: { react: [200, 280], think: [300, 1_000], right: 0.97 },
  slow: { react: [300, 400], think: [5_000, 14_000], right: 0.6 },
  wanders: { react: [200, 400], think: [800, 3_000], right: 0.7, wander: { every: [12_000, 40_000], away: [8_000, 30_000] } },
  little: { react: [300, 400], think: [1_500, 5_000], right: 0.5, little: true },
})

// Who sits where: one of each, then more ordinary people.
export const CAST = Object.freeze(['normal', 'good', 'slow', 'wanders', 'little', 'normal', 'normal', 'normal'])

// A game's own pace is for a normal person. The others take this many times as long.
const TEMPO = { normal: 1, good: 0.7, slow: 1.5, wanders: 1, little: 1.3 }

export const between = (random, [low, high]) => low + random() * (high - low)

export function makePerson(typeName, random) {
  const type = TYPES[typeName]
  const chance = share => random() < share
  let leavesAt = type.wander ? between(random, type.wander.every) : Infinity
  let backAt = 0
  return {
    typeName,
    ...type,
    chance,
    pick: n => Math.floor(random() * n),
    knows: () => chance(type.right),
    thinkMs: () => between(random, type.think),
    reactMs: () => between(random, type.react),
    // `step` is what the phone shows now, by its name in the game. Without a pace of the game's own: thinkMs().
    paceMs: (pace, step) => (Object.hasOwn(pace ?? {}, step)
      ? between(random, pace[step]) * 1_000 * TEMPO[typeName]
      : between(random, type.think)),
    // Is this person looking at the phone at this moment?
    looking(now) {
      if (now >= leavesAt) {
        backAt = now + between(random, type.wander.away)
        leavesAt = backAt + between(random, type.wander.every)
      }
      return now >= backAt
    },
  }
}

// The name of what's on a screen: for the pictures, and for the game's own pace.
export const stepOf = (bot, panel) => String(bot.look?.(panel) ?? panel.step ?? panel.stage ?? 'playing')

function checkPace(pace, file) {
  for (const [step, range] of Object.entries(pace ?? {})) {
    const ok = Array.isArray(range) && range.length === 2 && range.every(n => Number.isFinite(n) && n >= 0) && range[0] <= range[1]
    if (!ok) throw new Error(`${file}: the pace of "${step}" must be [shortest, longest] in seconds`)
  }
}

// A game's bot: bot.test.mjs in the game's folder, or one of this folder's for the older games and the
// sample. Without one, people tap whatever they can.
export async function loadBot(gameId) {
  const places = [
    join(MODULES_DIR, gameId, 'bot.test.mjs'),
    join(SAMPLES_DIR, gameId, 'bot.test.mjs'),
    join(OWN_BOTS, `${gameId}.mjs`),
  ]
  const file = places.find(existsSync)
  if (!file) return { found: false, secrets: null }
  const { default: bot } = await import(pathToFileURL(file).href)
  if (typeof bot?.steer !== 'function' && !(typeof bot?.choose === 'function' && typeof bot.press === 'function')) {
    throw new Error(`${file} needs choose() and press(), or steer() for a live game`)
  }
  checkPace(bot.pace, file)
  return { found: true, ...bot }
}

// What to do when nobody wrote a bot: any action the rules know, with any fields they accept.
export function anyAction(actions, person, isCrown = false) {
  const names = Object.keys(actions).filter(name => actions[name].from === 'any' || (actions[name].from === 'crown' && isCrown) || person.chance(0.05))
  if (names.length === 0) return null
  const name = names[person.pick(names.length)]
  const fields = Object.fromEntries(Object.entries(actions[name].fields).map(([key, { min, max, words, letters }]) => [
    key, letters ? `word ${person.pick(99)}`.slice(0, letters) : words ? words[person.pick(words.length)] : min + person.pick(max - min + 1),
  ]))
  return [name, fields]
}
