// What the page says to somebody standing 2.5 m away, from the joints alone. The same joints as in jump.mjs.

export const SIGNS = Object.freeze({
  nobody: { text: 'Step into the picture', good: false },
  back: { text: 'Step back', good: false },
  nearer: { text: 'Come nearer', good: false },
  seen: { text: 'I see you', good: true },
  jump: { text: 'Jump!', good: true },
})

const FACE = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
const FEET = [27, 28, 29, 30, 31, 32]
const ROOM = 0.05 // Above the head, for the jump.
const EDGE = 0.01
const SMALLEST = 0.35 // Of the picture's height, from the nose to the feet.

// 'nobody', 'back', 'nearer' or 'good'. `width` is the picture's width in heights.
export function whereTheyStand(joints, width) {
  if (!joints || [11, 12].every(i => joints[i][2] < 0.5)) return 'nobody'
  const top = Math.min(...FACE.map(i => joints[i][1]))
  const bottom = Math.max(...FEET.map(i => joints[i][1]))
  const across = [11, 12, 23, 24, 27, 28].map(i => joints[i][0])
  const hidden = [23, 24, 27, 28].some(i => joints[i][2] < 0.5) || joints[0][2] < 0.5
  if (hidden || top < ROOM || bottom > 1 - EDGE || Math.min(...across) < EDGE || Math.max(...across) > width - EDGE) return 'back'
  if (bottom - top < SMALLEST) return 'nearer'
  return 'good'
}

// So the sign doesn't flicker: it changes once the new one has held for a moment.
export function createSign({ holdMs = 350, initial = 'nobody' } = {}) {
  let shown = initial
  let next = null
  let since = 0
  return {
    shown: () => shown,
    see(place, at) {
      if (place === shown) next = null
      else if (place !== next) { next = place; since = at }
      else if (at - since >= holdMs) { shown = place; next = null }
      return shown
    },
  }
}
