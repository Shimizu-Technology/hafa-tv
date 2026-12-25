// The 22 distinct five-second challenges of Quick Hands.
// Every challenge is playable without reading, uses shapes/pictures rather than colour alone,
// has multiple variants so rounds feel fresh, gives a simpler variant to little players
// from the same challenge, and never leaks the answer on the TV.

import { shuffle } from '../../rounds.mjs'

const pick = (list, random) => list[Math.floor(random() * list.length)]
const randInt = (min, max, random) => min + Math.floor(random() * (max - min + 1))

// Shared pools of crisp icons from games/art/ (no text, clear silhouettes).
const SEA_ART = ['crab', 'turtle', 'fish', 'starfish', 'octopus', 'jellyfish', 'shark', 'boat']
const FRUIT_ART = ['coconut', 'mango', 'pineapple', 'banana', 'watermelon', 'grapes', 'lemon']
const ANIMAL_ART = ['cat', 'dog', 'frog', 'duck', 'bunny', 'monkey', 'penguin', 'pig']
const ISLAND_ART = ['crab', 'turtle', 'coconut', 'starfish', 'pineapple', 'fish', 'boat', 'umbrella', 'sun-hat', 'banana', 'star', 'flower']

// All 22 distinct challenge definitions. Every `build(random)` returns `{ tv, normal, little }`.
// Rival calibration (`weakChance`/`strongChance` per rival, `weakShare`/`strongShare` of limit)
// is tuned so a Little player (~75% @ 4.5 s) wins 40-55% alone, a slow adult >= 30%,
// an average adult ~50%, and a strong adult clearly beats the computer.
export const CHALLENGES = Object.freeze([
  // 1. Tap the only crab among shells (or one odd creature among identical distractors)
  {
    id: 'odd-one',
    shout: 'Find it!',
    minMs: 150,
    weakChance: 0.24,
    strongChance: 0.78,
    weakShare: 0.92,
    strongShare: 0.36,
    build(random) {
      const pair = pick([
        { target: 'crab', other: 'starfish' },
        { target: 'turtle', other: 'coconut' },
        { target: 'duck', other: 'fish' },
        { target: 'frog', other: 'flower' },
        { target: 'shark', other: 'boat' },
      ], random)
      return {
        tv: { id: 'odd-one', shout: 'Find it!', art: pair.target, other: pair.other },
        normal: { id: 'odd-one', shout: 'Find it!', cols: 3, count: 9, odd: randInt(0, 8, random), target: pair.target, other: pair.other },
        little: { id: 'odd-one', shout: 'Find it!', cols: 2, count: 4, odd: randInt(0, 3, random), target: pair.target, other: pair.other },
      }
    },
  },

  // 2. Swipe the fly away
  {
    id: 'swipe-fly',
    shout: 'Swat it!',
    minMs: 180,
    weakChance: 0.24,
    strongChance: 0.78,
    weakShare: 0.92,
    strongShare: 0.38,
    build(random) {
      const theme = pick([
        { bug: 'bee', food: 'mango' },
        { bug: 'spider', food: 'cake' },
        { bug: 'ladybug', food: 'watermelon' },
        { bug: 'bee', food: 'ice-cream' },
      ], random)
      return {
        tv: { id: 'swipe-fly', shout: 'Swat it!', art: theme.bug, other: theme.food },
        normal: { id: 'swipe-fly', shout: 'Swat it!', bug: theme.bug, food: theme.food, swats: 2, side: randInt(0, 1, random) },
        little: { id: 'swipe-fly', shout: 'Swat it!', bug: theme.bug, food: theme.food, swats: 1, side: randInt(0, 1, random) },
      }
    },
  },

  // 3. Hold until the coconut is full, let go in time
  {
    id: 'fill-coconut',
    shout: 'Fill it!',
    minMs: 650,
    weakChance: 0.22,
    strongChance: 0.74,
    weakShare: 0.90,
    strongShare: 0.44,
    build(random) {
      const theme = pick([
        { art: 'coconut', fill: 'milk' },
        { art: 'pineapple', fill: 'juice' },
        { art: 'watermelon', fill: 'juice' },
        { art: 'balloons', fill: 'air' },
      ], random)
      const lo = randInt(66, 74, random)
      const hi = lo + 20
      return {
        tv: { id: 'fill-coconut', shout: 'Fill it!', art: theme.art, fill: theme.fill },
        normal: { id: 'fill-coconut', shout: 'Fill it!', art: theme.art, fill: theme.fill, lo, hi, fillMs: 2100 },
        little: { id: 'fill-coconut', shout: 'Fill it!', art: theme.art, fill: theme.fill, lo: 55, hi: 95, fillMs: 2500 },
      }
    },
  },

  // 4. Pop five bubbles
  {
    id: 'pop-bubbles',
    shout: 'Pop!',
    minMs: 360,
    weakChance: 0.25,
    strongChance: 0.80,
    weakShare: 0.92,
    strongShare: 0.40,
    build(random) {
      const theme = pick(['star', 'fish', 'jellyfish', 'balloons'], random)
      const spots = (n) => {
        const grid = shuffle([0, 1, 2, 3, 4, 5, 6, 7, 8], random).slice(0, n)
        return grid.map(cell => [
          22 + (cell % 3) * 28 + randInt(-4, 4, random),
          22 + Math.floor(cell / 3) * 28 + randInt(-4, 4, random),
        ])
      }
      return {
        tv: { id: 'pop-bubbles', shout: 'Pop!', art: theme, count: 5 },
        normal: { id: 'pop-bubbles', shout: 'Pop!', art: theme, spots: spots(5) },
        little: { id: 'pop-bubbles', shout: 'Pop!', art: theme, spots: spots(3) },
      }
    },
  },

  // 5. Connect the two matching pictures (left column to right column; TV shows a neutral matching pair, never the secret)
  {
    id: 'connect-pair',
    shout: 'Match!',
    minMs: 220,
    weakChance: 0.24,
    strongChance: 0.78,
    weakShare: 0.92,
    strongShare: 0.38,
    build(random) {
      const pool = pick([SEA_ART, FRUIT_ART, ANIMAL_ART], random)
      const chosen = shuffle(pool, random)
      const pairArt = chosen[0]
      // Two columns of 3 (2 for little): only `pairArt` appears on both sides.
      const nLeft = shuffle([pairArt, chosen[1], chosen[2]], random)
      const nRight = shuffle([pairArt, chosen[3], chosen[4]], random)
      const lLeft = shuffle([pairArt, chosen[1]], random)
      const lRight = shuffle([pairArt, chosen[2]], random)
      // TV shows a neutral matching pair NOT equal to the phone's secret match!
      const tvArt = chosen[5] ?? chosen[chosen.length - 1]
      return {
        tv: { id: 'connect-pair', shout: 'Match!', art: tvArt },
        normal: {
          id: 'connect-pair', shout: 'Match!',
          left: nLeft, right: nRight,
          leftHit: nLeft.indexOf(pairArt), rightHit: nRight.indexOf(pairArt),
        },
        little: {
          id: 'connect-pair', shout: 'Match!',
          left: lLeft, right: lRight,
          leftHit: lLeft.indexOf(pairArt), rightHit: lRight.indexOf(pairArt),
        },
      }
    },
  },

  // 6. Tap when the wave/icon is inside the target ring (always starts OUTSIDE the ring)
  {
    id: 'wave-ring',
    shout: 'Catch it!',
    minMs: 200,
    weakChance: 0.22,
    strongChance: 0.75,
    weakShare: 0.90,
    strongShare: 0.38,
    build(random) {
      const art = pick(['surfing', 'fish', 'star', 'boat'], random)
      const side = randInt(0, 1, random) // 0: starts right edge, 1: starts left edge (both outside ring)
      return {
        tv: { id: 'wave-ring', shout: 'Catch it!', art },
        normal: { id: 'wave-ring', shout: 'Catch it!', art, periodMs: 1450, zone: 28, side },
        little: { id: 'wave-ring', shout: 'Catch it!', art, periodMs: 1950, zone: 44, side },
      }
    },
  },

  // 7. Put the hat on the right animal (target shown in portrait dock, NO arrow over answer; TV shows hat + mystery '?')
  {
    id: 'put-hat',
    shout: 'Hat on!',
    minMs: 220,
    weakChance: 0.24,
    strongChance: 0.78,
    weakShare: 0.92,
    strongShare: 0.38,
    build(random) {
      const hat = pick(['sun-hat', 'sunglasses', 'umbrella', 'star'], random)
      const animals = shuffle(ANIMAL_ART, random)
      const normalList = animals.slice(0, 3)
      const littleList = animals.slice(0, 2)
      return {
        // TV shows the hat and a '?' silhouette — never leaks which animal is the target!
        tv: { id: 'put-hat', shout: 'Hat on!', art: hat },
        normal: { id: 'put-hat', shout: 'Hat on!', hat, animals: normalList, target: randInt(0, 2, random) },
        little: { id: 'put-hat', shout: 'Hat on!', hat, animals: littleList, target: randInt(0, 1, random) },
      }
    },
  },

  // 8. Count and tap
  {
    id: 'count-tap',
    shout: 'Count!',
    minMs: 200,
    weakChance: 0.24,
    strongChance: 0.78,
    weakShare: 0.92,
    strongShare: 0.38,
    build(random) {
      const art = pick(['coconut', 'starfish', 'turtle', 'pineapple', 'crab'], random)
      const nCount = randInt(2, 5, random)
      const lCount = randInt(1, 3, random)
      return {
        tv: { id: 'count-tap', shout: 'Count!', art },
        normal: { id: 'count-tap', shout: 'Count!', art, answer: nCount, choices: [2, 3, 4, 5] },
        little: { id: 'count-tap', shout: 'Count!', art, answer: lCount, choices: [1, 2, 3] },
      }
    },
  },

  // 9. Follow the moving shell
  {
    id: 'follow-shell',
    shout: 'Track it!',
    minMs: 850,
    weakChance: 0.23,
    strongChance: 0.76,
    weakShare: 0.92,
    strongShare: 0.48,
    build(random) {
      const theme = pick([
        { cover: 'coconut', prize: 'star' },
        { cover: 'umbrella', prize: 'crab' },
        { cover: 'sun-hat', prize: 'fish' },
        { cover: 'boat', prize: 'starfish' },
      ], random)
      const start = randInt(0, 2, random)
      const pairs = [[0, 1], [1, 2], [0, 2]]
      const s1 = pick(pairs, random)
      const s2 = pick(pairs.filter(p => p[0] !== s1[0] || p[1] !== s1[1]), random)
      const follow = (pos, swaps) => swaps.reduce((at, [a, b]) => (at === a ? b : at === b ? a : at), pos)
      return {
        tv: { id: 'follow-shell', shout: 'Track it!', art: theme.cover, other: theme.prize },
        normal: { id: 'follow-shell', shout: 'Track it!', cover: theme.cover, prize: theme.prize, start, swaps: [s1, s2], answer: follow(start, [s1, s2]) },
        little: { id: 'follow-shell', shout: 'Track it!', cover: theme.cover, prize: theme.prize, start, swaps: [s1], answer: follow(start, [s1]) },
      }
    },
  },

  // 10. Drag the turtle to the sea
  {
    id: 'drag-sea',
    shout: 'To the sea!',
    minMs: 200,
    weakChance: 0.25,
    strongChance: 0.80,
    weakShare: 0.90,
    strongShare: 0.36,
    build(random) {
      const art = pick(['turtle', 'boat', 'fish', 'crab'], random)
      const seaSide = pick(['right', 'left'], random)
      return {
        tv: { id: 'drag-sea', shout: 'To the sea!', art, dir: seaSide },
        normal: { id: 'drag-sea', shout: 'To the sea!', art, seaSide },
        little: { id: 'drag-sea', shout: 'To the sea!', art, seaSide, wide: true },
      }
    },
  },

  // 11. Don't touch!
  {
    id: 'dont-touch',
    shout: 'Hands off!',
    dontTouch: true,
    minMs: 180,
    // Brief: Never on "Don't touch!" better than people.
    weakChance: 0.22,
    strongChance: 0.55,
    weakShare: 1,
    strongShare: 1,
    build(random) {
      const art = pick(['crab', 'cat', 'turtle', 'coconut'], random)
      return {
        tv: { id: 'dont-touch', shout: 'Hands off!', art },
        normal: { id: 'dont-touch', shout: 'Hands off!', art },
        little: { id: 'dont-touch', shout: 'Hands off!', art },
      }
    },
  },

  // 12. Trace the path
  {
    id: 'trace-path',
    shout: 'Trace!',
    minMs: 280,
    weakChance: 0.23,
    strongChance: 0.76,
    weakShare: 0.92,
    strongShare: 0.42,
    build(random) {
      const art = pick(['boat', 'crab', 'turtle', 'star'], random)
      const paths = [
        [[18, 72], [38, 28], [62, 72], [82, 28]],
        [[18, 28], [42, 72], [66, 28], [84, 72]],
        [[20, 74], [24, 26], [76, 26], [80, 74]],
        [[18, 50], [42, 24], [64, 76], [84, 48]],
      ]
      const pts = pick(paths, random)
      return {
        tv: { id: 'trace-path', shout: 'Trace!', art },
        normal: { id: 'trace-path', shout: 'Trace!', art, points: pts },
        little: { id: 'trace-path', shout: 'Trace!', art, points: pts.slice(0, 3) },
      }
    },
  },

  // 13. Tap in order of size
  {
    id: 'size-order',
    shout: 'Small to big!',
    minMs: 320,
    weakChance: 0.23,
    strongChance: 0.76,
    weakShare: 0.92,
    strongShare: 0.42,
    build(random) {
      const art = pick(['crab', 'pineapple', 'turtle', 'star', 'fish'], random)
      return {
        tv: { id: 'size-order', shout: 'Small to big!', art },
        normal: { id: 'size-order', shout: 'Small to big!', art, order: shuffle([0, 1, 2, 3], random) },
        little: { id: 'size-order', shout: 'Small to big!', art, order: shuffle([0, 1, 2], random) },
      }
    },
  },

  // 14. Which one is missing
  {
    id: 'spot-missing',
    shout: 'What’s gone?',
    minMs: 800,
    weakChance: 0.22,
    strongChance: 0.75,
    weakShare: 0.92,
    strongShare: 0.48,
    build(random) {
      const picked = shuffle(ISLAND_ART, random)
      const nItems = picked.slice(0, 4)
      const nGone = randInt(0, 3, random)
      const lItems = picked.slice(0, 3)
      const lGone = randInt(0, 2, random)
      // TV shows two neutral icons from the rest of the pool so it never hints the missing one
      return {
        tv: { id: 'spot-missing', shout: 'What’s gone?', art: picked[4], other: picked[5] },
        normal: { id: 'spot-missing', shout: 'What’s gone?', items: nItems, gone: nGone, choices: shuffle([...nItems], random), peekMs: 1000 },
        little: { id: 'spot-missing', shout: 'What’s gone?', items: lItems, gone: lGone, choices: shuffle([...lItems], random), peekMs: 1200 },
      }
    },
  },

  // 15. Copy three taps of a visual rhythm (distinct shapes ● ▲ ■ — no sound or colour-only needed)
  {
    id: 'rhythm-copy',
    shout: 'Copy it!',
    minMs: 750,
    weakChance: 0.22,
    strongChance: 0.75,
    weakShare: 0.92,
    strongShare: 0.48,
    build(random) {
      const art = pick(['drums', 'guitar', 'trumpet', 'piano'], random)
      const seq = [randInt(0, 2, random), randInt(0, 2, random), randInt(0, 2, random)]
      if (seq[0] === seq[1] && seq[1] === seq[2]) seq[2] = (seq[2] + 1) % 3
      const lSeq = [randInt(0, 1, random), randInt(0, 1, random)]
      return {
        tv: { id: 'rhythm-copy', shout: 'Copy it!', art },
        normal: { id: 'rhythm-copy', shout: 'Copy it!', art, pads: 3, seq },
        little: { id: 'rhythm-copy', shout: 'Copy it!', art, pads: 2, seq: lSeq },
      }
    },
  },

  // 16. Tap fast to crack the coconut open (works with two alternating thumbs!)
  {
    id: 'crack-coconut',
    shout: 'Tap fast!',
    minMs: 360,
    weakChance: 0.26,
    strongChance: 0.80,
    weakShare: 0.90,
    strongShare: 0.36,
    build(random) {
      const art = pick(['coconut', 'egg', 'pinata', 'presents'], random)
      return {
        tv: { id: 'crack-coconut', shout: 'Tap fast!', art },
        normal: { id: 'crack-coconut', shout: 'Tap fast!', art, taps: 6 },
        little: { id: 'crack-coconut', shout: 'Tap fast!', art, taps: 4 },
      }
    },
  },

  // 17. Spin the tilted picture upright (always requires 2-3 taps, never a dull 1-tap!)
  {
    id: 'turn-upright',
    shout: 'Fix it!',
    minMs: 240,
    weakChance: 0.25,
    strongChance: 0.78,
    weakShare: 0.90,
    strongShare: 0.38,
    build(random) {
      const art = pick(['pineapple', 'boat', 'house', 'umbrella', 'tree'], random)
      // Rotating +90 deg per tap: start at 90 (needs 3 taps) or 180 (needs 2 taps). Never 270 (1 tap)!
      const nStart = pick([90, 180], random)
      return {
        tv: { id: 'turn-upright', shout: 'Fix it!', art },
        normal: { id: 'turn-upright', shout: 'Fix it!', art, startAngle: nStart },
        little: { id: 'turn-upright', shout: 'Fix it!', art, startAngle: 180 },
      }
    },
  },

  // 18. Swipe the direction the giant arrow points
  {
    id: 'swipe-direction',
    shout: 'Swipe!',
    minMs: 220,
    weakChance: 0.24,
    strongChance: 0.78,
    weakShare: 0.90,
    strongShare: 0.38,
    build(random) {
      const art = pick(['kite', 'airplane', 'surfing', 'boat'], random)
      const dirs = shuffle(['up', 'down', 'left', 'right'], random)
      return {
        tv: { id: 'swipe-direction', shout: 'Swipe!', art, dir: dirs[0] },
        normal: { id: 'swipe-direction', shout: 'Swipe!', art, dirs: dirs.slice(0, 2) },
        little: { id: 'swipe-direction', shout: 'Swipe!', art, dirs: dirs.slice(0, 1) },
      }
    },
  },

  // 19. Uncover the hidden treasure (dense overlapping blanket hides prize completely; TV never shows the prize!)
  {
    id: 'clear-sand',
    shout: 'Uncover it!',
    minMs: 320,
    weakChance: 0.25,
    strongChance: 0.80,
    weakShare: 0.90,
    strongShare: 0.38,
    build(random) {
      const theme = pick([
        { prize: 'starfish', cover: 'sand' },
        { prize: 'sun', cover: 'cloud' },
        { prize: 'turtle', cover: 'sand' },
        { prize: 'rainbow', cover: 'cloud' },
      ], random)
      return {
        // TV shows only parting sand/cloud puffs over a mystery '?' — never leaks the prize!
        tv: { id: 'clear-sand', shout: 'Uncover it!', cover: theme.cover },
        normal: { id: 'clear-sand', shout: 'Uncover it!', prize: theme.prize, cover: theme.cover, puffs: 5 },
        little: { id: 'clear-sand', shout: 'Uncover it!', prize: theme.prize, cover: theme.cover, puffs: 4 },
      }
    },
  },

  // 20. Match the dark silhouette (TV shows neutral '?' silhouette, never leaking the phone's answer!)
  {
    id: 'match-shadow',
    shout: 'Shadow!',
    minMs: 180,
    weakChance: 0.24,
    strongChance: 0.78,
    weakShare: 0.90,
    strongShare: 0.36,
    build(random) {
      const silhouettes = shuffle(['crab', 'pineapple', 'umbrella', 'airplane', 'guitar', 'turtle', 'bicycle', 'star'], random)
      const nChoices = silhouettes.slice(0, 4)
      const nAns = randInt(0, 3, random)
      const lChoices = silhouettes.slice(0, 3)
      const lAns = randInt(0, 2, random)
      return {
        tv: { id: 'match-shadow', shout: 'Shadow!', art: silhouettes[5] },
        normal: { id: 'match-shadow', shout: 'Shadow!', choices: nChoices, answer: nAns },
        little: { id: 'match-shadow', shout: 'Shadow!', choices: lChoices, answer: lAns },
      }
    },
  },

  // 21. Boop the peeking critter as it pops out of 4 sand holes (arcade whack-a-mole!)
  {
    id: 'whack-crab',
    shout: 'Boop it!',
    minMs: 240,
    weakChance: 0.24,
    strongChance: 0.78,
    weakShare: 0.90,
    strongShare: 0.40,
    build(random) {
      const art = pick(['crab', 'frog', 'duck', 'octopus'], random)
      const holes = shuffle([0, 1, 2, 3], random)
      return {
        tv: { id: 'whack-crab', shout: 'Boop it!', art },
        normal: { id: 'whack-crab', shout: 'Boop it!', art, holes: holes.slice(0, 3), hits: 2, stepMs: 1050 },
        little: { id: 'whack-crab', shout: 'Boop it!', art, holes: holes.slice(0, 2), hits: 1, stepMs: 1450 },
      }
    },
  },

  // 22. Flip all dark lanterns ON (don't tap the one already lit!)
  {
    id: 'switch-all',
    shout: 'Lights on!',
    minMs: 280,
    weakChance: 0.24,
    strongChance: 0.78,
    weakShare: 0.90,
    strongShare: 0.38,
    build(random) {
      const art = pick(['sun', 'star', 'lightning', 'flower'], random)
      const litIndex = randInt(0, 3, random)
      const nState = [0, 1, 2, 3].map(i => (i === litIndex ? 1 : 0))
      const lLit = randInt(0, 2, random)
      const lState = [0, 1, 2].map(i => (i === lLit ? 1 : 0))
      return {
        tv: { id: 'switch-all', shout: 'Lights on!', art },
        normal: { id: 'switch-all', shout: 'Lights on!', art, start: nState },
        little: { id: 'switch-all', shout: 'Lights on!', art, start: lState },
      }
    },
  },
])

export const BY_ID = Object.freeze(Object.fromEntries(CHALLENGES.map(c => [c.id, c])))

// Shortest physically possible completion time (ms) for a specific built challenge variant.
// Matches the exact timers/durations in phone.js (e.g. fillMs, shell swaps, peekMs, rhythm playback).
export function physicalMinMs(ch, variant) {
  const v = variant || {}
  switch (ch.id) {
    case 'fill-coconut':
      return Math.round((v.fillMs || 2100) * ((v.lo || 66) / 100))
    case 'follow-shell':
      // 520ms reveal + 260ms pause + swaps*360ms + 80ms unlock
      return 520 + 260 + ((v.swaps ? v.swaps.length : 2) * 360) + 80
    case 'spot-missing':
      return v.peekMs || 1000
    case 'rhythm-copy': {
      // Pattern plays until 150 + len*320 ms, then player taps `len` pads (~110ms/tap)
      const len = v.seq ? v.seq.length : 3
      return 150 + len * 320 + len * 110
    }
    case 'wave-ring': {
      const halfZone = ((v.zone || 28) / 2) + 4
      const angle = Math.acos(Math.min(1, halfZone / 38))
      return Math.round((angle / (Math.PI * 2)) * (v.periodMs || 1450))
    }
    case 'pop-bubbles':
      return (v.spots ? v.spots.length : 5) * 110
    case 'clear-sand':
      return (v.puffs || 5) * 130
    case 'crack-coconut':
      return (v.taps || 6) * 90
    case 'size-order':
      return (v.order ? v.order.length : 4) * 140
    case 'trace-path':
      return (v.points ? v.points.length : 4) * 130
    case 'switch-all':
      return (v.start ? v.start.filter(x => x === 0).length : 3) * 120
    case 'whack-crab':
      return (v.hits || 2) * 180
    case 'turn-upright': {
      const turns = (4 - (((v.startAngle || 180) / 90) % 4)) % 4
      return Math.max(2, turns) * 130
    }
    case 'swipe-fly':
      return (v.swats || 2) * 180
    case 'swipe-direction':
      return (v.dirs ? v.dirs.length : 2) * 180
    case 'connect-pair':
      return 280
    case 'drag-sea':
      return 300
    default:
      return ch.minMs
  }
}

// Minimum believable completion time (ms) for a computer player: physical floor + a quarter-second reaction.
export function rivalFloorMs(ch, spec, isLittle = false) {
  const variant = isLittle ? spec?.little : spec?.normal
  return physicalMinMs(ch, variant) + 250
}

const NON_ART_KEYS = new Set(['id', 'shout', 'dir', 'dirs', 'fill', 'cover', 'seaSide'])
const NON_ART_VALUES = new Set(['left', 'right', 'up', 'down', 'milk', 'juice', 'air', 'sand', 'cloud'])

// Unique games/art/ keys used by one built challenge spec (normal, little, and TV).
// Used to preload the upcoming jobs' pictures before they start without revealing which job comes next.
export function artKeysOf(spec) {
  const found = new Set()
  const walk = value => {
    if (!value || typeof value !== 'object') return
    if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item === 'string' && !NON_ART_VALUES.has(item) && !BY_ID[item]) found.add(item)
        else walk(item)
      }
      return
    }
    for (const [k, v] of Object.entries(value)) {
      if (NON_ART_KEYS.has(k)) continue
      if (typeof v === 'string' && !NON_ART_VALUES.has(v) && !BY_ID[v]) found.add(v)
      else if (typeof v === 'object') walk(v)
    }
  }
  walk(spec)
  return [...found].sort()
}

// Pick `total` distinct challenges for a game: never the same challenge twice in one game,
// and rarely from one game to the next (fresh ones first, then oldest-used from the front of `used`).
export function pickDeck(used, total, random) {
  const usedSet = new Set(used)
  const fresh = shuffle(CHALLENGES.filter(c => !usedSet.has(c.id)), random)
  const missing = Math.min(total, CHALLENGES.length) - fresh.length
  if (missing <= 0) return fresh.slice(0, total)
  const seen = used.map(id => BY_ID[id]).filter(Boolean)
  const oldest = seen.slice(0, Math.max(missing, Math.ceil(seen.length / 2)))
  const rest = shuffle(oldest, random).filter(c => !fresh.includes(c))
  const fallback = shuffle(CHALLENGES.filter(c => !fresh.includes(c) && !rest.includes(c)), random)
  return [...fresh, ...rest, ...fallback].slice(0, total)
}
