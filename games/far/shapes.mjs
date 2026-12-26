// How list.mjs writes down what may leave the house, and the one function that copies by it.
//
// A shape is a leaf below, or a plain object of names and shapes. copy() makes a new value with what the shape names
// and nothing else. A name that isn't in the shape, or a value of another kind than it says, stays at home.

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const NOT_THIS = undefined

const leaf = fits => (value => (value === null || fits(value) ? value : NOT_THIS))

export const number = leaf(value => typeof value === 'number' && Number.isFinite(value))
export const flag = leaf(value => typeof value === 'boolean')
export const text = leaf(value => typeof value === 'string')
// Text somebody could have written, so never a long one.
export const words = most => leaf(value => typeof value === 'string' && [...value].length <= most)
export const player = leaf(value => typeof value === 'string' && /^p\d{1,9}$/.test(value))
export const oneOf = (...words) => leaf(value => words.includes(value))
export const playerOr = word => leaf(value => value === word || player(value) !== NOT_THIS)

const allNumbers = value => (Array.isArray(value) ? value.every(allNumbers) : Number.isFinite(value))
export const numbers = value => (Array.isArray(value) && allNumbers(value) ? value : NOT_THIS)

// What doesn't fit is null, so everything after it keeps its place.
export const list = shape => (value, who) =>
  (value === null ? null : Array.isArray(value) ? value.map(one => copy(shape, one, who) ?? null) : NOT_THIS)

// { p1: 3, p4: 0 }
export const byPlayer = shape => (value, who) => {
  if (!isObject(value)) return value === null ? null : NOT_THIS
  return Object.fromEntries(Object.entries(value)
    .filter(([id]) => player(id) !== NOT_THIS)
    .map(([id, one]) => [id, copy(shape, one, who)])
    .filter(([, one]) => one !== NOT_THIS))
}

// Somebody in the room, with `id` and `name`. The only place where a person's name gets through, and who() decides
// about each: a name, or null, and then the pages say "Lion".
export const person = shape => (value, who) => {
  const seat = copy({ id: player, ...shape }, value, who)
  return isObject(seat) && Object.hasOwn(value, 'name') ? { ...seat, name: who(value.id) } : seat
}

export function copy(shape, value, who) {
  if (typeof shape === 'function') return shape(value, who)
  if (!isObject(value)) return value === null ? null : NOT_THIS
  const out = {}
  for (const [name, inner] of Object.entries(shape)) {
    if (!Object.hasOwn(value, name)) continue
    const one = copy(inner, value[name], who)
    if (one !== NOT_THIS) out[name] = one
  }
  return out
}
