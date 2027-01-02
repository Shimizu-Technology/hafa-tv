// How hard Shape Up is, all of it in one place. ms, except where it says something else.

// Which shapes each of the ten walls may have, by their place in look/shapes.js. 7 is the star, for people who stand.
export const WALLS = [
  [0, 1], [0, 1], [2, 3], [4, 5], [2, 3, 6],
  [4, 5, 6], [2, 3, 7], [2, 3, 4, 5, 6], [2, 3, 6, 7], [4, 5, 6, 7],
]
export const STAR_FROM = 8 // From this one on a star is sure to come, if there was none and everybody stands.
export const DURATIONS = [7600, 7400, 7200, 7000, 6800, 6600, 6400, 7000, 6000, 5800] // From one wall to the next.
export const REACTION = 1850 // How much of that comes after the wall is there.
export const CHANGE_WALL = 7 // This one changes its shape on the way,
export const CHANGE_LEAD = 3500 // and there's still so much time for the new one.

// The judge. A miss is for somebody who was there, saw the shape in time and didn't do it, never for a moment too early or too late.
export const BEFORE = 500 // The best of what somebody does counts, from so long before the wall is there
export const AFTER = 450 // until so long after it.
export const PREVIEW = 1500 // Who has seen the shape for less than this can't miss.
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
