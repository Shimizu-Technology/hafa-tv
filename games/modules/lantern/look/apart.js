// What hangs over the way, and what stands beside it. Only the first may dissolve before it touches the eye: a wall that did would show the sea behind it.
import { BufferAttribute, BufferGeometry } from '../../../painting/three.js'
import { HALF } from '../../../painting/pier.js'

const HEAD = 2.0 // What hangs over the lanes hangs higher than this.
// One poured piece as two that share their points: [beside, over].
export function apart(geometry, { roadAt, grade }) {
  const at = geometry.attributes.position.array, all = geometry.index.array, wide = HALF - 0.2, side = new Int8Array(at.length / 3), lists = [[], []] // -1: left of the way, 1: right of it, 0: over it, 9: low.
  for (let i = 0, k = 0; i < side.length; i++, k += 3) { const x = at[k] - roadAt(-at[k + 2]); side[i] = at[k + 1] - grade(-at[k + 2]) < HEAD ? 9 : x < -wide ? -1 : x > wide ? 1 : 0 }
  for (let i = 0; i < all.length; i += 3) { // A beam from side to side has its points beside the way, but it hangs over it.
    const a = side[all[i]], b = side[all[i + 1]], c = side[all[i + 2]], over = a !== 9 && b !== 9 && c !== 9 && !(a !== 0 && a === b && b === c)
    lists[Number(over)].push(all[i], all[i + 1], all[i + 2])
  }
  return lists.map(list => {
    const one = new BufferGeometry()
    for (const [name, points] of Object.entries(geometry.attributes)) one.setAttribute(name, points)
    one.setIndex(new BufferAttribute(new all.constructor(list), 1)); one.boundingSphere = geometry.boundingSphere.clone()
    return one
  })
}
