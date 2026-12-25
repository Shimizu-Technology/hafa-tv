// The shelf every screen shows the games on, and the moment before a game. Both come out of game.json, so
// a new game needs no line anywhere else.

export const GROUPS = Object.freeze(['little', 'everyone', 'grown'])

// By group, in it by the game's own number, and by title where two games took the same one.
export const byPlace = (a, b) =>
  GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group) || a.order - b.order || (a.title < b.title ? -1 : 1)

// How a picture may move in the moment before a game. Both pages have an animation for each: howto-move-….
export const HOW_TO_MOVES = Object.freeze([
  'still', 'bob', 'sway', 'glide', 'cross', 'drop', 'hop', 'turn', 'grow', 'blink', 'bump-left', 'bump-right',
])

// A game that brings no drawing gets its icon, with three players looking forward to it.
const plainHowTo = icon => [
  { picture: icon, size: 70, x: 50, y: 38, move: 'bob' },
  { picture: 'avatar-01', size: 22, x: 22, y: 86, move: 'hop' },
  { picture: 'avatar-05', size: 22, x: 50, y: 86, move: 'hop', later: true },
  { picture: 'avatar-08', size: 22, x: 78, y: 86, move: 'hop' },
]

// The moving drawing with the addresses of its pictures. A name without an ending is one from games/art.
export function howToPictures({ id, icon, howTo = plainHowTo(icon) }) {
  return howTo.map(({ picture, ...place }) =>
    ({ src: picture.endsWith('.svg') ? `/games/${id}/${picture}` : `/art/${picture}.svg`, ...place }))
}
