// The music of Lantern Run, as notes. make.mjs plays them on real recordings into files; README.md says why it goes like this.
//
// 120 to the minute, four to the bar, so a bar is 2 s and the places of the course begin on bar lines:
// Market Pier bar 0, Mangrove Cut bar 8, Storm Wall bar 17, Lantern Tower bar 26, the gate at bar 30.
// Times and lengths are in eighths (0.25 s). A note is [when, pitch, how long, how strong], pitch 60 is the middle C.

const STEPS = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }
export const pitch = name => 12 * (Number(name.at(-1)) + 1) + STEPS[name[0]] + (name[1] === '#' ? 1 : name[1] === 'b' ? -1 : 0)
export const BAR = 8

// 'G4:3 A4:3 C5:2 | -:8' from a bar on. A bar that isn't full is a mistake.
export function line(bar, text, strong = 0.8) {
  const out = []
  text.split('|').forEach((part, i) => {
    let at = 0
    for (const one of part.trim().split(/\s+/)) {
      const [name, long] = one.split(':')
      if (name !== '-') out.push([(bar + i) * BAR + at, pitch(name), Number(long), strong * (at === 0 ? 1.08 : at % 2 ? 0.92 : 1)])
      at += Number(long)
    }
    if (Math.abs(at - BAR) > 1e-6) throw new Error(`bar ${bar + i} has ${at} eighths`)
  })
  return out
}
const up = (notes, by) => notes.map(([at, note, ...rest]) => [at, note + by, ...rest])
const softer = (notes, by) => notes.map(([at, note, long, strong]) => [at, note, long, strong * by])
const only = (notes, from, to) => notes.filter(([at]) => at >= from * BAR && at < to * BAR)

// --- The theme ---
// It goes up by a small step, a small leap, and then a leap that is larger each time it comes: a fifth, a third, a sixth.
// That's the light being lifted. Everything else walks back down.
export const THEME = 'G4:3 A4:3 C5:2 | G5:3 E5:1 D5:2 C5:2 | A4:3 C5:3 D5:2 | F5:3 E5:1 D5:4 | G4:3 A4:3 C5:2 | A5:3 G5:1 E5:2 C5:2 | D5:3 C5:1 D5:2 E5:2 | C5:6 -:2'
const ANSWER = 'C5:3 A4:3 C5:2 | E5:3 D5:1 C5:4 | F5:3 E5:1 D5:2 F5:2 | G5:6 -:2 | A5:3 G5:3 E5:2 | G5:3 E5:1 C5:4 | D5:3 E5:3 D5:2 | C5:6 -:2'
const WOOD = 'E4:3 G4:3 A4:2 | E5:3 C5:1 B4:2 A4:2 | F4:3 A4:3 B4:2 | D5:3 C5:1 B4:4 | E4:3 G4:3 A4:2 | F5:3 E5:1 C5:2 A4:2 | B4:3 A4:1 B4:2 G#4:2 | A4:6 -:2' // The same tune in the minor, under the trees.
const STORM = 'E4:3 G4:3 A4:2 | E5:5 C5:1 D5:2 | B4:3 D5:3 E5:2 | G5:4 F5:2 E5:2 | A5:6 G5:2 | F5:3 D5:1 E5:4'
const CLIMB = 'A4:3 B4:3 C#5:2 | E5:3 F#5:3 G5:2'
const ARRIVE = 'A4:3 B4:3 D5:2 | A5:3 F#5:1 E5:2 D5:2 | B5:3 A5:1 F#5:2 D5:2 | E5:3 D5:1 E5:2 F#5:2'
const HOME = 'A5:3 F#5:1 E5:2 D5:2 | E5:3 D5:1 E5:2 F#5:2 | D5:8'
const NEARLY = 'G4:3 A4:3 C5:2 | E5:6 -:2 | D5:3 E5:3 G5:2' // It asks. The title's first bar answers.

// --- The chords: two to a bar ---
const CHORDS = {
  title: 'C C C G/B F F G7 G7 Am Am F C/E Dm G7 C C F F C/E C Dm Dm G G F F Em Am Dm G7 C G7',
  run: 'C C C G/B F F G7 G7 Am Am F C/E Dm G7 C C ' + // the pier
    'Am Am Am Am Am Em Dm Dm Em Em F F Dm F E7 E7 Am Am ' + // the trees (the first bar only beats)
    'Am Am Am F G G C E F F Dm Em Am Am A A A7 A7 ' + // the storm
    'D D D A/C# G D/F# Em A7 A7 A7', // the tower, and a bar more for when the gate comes late
  home: 'D D Em A7 D D G G',
  lost: 'F F C/E C/E Dm G7'
}
const UKE = { C: [67, 60, 64, 72], 'C/E': [67, 60, 64, 72], F: [69, 60, 65, 69], G: [67, 62, 67, 71], 'G/B': [67, 62, 67, 71], G7: [67, 62, 65, 71], Am: [69, 60, 64, 69], Dm: [69, 62, 65, 69],
  Em: [67, 64, 67, 71], E7: [68, 62, 64, 71], D: [69, 62, 66, 69], 'D/F#': [69, 62, 66, 69], A: [69, 61, 64, 69], 'A/C#': [69, 61, 64, 69], A7: [67, 61, 64, 69] }
const LOW = { C: 48, 'C/E': 52, F: 41, G: 43, 'G/B': 47, G7: 43, Am: 45, Dm: 50, Em: 52, E7: 40, E: 40, D: 50, 'D/F#': 42, A: 45, 'A/C#': 49, A7: 45 }
const FIFTH = { C: 55, 'C/E': 48, F: 48, G: 50, 'G/B': 50, G7: 50, Am: 52, Dm: 45, Em: 47, E7: 47, D: 45, 'D/F#': 45, A: 52, 'A/C#': 45, A7: 52 }
const PAD = { C: [55, 64, 72], 'C/E': [55, 64, 72], F: [57, 65, 72], G: [55, 62, 71], 'G/B': [55, 62, 71], G7: [53, 62, 71], Am: [57, 64, 72], Dm: [57, 65, 74], Em: [55, 64, 71], E7: [56, 62, 71],
  D: [57, 66, 74], 'D/F#': [57, 66, 74], A: [57, 64, 73], 'A/C#': [57, 64, 73], A7: [55, 64, 73] }
const chordsOf = name => CHORDS[name].split(' ').map(one => one === 'E' ? 'Em' : one)
const halves = (name, from, to) => chordsOf(name).slice(from * 2, to * 2).map((chord, i) => [(from * 2 + i) * 4, chord])

// --- How they play ---
const strum = (list, hits) => list.flatMap(([at, chord]) => hits.filter(([when]) => when >= at % BAR && when < at % BAR + 4).flatMap(([when, way, strong, long = 0.9]) => {
  const four = way === 'd' ? UKE[chord] : [...UKE[chord]].reverse()
  return four.map((note, i) => [at - at % BAR + when + i * 0.055, note, long, strong * (1 - 0.06 * i)])
}))
const ISLAND = [[0, 'd', 0.9], [2, 'd', 0.5], [3, 'u', 0.65], [5, 'u', 0.65], [6, 'd', 0.55], [7, 'u', 0.5]]
const PICKED = [[0, 0], [1, 2], [2, 3], [3, 1], [4, 2], [5, 3], [6, 2], [7, 1]] // One string after the other.
const picked = (list, strong = 0.7, long = 3) => list.flatMap(([at, chord]) => PICKED.filter(([when]) => when >= at % BAR && when < at % BAR + 4).map(([when, string]) => [at - at % BAR + when, UKE[chord][string], long, strong * (when % 4 ? 0.85 : 1)]))
const walk = (list, strong = 0.9) => list.flatMap(([at, chord]) => at % BAR === 0 ? [[at, LOW[chord], 2.6, strong], [at + 3, FIFTH[chord], 1, strong * 0.75]] : [[at, FIFTH[chord], 1.6, strong * 0.7], [at + 2, LOW[chord], 1.7, strong * 0.85]])
const hold = (list, pick, strong = 0.7) => { // Notes that stay are tied over.
  const out = []
  for (const [at, chord] of list) for (const note of pick(chord)) {
    const tied = out.find(one => one[1] === note && Math.abs(one[0] + one[2] - at) < 1e-6 && one[2] < 14)
    if (tied) tied[2] += 4; else out.push([at, note, 4, strong])
  }
  return out
}
const pad = (list, strong) => hold(list, chord => PAD[chord], strong)
const tones = (chord, low, high) => { const all = []; for (let note = low; note <= high; note++) if (UKE[chord].some(one => (note - one) % 12 === 0)) all.push(note); return all }
const ripple = (list, low, high, every = 1, strong = 0.6) => list.flatMap(([at, chord], i) => { // Up and down the chord.
  const all = tones(chord, low, high), out = []
  for (let k = 0; k < 4 / every; k++) { const n = i * 4 / every + k, round = 2 * all.length - 2, m = n % round; out.push([at + k * every, all[m < all.length ? m : round - m], 3, strong * (k % 2 ? 0.8 : 1)]) }
  return out
})
// 'x' is a stroke, 'X' a strong one, 'o' a soft one: a letter for every sixteenth.
export const beat = (from, to, text, pick = null) => {
  const out = []
  for (let bar = from; bar < to; bar++) [...text.replace(/ /g, '')].forEach((one, i, all) => {
    const strong = { X: 1, x: 0.75, o: 0.45 }[one]
    if (strong) out.push([bar * BAR + i * BAR / all.length, pick, 1, strong])
  })
  return out
}
const OSTINATO = { Am: [45, 45, 52, 45, 45, 53, 52, 48], F: [41, 41, 48, 41, 41, 50, 48, 45], G: [43, 43, 50, 43, 43, 52, 50, 47], C: [48, 48, 55, 48, 48, 57, 55, 52], Em: [40, 40, 47, 40, 40, 48, 47, 43], Dm: [50, 50, 57, 50, 50, 58, 57, 53],
  A: [45, 45, 52, 45, 45, 54, 52, 49], A7: [45, 45, 52, 45, 45, 55, 52, 49], D: [50, 50, 57, 50, 50, 59, 57, 54], 'A/C#': [49, 49, 52, 49, 49, 54, 52, 45], 'D/F#': [42, 42, 50, 42, 42, 52, 50, 45] }
const drive = (list, strong = 0.8, by = 0) => list.flatMap(([at, chord]) => [0, 1, 2, 3].map(k => { const n = at % BAR + k, note = OSTINATO[chord][n]; return [at + k, note + by, 0.9, strong * (n % 3 === 0 ? 1.15 : 0.75)] }))
const drive2 = (list, strong = 0.6, by = 12) => list.flatMap(([at, chord]) => Array.from({ length: 8 }, (_, k) => [at + k / 2, LOW[chord] + by + (k % 4 === 3 ? 7 : 0), 0.45, strong * (k % 2 ? 0.6 : 1)]))

const theme = (bar, strong) => line(bar, THEME, strong)
const title = [...theme(0, 0.8), ...line(8, ANSWER, 0.75)]
const pier = theme(0, 0.85), wood = line(9, WOOD, 0.85), storm = line(17, STORM, 0.9), climb = line(24, CLIMB, 0.95), arrive = line(26, ARRIVE, 1)
const calm = line(23, 'E4:3 G4:3 A4:2', 0.7) // The one light that is left between the two halves of the storm.

// --- The pieces: who plays what, into which layer, and how loud it is there in LUFS ---
// Layers of the run: `core` always sounds, `lead` has the tune, `warm` goes with the lanterns that are left, `glow` with the streak.
const part = (by, layer, loud, notes, more = {}) => ({ by, layer, loud, notes, ...more })
const quietEnd = list => list.filter(([at]) => at < 6.7 * BAR)
export const PIECES = {
  title: { seconds: 32, loops: true, parts: [
    part('guitar', 'all', -22.5, title), part('marimba', 'all', -29, up(line(8, ANSWER, 0.7), 0)),
    part('guitar', 'all', -27.5, picked(halves('title', 0, 16), 0.7)), part('basspizz', 'all', -28, walk(halves('title', 0, 16))),
    part('cellos', 'all', -33, hold(halves('title', 8, 16), chord => [PAD[chord][0]])), part('violas', 'all', -33, hold(halves('title', 8, 16), chord => [PAD[chord][1]])),
    part('harp', 'all', -33, [0, 32, 64, 96].flatMap(at => [60, 67, 72, 76, 79].map((note, i) => [at + i * 0.5, note, 6, 0.7]))),
    part('shaker', 'all', -37, beat(0, 16, 'x.o.x.oox.o.x.oo')), part('frame', 'all', -33, beat(0, 16, 'x.........o.....')),
    part('sea', 'all', -35, [[0, null, 128, 1]])] },
  run: { seconds: 61.5, parts: [
    // Market Pier: plucked and light. From 13.35 s the beat rests.
    part('guitar', 'lead', -20.5, pier), part('marimba', 'lead', -27, softer(pier, 0.8)),
    part('guitar', 'core', -25.5, [...strum(quietEnd(halves('run', 0, 7)), ISLAND), ...picked(halves('run', 7, 8), 0.5)]),
    part('basspizz', 'core', -24.5, [...walk(quietEnd(halves('run', 0, 7))), [56, 48, 6, 0.7]]),
    part('shaker', 'core', -33, beat(0, 6.5, 'x.o.X.oox.o.X.oo')), part('conga', 'core', -29, beat(0, 6.5, '....x.....x.x...')), part('frame', 'core', -28, beat(0, 6.5, 'X.....x...o.....')), part('claves', 'core', -37, beat(2, 6, 'x..x..x...x.x...')),
    part('violas', 'warm', -29, hold(halves('run', 0, 8), chord => [PAD[chord][1]])), part('cellos', 'warm', -29, hold(halves('run', 0, 8), chord => [PAD[chord][0]])),
    part('flute', 'warm', -29, line(4, 'E5:6 -:2 | F5:4 G5:4 | F5:4 G5:4 | E5:6 -:2', 0.7)),
    part('harp', 'glow', -24.5, ripple(quietEnd(halves('run', 0, 7)), 67, 91, 0.5), { loose: 0.016 }), part('glock', 'glow', -30, softer(only(up(pier, 12), 0, 7), 0.8), { loose: 0.022 }),
    part('sea', 'core', -33, [[0, null, 72, 1]], { ride: [[0, 0], [13, 0], [14, 4], [16, 2], [18, -30]] }),

    // Mangrove Cut: the same tune in the minor, on wood. It rests from 30.5 s.
    part('marimba', 'lead', -22, up(wood, 0)), part('balafon', 'lead', -24, softer(only(wood, 9, 16), 0.9)),
    part('balafon', 'core', -27.5, halves('run', 8, 15).flatMap(([at, chord]) => { const t = tones(chord, 57, 76); return at % BAR === 0 ? [[at, t[0], 1, 0.9], [at + 1, t[2], 1, 0.5], [at + 2.5, t[1], 1, 0.7]] : [[at - 0.5, t[3], 1, 0.7], [at + 1, t[2], 1, 0.6], [at + 2, t[1], 1, 0.8], [at + 3, t[2], 1, 0.5]] })),
    part('basspizz', 'core', -24, [...walk(halves('run', 8, 15)), [120, 40, 6, 0.7], [128, 45, 6, 0.6]]),
    part('slit', 'core', -25, [...beat(8, 15, 'X...............', 'Lo'), ...beat(8, 15, '......x...x..o..', 'Hi'), ...beat(8, 15, '............x...', 'Lo')]),
    part('logdrum', 'core', -29, beat(9, 15, '...x..o..x....xo')), part('shaker', 'core', -35, beat(8, 15.25, 'o.x.o.x.o.x.o.xo')), part('conga', 'core', -28, beat(10, 15, 'x..o....x..oo...')), part('block', 'core', -35, beat(11, 15, '....x.......x..o')),
    part('cellos', 'warm', -27, hold(halves('run', 8, 17), chord => [PAD[chord][0]])), part('violas', 'warm', -28, hold(halves('run', 8, 17), chord => [PAD[chord][1]])),
    part('horn', 'warm', -31, hold(halves('run', 13, 15), chord => [LOW[chord] + 12 > 62 ? LOW[chord] : LOW[chord] + 12])),
    part('harp', 'glow', -24.5, ripple(halves('run', 8, 15), 64, 88, 0.5), { loose: 0.016 }), part('handchime', 'glow', -29, only(up(wood, 0), 9, 15).filter(one => one[2] > 2), { loose: 0.022 }),
    part('frogs', 'core', -33, [[60, null, 80, 1]], { ride: [[0, -30], [15, -30], [17, 0], [30, 0], [31, 4], [33, 2], [35, -30]] }),
    part('cellotrem', 'core', -29, [[126, 45, 10, 0.5], [130, 52, 6, 0.9]], { ride: [[31, -12], [34, 2], [34.5, 0]] }),

    // Storm Wall: drums and low strings, and the tune in the horns. It rests from 45.4 s, with one voice left, and then it climbs.
    part('horn', 'lead', -20.5, [...up(storm, -12), ...up(climb, -12)], { sung: true }), part('violins', 'lead', -23.5, [...storm, ...climb], { sung: true }), part('marimba', 'lead', -28, softer([...up(storm, -12), ...up(climb, -12)], 0.9)),
    part('flute', 'lead', -24, up(calm, 12)),
    part('cellospic', 'core', -21.5, [...drive(halves('run', 17, 23).filter(([at]) => at < 180)), ...drive(halves('run', 24, 26))]),
    part('violaspic', 'core', -25, [...drive2(halves('run', 18, 23).filter(([at]) => at < 180)), ...drive2(halves('run', 24, 26))]),
    part('bass', 'core', -25, hold([...halves('run', 17, 23), ...halves('run', 23, 26)], chord => [LOW[chord] - (LOW[chord] > 47 ? 12 : 0)])),
    part('giant', 'core', -21.5, [...beat(17, 18, 'X.....x.....x...'), ...beat(18, 22, 'X..x..x...X.x.xx'), ...beat(22, 22.5, 'X..x..x.'), ...beat(24, 25, 'X.....x.....x...'), ...beat(25, 26, 'X..x..X..x..XxXX')]),
    part('tom', 'core', -25.5, [...beat(18, 22, '..x..x..x..x..x.'), ...beat(25, 26, 'x.xxx.xxx.xxxxxx')]), part('timpani', 'core', -24.5, [...halves('run', 17, 22), ...halves('run', 24, 26)].filter(([at]) => at % BAR === 0).map(([at, chord]) => [at, LOW[chord], 4, 0.9])),
    part('shaker', 'core', -33, [...beat(18, 22.5, 'xoxoXoxoxoxoXoxo'), ...beat(25, 26, 'xoxoXoxoxoxoXoxo')]),
    part('swell', 'core', -27, [[136 - 8, '2s', 8, 1], [208 - 16, '4s', 16, 1]], { ends: true }), part('crash', 'core', -27, [[136, null, 10, 0.7], [208, null, 12, 1]]),
    part('violas', 'warm', -25, hold([...halves('run', 17, 23), ...halves('run', 24, 26)], chord => [PAD[chord][1]], 0.8)), part('cellos', 'warm', -25, hold([...halves('run', 17, 26)], chord => [PAD[chord][0]], 0.8)),
    part('trumpet', 'warm', -28.5, hold([...halves('run', 19, 22), ...halves('run', 24, 26)], chord => [PAD[chord][1]], 0.7), { sung: true }),
    part('marimba', 'glow', -24.5, ripple([...halves('run', 17, 23).filter(([at]) => at < 180), ...halves('run', 24, 26)], 69, 88, 0.5, 0.8), { loose: 0.016 }), part('glock', 'glow', -29, [...only(up(storm, 12), 17, 22), ...up(climb, 12)], { loose: 0.022 }),
    part('storm', 'core', -31, [[132, null, 84, 1]], { ride: [[0, -30], [33, -30], [35, 0], [40, 2], [45, 1], [46, 4], [48.5, 2], [51, -2], [54, -30]] }),

    // Lantern Tower: everybody, in the major and a step higher than the pier.
    part('violins', 'lead', -21, arrive, { sung: true }), part('trumpet', 'lead', -25, arrive, { sung: true }), part('guitar', 'lead', -21.5, arrive), part('marimba', 'lead', -24.5, softer(arrive, 0.9)), part('glock', 'lead', -31, up(arrive, 12)),
    part('guitar', 'core', -22.5, strum(halves('run', 26, 31), ISLAND)), part('basspizz', 'core', -24, walk(halves('run', 26, 31))), part('cellospic', 'core', -24.5, drive(halves('run', 26, 31))),
    part('giant', 'core', -24, beat(26, 30, 'X.....x...x.x...')), part('conga', 'core', -25, beat(26, 31, '..x.x..xx...x.xx')), part('shaker', 'core', -31, beat(26, 31, 'xoxoXoxoxoxoXoxo')), part('clap', 'core', -31, beat(26, 30, '....x.......x...')), part('timpani', 'core', -26, [[208, 50, 6, 1], [224, 43, 6, 0.8], [232, 40, 3, 0.8], [236, 45, 6, 0.9]]),
    part('violas', 'warm', -24, hold(halves('run', 26, 31), chord => [PAD[chord][1]], 0.9)), part('cellos', 'warm', -24, hold(halves('run', 26, 31), chord => [PAD[chord][0]], 0.9)), part('horn', 'warm', -24, line(26, 'F#4:8 | F#4:4 E4:4 | G4:4 F#4:4 | G4:4 G4:4', 0.9), { sung: true }),
    part('harp', 'glow', -23, ripple(halves('run', 26, 31), 69, 93, 0.5, 0.8), { loose: 0.016 }), part('handchime', 'glow', -27, up(arrive.filter(one => one[2] > 2), 0), { loose: 0.022 }),
    part('sea', 'core', -33, [[204, null, 48, 1]], { ride: [[0, -30], [51, -30], [53, 0]] })] },
  // Delivered. The great chord comes at 0.8 s, when the flame is up in the tower, and the last one at 4.8 s, when everything is counted.
  home: { seconds: 9.3, starts: 3.2, parts: [
    part('harp', 'all', -24, [57, 61, 64, 67, 69, 73, 76, 79, 81, 85].map((note, i) => [-3.1 + i * 0.3, note, 5, 0.6 + i * 0.04])), part('swell', 'all', -27, [[-6, '1.5s', 6, 1]], { ends: true }),
    part('violins', 'all', -20.5, line(0, HOME, 1)), part('trumpet', 'all', -23, line(0, HOME, 1)), part('guitar', 'all', -24.5, [...line(0, HOME, 1), ...strum(halves('home', 0, 2), ISLAND), ...picked(halves('home', 2, 4), 0.6)]),
    part('horn', 'all', -24.5, line(0, 'F#4:8 | G4:4 G4:4 | F#4:8 | G4:8', 0.9)), part('violas', 'all', -25, hold(halves('home', 0, 4), chord => [PAD[chord][1]])), part('cellos', 'all', -25, hold(halves('home', 0, 4), chord => [PAD[chord][0]])),
    part('basspizz', 'all', -25, walk(halves('home', 0, 3))), part('giant', 'all', -25, [...beat(0, 2, 'X.....x...x.x...'), [16, null, 2, 1]]), part('timpani', 'all', -24, [[0, 50, 6, 1], [12, 45, 3, 0.8], [16, 50, 8, 1]]),
    part('crash', 'all', -26, [[0, null, 12, 1], [16, null, 12, 0.7]]), part('conga', 'all', -28, beat(0, 2, '..x.x..xx...x.xx')), part('glock', 'all', -29, [...up(line(0, HOME, 0.9), 12), [18, 90, 4, 0.5], [19, 93, 4, 0.45], [20, 98, 6, 0.5]]),
    part('harp', 'all', -27, [[16, 50, 8, 0.9], [16.3, 57, 8, 0.8], [16.6, 62, 8, 0.8], [16.9, 66, 8, 0.8], [17.2, 69, 8, 0.8], [17.5, 74, 8, 0.8], [24, 55, 8, 0.6], [25, 62, 8, 0.6], [26, 69, 8, 0.6], [27, 71, 8, 0.6]]), part('sea', 'all', -33, [[-3, null, 40, 1]])] },
  // Nearly. Warm, short, and it ends on a question.
  lost: { seconds: 6.2, parts: [
    part('guitar', 'all', -22, line(0, NEARLY, 0.75)), part('flute', 'all', -27, line(1, 'G5:6 -:2 | F5:4 B5:4', 0.6)), part('guitar', 'all', -27, picked(halves('lost', 0, 3), 0.6)),
    part('cellos', 'all', -28, hold(halves('lost', 0, 3), chord => [PAD[chord][0]])), part('violas', 'all', -28, hold(halves('lost', 0, 3), chord => [PAD[chord][1]])), part('basspizz', 'all', -28, [[0, 41, 6, 0.8], [8, 52, 6, 0.7], [16, 50, 3, 0.7], [20, 43, 3, 0.7]]),
    part('harp', 'all', -30, [[0, 53, 6, 0.7], [0.3, 60, 6, 0.7], [0.6, 69, 6, 0.7], [8, 64, 6, 0.6], [8.3, 67, 6, 0.6], [8.6, 76, 6, 0.6]]), part('sea', 'all', -33, [[0, null, 26, 1]])] }
}
export const LAYERS = ['core', 'lead', 'warm', 'glow']
// What the effects are tuned to: five notes that fit every chord of their place.
export const FIVES = { C: [67, 69, 72, 74, 76, 79, 81, 84], D: [69, 71, 74, 76, 78, 81, 83, 86] }
