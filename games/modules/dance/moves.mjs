// The moves, and which one comes when in each song. screen.js has the same tables for the dancer on the TV, because an old
// browser can't read this file, and moves.test.mjs checks that they are the same.
//
// A pose is [left hand x, y, right hand x, y, sway, bob, lift, spread], as the TV shows it: left is the left of the TV. All
// in hundredths of a torso, y down. The hands are measured from the middle between the shoulders, `sway` and `bob` say how
// far that middle is to the right and down. Only for drawing: lift -1 the right foot is up, 1 the left one. spread 1 feet apart.

const ROLL = [[-20, 45], [0, 48], [20, 10], [0, -28], [-20, -25], [0, 8], [20, 10], [0, 12]]

// [name, beats until it starts over, [beat, ...pose], ...]. A pose is reached on its beat.
export const MOVES = [
  ['Sway high', 4, [0, -88, -92, 24, -104, -16, 0, 0, 0], [2, -24, -104, 88, -92, 16, 0, 0, 0]],
  ['Clap high', 2, [0, -84, -66, 84, -66, 0, 8, 0, 0], [1, -9, -112, 9, -112, 0, -4, 0, 0]],
  ['Touch the sky', 4, [0, -46, 64, 92, -94, 8, -4, 0, 1], [2, -46, 64, -8, 60, -8, 8, 0, 1]],
  ['Roll arms', 4, ...ROLL.map(([x, y], i) => [i / 2, x, y, -x, [18, 0, -8, -4, 12, 40, 40, 44][i], 0, Math.round(y / 6), 0, 0])],
  ['Wave, wave', 4, [0, -104, -76, 57, 92, -10, 0, 0, 0], [0.5, -62, -98, 57, 92, -10, 0, 0, 0], [1, -104, -76, 57, 92, -10, 0, 0, 0],
    [2, -57, 92, 104, -76, 10, 0, 0, 0], [2.5, -57, 92, 62, -98, 10, 0, 0, 0], [3, -57, 92, 104, -76, 10, 0, 0, 0]],
  ['Shoulders', 2, [0, -48, 12, 48, 36, -28, 0, 0, 0], [1, -48, 36, 48, 12, 28, 0, 0, 0]],
  ['Step, touch', 4, [0, -66, 58, 30, 36, -46, 0, 0, 0], [1, -48, 20, 48, 20, -46, 4, -1, 0], [2, -30, 36, 66, 58, 46, 0, 0, 0], [3, -48, 20, 48, 20, 46, 4, 1, 0]],
  ['Punch up', 2, [0, -52, -108, 44, 18, -8, 0, 0, 0], [1, -44, 18, 52, -108, 8, 0, 0, 0]],
  ['Swim', 4, [0, -12, 8, 12, 8, 0, 6, 0, 0], [1, -16, -62, 16, -62, 0, -4, 0, 0], [2, -120, -34, 120, -34, 0, 0, 0, 0], [3, -104, 42, 104, 42, 0, 4, 0, 0]],
  ['Hula arms', 4, [0, -118, 10, -42, 24, 20, 4, 0, 0], [1, -112, -16, -36, 2, 24, 0, 0, 0], [2, 42, 24, 118, 10, -20, 4, 0, 0], [3, 36, 2, 112, -16, -24, 0, 0, 0]],
  ['Flap wings', 2, [0, -116, -46, 116, -46, 0, -6, 0, 0], [1, -104, 54, 104, 54, 0, 10, 0, 0]],
  ['Hi, and bow', 4, [0, -92, -66, 92, -66, 0, -4, 0, 0], [2, -56, 74, 56, 74, 0, 48, 0, 0]],
  ['Head, hips', 4, [0, -34, -76, 34, -76, 0, 0, 0, 0], [2, -46, 68, 46, 68, 0, 8, 0, 0]],
  ['Be a star', 2, [0, -98, -86, 98, -86, 0, -12, 0, 1], [1, -54, 90, 54, 90, 0, 10, 0, 0]],
  ['Big sun', 4, [0, -14, 62, 14, 62, 0, 8, 0, 0], [1, -116, 0, 116, 0, 0, 0, 0, 0], [2, -20, -112, 20, -112, 0, -6, 0, 0], [3, -116, 0, 116, 0, 0, 0, 0, 0]],
  ['Twist', 2, [0, -76, 44, 0, 44, 10, 4, 0, 1], [1, 0, 44, 76, 44, -10, 4, 0, 1]],
  // The last ones, that everybody holds.
  ['Hold it!', 1, [0, -112, -52, -28, -78, -14, 0, 0, 0]],
  ['Hold it!', 1, [0, -46, 64, 92, -94, 10, 0, 0, 1]],
  ['Hold it!', 1, [0, -92, -92, 92, -92, 0, 0, 0, 1]],
]
export const FIRST_POSE = 16
const [SWAY, CLAP, SKY, ROLLS, WAVE, SHOULDERS, STEP, PUNCH, SWIM, HULA, FLAP, BOW, HEAD, STAR, SUN, TWIST] = MOVES.keys()

const BAR = 4
const turned = (list, beats = 2 * BAR) => list.map(([id, flip = 0, apart = 0]) => [id, beats, flip, apart])
const DISCO_CHORUS = turned([[SKY, 0, 1], [ROLLS], [SKY, 1, 1], [CLAP]])

// slots: [move, beats, 1 when it's turned around, 1 when two people do it turned towards each other]. Two bars of music come
// first, where the dancer shows the first move and nothing counts, and the last one is held.
export const SONGS = [
  { name: 'island', bpm: 90, slots: [...turned([[SWAY], [HULA], [WAVE, 0, 1], [SUN]]), ...turned([[CLAP], [FLAP]]), ...turned([[STEP], [HULA, 1, 1]]), ...turned([[CLAP], [FLAP], [CLAP], [FLAP]]), [16, 8, 0, 1]] },
  { name: 'disco', bpm: 110, slots: [...turned([[STEP], [SHOULDERS], [TWIST], [HEAD]]), ...DISCO_CHORUS, ...turned([[BOW], [WAVE, 0, 1]]), ...DISCO_CHORUS, [17, 8, 0, 1]] },
  { name: 'party', bpm: 125, slots: [...turned([[TWIST], [SWIM], [PUNCH, 0, 1], [HEAD]]), ...turned([[STAR], [FLAP], [CLAP], [SWIM]]), ...turned([[BOW], [SHOULDERS]]), ...turned([[PUNCH, 0, 1], [HEAD]]),
    ...turned([[STAR], [FLAP], [STAR], [FLAP], [PUNCH, 0, 1], [CLAP], [PUNCH, 0, 1], [STAR]], BAR), [18, 8, 0, 0]] },
]
export const INTRO = 2 * BAR // Beats.

const smooth = t => t * t * (3 - 2 * t)

// Where the dancer is at this beat of a move. `flip`: turned around. `two`: beside somebody else, so never far to a side.
export function poseAt(id, beat, flip = 0, two = false) {
  const [, long, ...keys] = MOVES[id]
  const at = ((beat % long) + long) % long
  let i = keys.length - 1
  while (keys[i][0] > at) i -= 1
  const next = keys[(i + 1) % keys.length]
  const until = (i + 1 < keys.length ? next[0] : long) - at
  const part = until >= 1 ? 0 : smooth(1 - until / Math.min(1, until + at - keys[i][0]))
  const pose = keys[i].slice(1).map((from, n) => from + (next[n + 1] - from) * part)
  const [lx, ly, rx, ry, sway, bob, lift, spread] = flip ? [-pose[2], pose[3], -pose[0], pose[1], -pose[4], pose[5], -pose[6], pose[7]] : pose
  const near = x => (two ? Math.max(-90, Math.min(90, x)) : x)
  return [near(lx), ly, near(rx), ry, two ? sway * 0.6 : sway, bob, lift, spread]
}
