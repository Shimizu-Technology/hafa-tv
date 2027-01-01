// The shelf every screen shows the games on, and the moment before a game. Both come out of game.json, so
// a new game needs no line anywhere else.

export const GROUPS = Object.freeze(['little', 'everyone', 'grown'])

// How whoever is in front of the camera takes part: side by side, or one after the other.
export const WAYS_TO_PLAY = Object.freeze(['at-a-time', 'turns'])

const usesCamera = ({ body, camera }) => Boolean(body || camera)

// What every screen says about a game, in the same words: what it's played with, for how many, and whether it's any fun
// alone. In front of a camera a few play and the rest cheer, so there it's never "1 to 8 players".
// `goal` is the line that says what one does in it.
//   { uses: 'camera', count: '1 or 2', plays: '1 or 2 at a time', alone: true, goal: 'Pop the bubbles with your hands!' }
export function factsOf(game, seats) {
  const [least, most] = game.plays ? [1, game.plays.most] : [game.min, seats]
  const count = least === most ? `${least}` : `${least} ${most === least + 1 ? 'or' : 'to'} ${most}`
  const plays = !game.plays ? `${count} players` : game.plays.how === 'turns' ? `${count}, take turns` : `${count} at a time`
  return { uses: usesCamera(game) ? 'camera' : 'phones', count, plays, alone: game.alone === true, goal: game.goal }
}

// The ones with the camera first. Then by group, in it by the game's own number, and by title where two took the same one.
export const byPlace = (a, b) =>
  usesCamera(b) - usesCamera(a) || GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group) || a.order - b.order || (a.title < b.title ? -1 : 1)

// What a house plays, { bubbles: [3, 17] }: how often, and a number that's higher the later it was. Kept with the people of
// the house (people.mjs), and nowhere else.
export function playedOnce(played, id) {
  const last = Math.max(0, ...Object.values(played).map(([, at]) => at))
  return { ...played, [id]: [(played[id]?.[0] ?? 0) + 1, last + 1] }
}

// "Again?" is at the top of every list of games: the last one, and then whatever was played most.
const MOST_AGAIN = 4
export function againOf(played, games) {
  const known = Object.entries(played ?? {}).filter(([id]) => games.has(id)).sort(([, [, a]], [, [, b]]) => b - a)
  const [last, ...others] = known
  return last ? [last, ...others.sort(([, [a]], [, [b]]) => b - a)].slice(0, MOST_AGAIN).map(([id]) => id) : []
}

// How a picture may move in the moment before a game. Both pages have an animation for each: howto-move-….
export const HOW_TO_MOVES = Object.freeze([
  'still', 'bob', 'sway', 'glide', 'cross', 'drop', 'hop', 'turn', 'grow', 'blink', 'bump-left', 'bump-right',
])

// A phone and the thumb that taps on it. `how-phone-…` in games/art says what's on the phone.
export const phoneHowTo = (shows, x, y) => [
  { picture: `how-phone-${shows}`, size: 92, x: 50, y: 50, move: 'still' },
  { picture: 'how-thumb', size: 36, x, y, move: 'bob' },
]

// A game that brings no drawing gets its icon on a phone, and a thumb on the button.
function plainHowTo(icon) {
  const [phone, thumb] = phoneHowTo('tap', 64, 82)
  return [phone, { picture: icon, size: 32, x: 50, y: 34, move: 'grow' }, thumb]
}

// The moving drawing with the addresses of its pictures. A name without an ending is one from games/art.
export function howToPictures({ id, icon, howTo = plainHowTo(icon) }) {
  return howTo.map(({ picture, ...place }) =>
    ({ src: picture.endsWith('.svg') ? `/games/${id}/${picture}` : `/art/${picture}.svg`, ...place }))
}
