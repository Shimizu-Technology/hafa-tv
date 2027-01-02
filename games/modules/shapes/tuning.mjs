// How hard Shape Up is, all of it in one place. ms, except where it says something else.

// A round is a level: ten walls, always the same ones, so that it can be learned. Get through ENOUGH of them and the next one opens. What a wall does on
// its way is a letter in a level's row:
//   .  nothing: it has its shape from the beginning
//   f  flip: the shape turns into its mirror image
//   l  late: it has a round window first, and the shape only comes then
//   m  move: one arm goes somewhere else
//   s  switch: it's another shape
//   g  golden: late, and then it's another one
// `time` is how much there is from then until the wall is there, as a share of TWISTS. That's what makes it hard: there's time to see it, to think and to
// move, or only just. What's new in a level comes with more time the first time (NEW).
export const LEVELS = [
  { walls: '...f.f.lfl', time: 0.84 },
  { walls: '..f.l.flfl', time: 0.74 },
  { walls: '..m.fl.mlm', time: 0.68 },
  { walls: '..l.mfl.ml', time: 0.63 },
  { walls: '..s.fl.sms', time: 0.60 },
  { walls: '.f.lsm.lfs', time: 0.56 },
  { walls: '.l.g.fsmlg', time: 0.53 },
  { walls: '.m.sflgmls', time: 0.50 },
  { walls: '.fls.gmlsg', time: 0.47 },
  { walls: '.slgmfsglg', time: 0.44 },
  { walls: '.gfslgmsgl', time: 0.40 },
  { walls: '.lsgflsgmg', time: 0.36 },
]
export const ENOUGH = 7
export const NEW = 1.5
export const KINDER = { losses: 3, level: 1 } // So often lost in a row, and it's a little kinder until they're through.

// Each twist: ms before the wall is there, and the shapes the wall may have by their place in look/shapes.js. 7 is the star, for people who stand.
export const TWISTS = {
  '.': { kind: '', from: [0, 1, 2, 3, 8, 9] },
  f: { kind: 'flip', lead: 2000, from: [2, 3, 4, 5, 8, 9, 10, 11] },
  l: { kind: 'late', lead: 1700, from: [2, 3, 4, 5, 6, 7, 8, 9, 10, 11] },
  m: { kind: 'move', lead: 1600, from: [0, 1] },
  s: { kind: 'switch', lead: 1700, from: [2, 3, 4, 5, 6, 8, 9, 10, 11] },
  g: { kind: 'golden', lead: 1600, from: [0, 1, 2, 3, 4, 5, 6, 7] },
}
export const STAR_FROM = 7 // From this wall on a star is sure to come where it can, if there was none and everybody stands.
export const DURATIONS = [7200, 7000, 6800, 7000, 6800, 6700, 6600, 6700, 6500, 7200] // From one wall to the next.
export const REACTION = 1850 // How much of that comes after the wall is there.
export const GOLDEN = 2300 // How long the golden wall shows its first shape.
export const LEAST = 500 // No shape comes later than this, whatever the rest says.
export const SHOWN = [1900, 900] // So long there's at least something to see of the wall first: a shape before it turns, the window before a shape.

// The paces to choose from, as in Lantern Run: how much time a shape gives, and how long it is from wall to wall, as shares of the above.
export const PACES = { easy: { time: 1.5, walls: 1.1 }, standard: { time: 1, walls: 1 }, fast: { time: 0.8, walls: 0.86 } }

// It follows each player, and never says so: the shape is the same for both, and only when it comes is their own. After so many misses in a row the next
// walls give more time, after so many Perfects in a row less. Each level is a share of the time. With two, every `behind` shapes that somebody is behind
// count as a level for them too, so that a child beside an adult has a chance.
// `keep`: so many levels at most go on into their next round of the evening. `alone`: so far it goes either way for
// somebody who plays alone, because there the level is what makes it harder.
export const FOLLOW = { misses: 2, perfects: 3, behind: 2, least: -4, most: 4, more: 1.5, less: 0.75, keep: 1, alone: 1 }

// The judge. A miss is for somebody who was there, saw the shape in time and didn't do it, never for a moment too early or too late.
export const BEFORE = 500 // The best of what somebody does counts, from so long before the wall is there
export const AFTER = 450 // until so long after it.
export const PREVIEW = 1500 // Who has seen the shape for less than this can't miss.
export const ON_TIME = 0 // A Perfect is also in time: whoever gets there later than so long after the wall is through.
export const DOUBT = 300 // But not if the camera's last look before that was longer ago than this.
export const WAIT = 1100 // So long it waits for a picture of them.
export const GAP = 700 // Not seen for so long: the wall comes again,
export const RETRY = 2200 // with at least so much time for it.

// How close is close enough, [Perfect, through].
export const ARM = [17.2, 33] // Degrees that an arm may be off.
export const LEAN = [7.8, 13] // Degrees of the trunk.
// An arm straight up: how far the hand is over the shoulder, in lengths of the trunk, and its direction between two angles. A hand at the head is through too.
export const UP = { rise: [0.51, 0.32], from: [-113, -132], to: [-54, -37] }
// Strong arms, in lengths of the trunk: how far out the elbow is, how far up the hand from there, and how far off to a side.
export const BENT = { out: [0.34, 0.23], up: [0.32, 0.20], drift: [0.32, 0.57] }
// The feet of a star: degrees of the upper and the lower leg, and how much these two may differ.
export const APART = { upper: 12, lower: 8, bend: 32 }
