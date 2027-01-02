// The shapes of Shape Up, once for everything: rules.mjs measures them, the wall is cut after them, and the stars hang where they say.
// A star lights up when the rules count its part, and never for anything else.

// Left is the player's left on the TV. [left arm, right arm, lean, legs]: an arm turns down from straight out, the lean from upright to the right, the legs apart.
export const SHAPES = [
  [-89, -89, 0, 0], // Arms up
  [0, 0, 0, 0], // Arms wide
  [-89, 0, 0, 0], // One up, one out
  [0, -89, 0, 0],
  [-18, 78, -21, 0], // Lean toward the outstretched arm
  [78, -18, 21, 0],
  [-27, -27, 0, 0], // Strong arms, elbows out and fists up
  [-36, -36, 0, 22], // Star, both feet down
  [-42, 42, 0, 0], // Slide: both arms in one slanting line
  [42, -42, 0, 0],
  [-89, 42, 0, 0], // Disco: one up, the other one low
  [42, -89, 0, 0],
]
export const NONE = -1 // No shape yet: the wall has a round window, and whoever is behind it can be seen.
export const STRONG_ARMS = 6
export const STAR = 7

// What a shape can turn into. Its mirror image, if it isn't its own:
const same = (a, b) => a.every((n, i) => n === b[i])
export const flipOf = id => SHAPES.findIndex(([left, right, lean, legs]) => same([right, left, -lean || 0, legs], SHAPES[id]))
// how far the arms go from one to the other,
const ways = (a, b) => [0, 1].map(i => Math.abs(SHAPES[a][i] - SHAPES[b][i]))
// those with one arm somewhere else, and nothing but that,
const isPlain = id => id !== STRONG_ARMS && !SHAPES[id][2] && !SHAPES[id][3]
export const movesOf = id => SHAPES.map((_, to) => to).filter(to => isPlain(id) && isPlain(to) && Math.min(...ways(id, to)) === 0 && Math.max(...ways(id, to)) >= 80)
// and those that are clearly something else.
export const othersOf = id => SHAPES.map((_, to) => to).filter(to => to !== id && ways(id, to)[0] + ways(id, to)[1] >= 80)

// What counts in a shape: both arms, and for some the trunk or the legs too. They are the bits of a row's mask (rules.mjs), and `joints`
// are where the stars of each hang: 0 the head, 5 and 6 the hands, 11 and 12 the feet.
export const LEFT_ARM = 1, RIGHT_ARM = 2, TRUNK_OR_LEGS = 4
const ARMS = [{ bit: LEFT_ARM, joints: [5] }, { bit: RIGHT_ARM, joints: [6] }]
export const partsOf = id => (SHAPES[id][2] ? [...ARMS, { bit: TRUNK_OR_LEGS, joints: [0] }] : id === STAR ? [...ARMS, { bit: TRUNK_OR_LEGS, joints: [11, 12] }] : ARMS)

// What was missing after a miss, in a word or two. The legs of a star never cost anybody the wall.
export function missing(id, mask) {
  const left = !(mask & LEFT_ARM), right = !(mask & RIGHT_ARM)
  return left && right ? 'Both arms' : left ? 'Left arm' : right ? 'Right arm' : SHAPES[id][2] && !(mask & TRUNK_OR_LEGS) ? 'Lean more' : null
}

export const NAMES = ['Arms up', 'Arms wide', 'One arm up', 'One arm up', 'Lean over', 'Lean over', 'Strong arms', 'Star', 'Slide', 'Slide', 'Disco', 'Disco']
