// The 24 five-second challenges of Quick Hands.
// Every challenge is playable without reading, uses shapes/pictures rather than colour alone,
// has multiple variants so rounds feel fresh, and gives a simpler variant to little players
// from the same challenge everyone else plays.

import { shuffle } from '../../rounds.mjs'

const pick = (list, random) => list[Math.floor(random() * list.length)]
const randInt = (min, max, random) => min + Math.floor(random() * (max - min + 1))

// Shared pools of crisp icons from games/art/ (no text, clear silhouettes).
const SEA_ART = ['crab', 'turtle', 'fish', 'starfish', 'octopus', 'jellyfish', 'shark', 'boat']
const FRUIT_ART = ['coconut', 'mango', 'pineapple', 'banana', 'watermelon', 'grapes', 'lemon']
const ANIMAL_ART = ['cat', 'dog', 'frog', 'duck', 'bunny', 'monkey', 'penguin', 'pig']
const ISLAND_ART = ['crab', 'turtle', 'coconut', 'starfish', 'pineapple', 'fish', 'boat', 'umbrella', 'sun-hat', 'banana', 'star', 'flower']

// All 24 challenge definitions. Every `build(random)` returns `{ tv, normal, little }`.
// `tv` holds the compact callout for the big screen; `normal` and `little` hold the compact
// phone specs (always plain JSON data, small enough to keep views well under 1 KiB).
export const CHALLENGES = Object.freeze([
  // 1. Tap the only crab among shells (or one odd creature among identical distractors)
  {
    id: 'odd-one',
    shout: 'Find it!',
    minMs: 180,
    weakChance: 0.52,
    strongChance: 0.93,
    weakShare: 0.80,
    strongShare: 0.34,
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
    minMs: 220,
    weakChance: 0.50,
    strongChance: 0.92,
    weakShare: 0.82,
    strongShare: 0.36,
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
    weakChance: 0.44,
    strongChance: 0.88,
    weakShare: 0.78,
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
    minMs: 420,
    weakChance: 0.54,
    strongChance: 0.94,
    weakShare: 0.84,
    strongShare: 0.38,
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

  // 5. Connect two matching fish (or creatures/fruits)
  {
    id: 'connect-pair',
    shout: 'Match!',
    minMs: 280,
    weakChance: 0.50,
    strongChance: 0.92,
    weakShare: 0.80,
    strongShare: 0.36,
    build(random) {
      const pool = pick([SEA_ART, FRUIT_ART, ANIMAL_ART], random)
      const chosen = shuffle(pool, random)
      const make = (total) => {
        const pairArt = chosen[0]
        const others = chosen.slice(1, total - 1)
        const items = shuffle([pairArt, pairArt, ...others], random)
        const pair = []
        items.forEach((a, i) => { if (a === pairArt) pair.push(i) })
        return { items, pair }
      }
      const n = make(6)
      const l = make(4)
      return {
        tv: { id: 'connect-pair', shout: 'Match!', art: chosen[0], other: chosen[1] },
        normal: { id: 'connect-pair', shout: 'Match!', cols: 3, items: n.items, pair: n.pair },
        little: { id: 'connect-pair', shout: 'Match!', cols: 2, items: l.items, pair: l.pair },
      }
    },
  },

  // 6. Tap when the wave is in the ring
  {
    id: 'wave-ring',
    shout: 'Catch it!',
    minMs: 220,
    weakChance: 0.45,
    strongChance: 0.88,
    weakShare: 0.76,
    strongShare: 0.36,
    build(random) {
      const art = pick(['surfing', 'fish', 'star', 'boat'], random)
      const phase = randInt(0, 1, random)
      return {
        tv: { id: 'wave-ring', shout: 'Catch it!', art },
        normal: { id: 'wave-ring', shout: 'Catch it!', art, periodMs: 1450, zone: 28, phase },
        little: { id: 'wave-ring', shout: 'Catch it!', art, periodMs: 1950, zone: 44, phase },
      }
    },
  },

  // 7. Put the hat on the right animal
  {
    id: 'put-hat',
    shout: 'Hat on!',
    minMs: 240,
    weakChance: 0.52,
    strongChance: 0.92,
    weakShare: 0.80,
    strongShare: 0.35,
    build(random) {
      const hat = pick(['sun-hat', 'sunglasses', 'umbrella', 'star'], random)
      const animals = shuffle(ANIMAL_ART, random)
      const normalList = animals.slice(0, 3)
      const littleList = animals.slice(0, 2)
      return {
        tv: { id: 'put-hat', shout: 'Hat on!', art: hat, other: normalList[0] },
        normal: { id: 'put-hat', shout: 'Hat on!', hat, animals: normalList, target: randInt(0, 2, random) },
        little: { id: 'put-hat', shout: 'Hat on!', hat, animals: littleList, target: randInt(0, 1, random) },
      }
    },
  },

  // 8. Count and tap
  {
    id: 'count-tap',
    shout: 'Count!',
    minMs: 240,
    weakChance: 0.50,
    strongChance: 0.92,
    weakShare: 0.80,
    strongShare: 0.36,
    build(random) {
      const art = pick(['coconut', 'starfish', 'turtle', 'pineapple', 'crab'], random)
      const nCount = randInt(2, 5, random)
      const lCount = randInt(1, 3, random)
      return {
        tv: { id: 'count-tap', shout: 'Count!', art, count: nCount },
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
    weakChance: 0.48,
    strongChance: 0.90,
    weakShare: 0.84,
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
    minMs: 240,
    weakChance: 0.54,
    strongChance: 0.94,
    weakShare: 0.78,
    strongShare: 0.34,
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
    weakChance: 0.35,
    strongChance: 0.58,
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
    minMs: 320,
    weakChance: 0.48,
    strongChance: 0.90,
    weakShare: 0.82,
    strongShare: 0.40,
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
    minMs: 360,
    weakChance: 0.48,
    strongChance: 0.90,
    weakShare: 0.84,
    strongShare: 0.40,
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
    weakChance: 0.46,
    strongChance: 0.88,
    weakShare: 0.85,
    strongShare: 0.48,
    build(random) {
      const picked = shuffle(ISLAND_ART, random)
      const nItems = picked.slice(0, 4)
      const nGone = randInt(0, 3, random)
      const lItems = picked.slice(0, 3)
      const lGone = randInt(0, 2, random)
      return {
        tv: { id: 'spot-missing', shout: 'What’s gone?', art: nItems[0], other: nItems[1] },
        normal: { id: 'spot-missing', shout: 'What’s gone?', items: nItems, gone: nGone, choices: shuffle([...nItems], random), peekMs: 1000 },
        little: { id: 'spot-missing', shout: 'What’s gone?', items: lItems, gone: lGone, choices: shuffle([...lItems], random), peekMs: 1200 },
      }
    },
  },

  // 15. Copy three taps of a rhythm (visual drum pads — zero hearing or color-only needed)
  {
    id: 'rhythm-copy',
    shout: 'Copy it!',
    minMs: 750,
    weakChance: 0.46,
    strongChance: 0.88,
    weakShare: 0.85,
    strongShare: 0.46,
    build(random) {
      const art = pick(['drums', 'guitar', 'trumpet', 'piano'], random)
      const seq = [randInt(0, 2, random), randInt(0, 2, random), randInt(0, 2, random)]
      // Avoid 3 identical taps on the same pad so the pattern feels playful.
      if (seq[0] === seq[1] && seq[1] === seq[2]) seq[2] = (seq[2] + 1) % 3
      const lSeq = [randInt(0, 1, random), randInt(0, 1, random)]
      return {
        tv: { id: 'rhythm-copy', shout: 'Copy it!', art },
        normal: { id: 'rhythm-copy', shout: 'Copy it!', art, pads: 3, seq },
        little: { id: 'rhythm-copy', shout: 'Copy it!', art, pads: 2, seq: lSeq },
      }
    },
  },

  // 16. Tap fast to crack the coconut open
  {
    id: 'crack-coconut',
    shout: 'Tap fast!',
    minMs: 420,
    weakChance: 0.58,
    strongChance: 0.95,
    weakShare: 0.80,
    strongShare: 0.35,
    build(random) {
      const art = pick(['coconut', 'egg', 'pinata', 'presents'], random)
      return {
        tv: { id: 'crack-coconut', shout: 'Tap fast!', art },
        normal: { id: 'crack-coconut', shout: 'Tap fast!', art, taps: 6 },
        little: { id: 'crack-coconut', shout: 'Tap fast!', art, taps: 4 },
      }
    },
  },

  // 17. Turn the picture upright
  {
    id: 'turn-upright',
    shout: 'Fix it!',
    minMs: 200,
    weakChance: 0.54,
    strongChance: 0.93,
    weakShare: 0.78,
    strongShare: 0.34,
    build(random) {
      const art = pick(['pineapple', 'boat', 'house', 'umbrella', 'tree'], random)
      const nTurns = pick([1, 2, 3], random) // 90, 180, or 270 deg off
      const lTurns = pick([1, 2], random)
      return {
        tv: { id: 'turn-upright', shout: 'Fix it!', art },
        normal: { id: 'turn-upright', shout: 'Fix it!', art, startAngle: nTurns * 90 },
        little: { id: 'turn-upright', shout: 'Fix it!', art, startAngle: lTurns * 90 },
      }
    },
  },

  // 18. Tap the biggest one
  {
    id: 'pick-biggest',
    shout: 'Tap biggest!',
    minMs: 180,
    weakChance: 0.56,
    strongChance: 0.94,
    weakShare: 0.76,
    strongShare: 0.32,
    build(random) {
      const art = pick(['starfish', 'fish', 'crab', 'flower', 'turtle'], random)
      const nSizes = shuffle([38, 46, 54, 62, 70, 92], random)
      const lSizes = shuffle([44, 56, 66, 94], random)
      return {
        tv: { id: 'pick-biggest', shout: 'Tap biggest!', art },
        normal: { id: 'pick-biggest', shout: 'Tap biggest!', art, cols: 3, sizes: nSizes, answer: nSizes.indexOf(92) },
        little: { id: 'pick-biggest', shout: 'Tap biggest!', art, cols: 2, sizes: lSizes, answer: lSizes.indexOf(94) },
      }
    },
  },

  // 19. Tap both matching targets
  {
    id: 'two-taps',
    shout: 'Both!',
    minMs: 280,
    weakChance: 0.52,
    strongChance: 0.92,
    weakShare: 0.80,
    strongShare: 0.36,
    build(random) {
      const pool = shuffle(ISLAND_ART, random)
      const target = pool[0]
      const nItems = shuffle([target, target, pool[1], pool[2], pool[3], pool[4]], random)
      const lItems = shuffle([target, target, pool[1], pool[2]], random)
      const hits = list => list.map((a, i) => (a === target ? i : -1)).filter(i => i >= 0)
      return {
        tv: { id: 'two-taps', shout: 'Both!', art: target },
        normal: { id: 'two-taps', shout: 'Both!', cols: 3, target, items: nItems, hits: hits(nItems) },
        little: { id: 'two-taps', shout: 'Both!', cols: 2, target, items: lItems, hits: hits(lItems) },
      }
    },
  },

  // 20. Swipe the direction the arrow points
  {
    id: 'swipe-direction',
    shout: 'Swipe!',
    minMs: 240,
    weakChance: 0.52,
    strongChance: 0.92,
    weakShare: 0.78,
    strongShare: 0.35,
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

  // 21. Uncover the hidden treasure (wipe or tap sand/cloud puffs)
  {
    id: 'clear-sand',
    shout: 'Uncover it!',
    minMs: 320,
    weakChance: 0.54,
    strongChance: 0.94,
    weakShare: 0.80,
    strongShare: 0.36,
    build(random) {
      const theme = pick([
        { prize: 'starfish', cover: 'sand' },
        { prize: 'sun', cover: 'cloud' },
        { prize: 'turtle', cover: 'sand' },
        { prize: 'rainbow', cover: 'cloud' },
      ], random)
      return {
        tv: { id: 'clear-sand', shout: 'Uncover it!', art: theme.prize, cover: theme.cover },
        normal: { id: 'clear-sand', shout: 'Uncover it!', prize: theme.prize, cover: theme.cover, puffs: 4 },
        little: { id: 'clear-sand', shout: 'Uncover it!', prize: theme.prize, cover: theme.cover, puffs: 3 },
      }
    },
  },

  // 22. Match the dark silhouette
  {
    id: 'match-shadow',
    shout: 'Shadow!',
    minMs: 200,
    weakChance: 0.52,
    strongChance: 0.92,
    weakShare: 0.78,
    strongShare: 0.34,
    build(random) {
      const silhouettes = shuffle(['crab', 'pineapple', 'umbrella', 'airplane', 'guitar', 'turtle', 'bicycle', 'star'], random)
      const nChoices = silhouettes.slice(0, 4)
      const nAns = randInt(0, 3, random)
      const lChoices = silhouettes.slice(0, 3)
      const lAns = randInt(0, 2, random)
      return {
        tv: { id: 'match-shadow', shout: 'Shadow!', art: nChoices[nAns] },
        normal: { id: 'match-shadow', shout: 'Shadow!', choices: nChoices, answer: nAns },
        little: { id: 'match-shadow', shout: 'Shadow!', choices: lChoices, answer: lAns },
      }
    },
  },

  // 23. Stop the sweeping needle in the center notch
  {
    id: 'stop-meter',
    shout: 'Center it!',
    minMs: 220,
    weakChance: 0.44,
    strongChance: 0.88,
    weakShare: 0.76,
    strongShare: 0.36,
    build(random) {
      const art = pick(['surfing', 'boat', 'coconut', 'star'], random)
      const phase = randInt(0, 1, random)
      return {
        tv: { id: 'stop-meter', shout: 'Center it!', art },
        normal: { id: 'stop-meter', shout: 'Center it!', art, periodMs: 1500, notch: 28, phase },
        little: { id: 'stop-meter', shout: 'Center it!', art, periodMs: 2000, notch: 44, phase },
      }
    },
  },

  // 24. Feed the hungry animal
  {
    id: 'feed-animal',
    shout: 'Feed it!',
    minMs: 220,
    weakChance: 0.54,
    strongChance: 0.94,
    weakShare: 0.78,
    strongShare: 0.34,
    build(random) {
      const theme = pick([
        { animal: 'monkey', want: 'banana', wrong: ['shoe', 'guitar'] },
        { animal: 'cat', want: 'fish', wrong: ['umbrella', 'bicycle'] },
        { animal: 'crab', want: 'coconut', wrong: ['trumpet', 'shoe'] },
        { animal: 'bee', want: 'flower', wrong: ['anchor', 'guitar'] },
      ], random)
      // Keep every wrong art key verified in games/art/
      const wrong = theme.wrong.map(k => (k === 'anchor' ? 'boat' : k))
      const nItems = shuffle([theme.want, ...wrong], random)
      const lItems = shuffle([theme.want, wrong[0]], random)
      return {
        tv: { id: 'feed-animal', shout: 'Feed it!', art: theme.animal, other: theme.want },
        normal: { id: 'feed-animal', shout: 'Feed it!', animal: theme.animal, want: theme.want, items: nItems, answer: nItems.indexOf(theme.want) },
        little: { id: 'feed-animal', shout: 'Feed it!', animal: theme.animal, want: theme.want, items: lItems, answer: lItems.indexOf(theme.want) },
      }
    },
  },
])

export const BY_ID = Object.freeze(Object.fromEntries(CHALLENGES.map(c => [c.id, c])))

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
