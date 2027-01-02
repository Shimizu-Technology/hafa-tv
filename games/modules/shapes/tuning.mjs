// How hard Shape Up is, all of it in one place. ms, except where it says something else.

// The ten walls. `from`: the shapes it may have, by their place in look/shapes.js. 7 is the star, for people who stand. `twist`: what it does on its way,
//   late    it has a round window first, and the shape only comes then
//   flip    the shape turns into its mirror image
//   move    one arm goes somewhere else
//   switch  it's another shape
//   golden  late, and then it's another one
// and `lead`: how long before the wall is there. That's what makes it hard: there's time to see it, to think and to move, or only just. Each twist comes with much
// time first, and with less later.
export const WALLS = [
  { from: [0, 1] },
  { from: [0, 1] },
  { from: [2, 3, 8, 9] },
  { from: [2, 3, 4, 5, 8, 9], twist: 'flip', lead: 2300 },
  { from: [2, 3, 6, 10, 11], twist: 'late', lead: 1800 },
  { from: [0, 1], twist: 'move', lead: 1500 },
  { from: [4, 5, 6, 7, 8, 9], twist: 'late', lead: 1250 },
  { from: [2, 3, 4, 5, 6, 10, 11], twist: 'switch', lead: 1050 },
  { from: [2, 3, 7, 8, 9, 10, 11], twist: 'late', lead: 950 },
  { from: [0, 1, 2, 3, 4, 5, 6, 7], twist: 'golden', lead: 950 },
]
export const STAR_FROM = 8 // From this one on a star is sure to come, if there was none and everybody stands.
export const DURATIONS = [7600, 7400, 7000, 7400, 7000, 7000, 6600, 7000, 6400, 8000] // From one wall to the next.
export const REACTION = 1850 // How much of that comes after the wall is there.
export const GOLDEN = 2300 // How long the golden wall shows its first shape.
export const SHOWN = [1900, 900] // So long there's at least something to see of the wall first: a shape before it turns, the window before a shape.

// The paces to choose from, as in Lantern Run: how much time a shape gives, and how long it is from wall to wall, as shares of the above.
export const PACES = { easy: { time: 1.5, walls: 1.1 }, standard: { time: 1, walls: 1 }, fast: { time: 0.8, walls: 0.86 } }

// It follows each player, and never says so: the shape is the same for both, and only when it comes is their own. After so many misses in a row the next
// walls give more time, after so many Perfects in a row less. Each level is a share of the time. With two, every `behind` shapes that somebody is behind
// count as a level for them too, so that a child beside an adult has a chance.
// `keep`: so many levels at most go on into their next round of the evening.
export const FOLLOW = { misses: 2, perfects: 3, behind: 2, least: -4, most: 4, more: 1.5, less: 0.75, keep: 1 }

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
