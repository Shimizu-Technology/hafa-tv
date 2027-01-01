// Pip, a big-eared harbour cub, modelled in clay: oilskin coat with a flaring hem, long scarf, letter bag, boots two sizes too large.
// Pip looks along +Z here. Everything is in metres; the soles stand on 0 and the top of the head is at 1.58.
import { Bone, BufferAttribute, BufferGeometry, Skeleton, Vector3 } from './three.js'
import { ball, bell, block, carve, egg, limb, melt, ring, skin, turn } from './sculpt.js'
import { clamp, mix, smooth, sheet, rod } from './mold.js'

// name, parent, place. All bones start out straight, so a turn of a bone is a turn around the body's own axes.
const SIDES = [['L', 1], ['R', -1]]
export const BONES = [
  ['hips', null, [0, 0.60, 0]], ['spine', 'hips', [0, 0.74, 0]], ['chest', 'spine', [0, 0.90, 0]], ['neck', 'chest', [0, 1.06, 0]], ['head', 'neck', [0, 1.11, -0.01]],
  ...SIDES.flatMap(([s, k]) => [
    [`arm${s}`, 'chest', [0.15 * k, 0.975, 0]], [`fore${s}`, `arm${s}`, [0.29 * k, 0.85, 0]], [`hand${s}`, `fore${s}`, [0.415 * k, 0.735, 0]],
    [`thigh${s}`, 'hips', [0.10 * k, 0.56, 0]], [`shin${s}`, `thigh${s}`, [0.105 * k, 0.33, 0]], [`foot${s}`, `shin${s}`, [0.108 * k, 0.10, -0.005]],
    [`ear${s}`, 'head', [0.155 * k, 1.47, -0.03]], [`tip${s}`, `ear${s}`, [0.235 * k, 1.66, -0.045]],
  ]),
  ['tuft', 'head', [0, 1.55, 0.03]],
  ['tail0', 'hips', [0, 0.635, -0.15]], ['tail1', 'tail0', [0, 0.625, -0.28]], ['tail2', 'tail1', [0, 0.645, -0.41]], ['tail3', 'tail2', [0, 0.70, -0.53]], ['tail4', 'tail3', [0, 0.78, -0.63]],
  ...Array.from({ length: 8 }, (_, i) => [`hem${i}`, 'spine', [Math.sin(i * Math.PI / 4) * 0.15, 0.80, Math.cos(i * Math.PI / 4) * 0.13]]),
  ...Array.from({ length: 6 }, (_, i) => [`long${i}`, i ? `long${i - 1}` : 'chest', [0.085, 1.07, -0.185 - i * 0.15]]),
  ...Array.from({ length: 5 }, (_, i) => [`short${i}`, i ? `short${i - 1}` : 'chest', [0.03, 1.055, -0.185 - i * 0.14]]),
  ['bag', 'chest', [0, 0.93, -0.17]],
]
const INDEX = Object.fromEntries(BONES.map(([name], i) => [name, i]))
export const placeOf = name => BONES[INDEX[name]][2]

export function makeSkeleton() {
  const bones = {}, list = []
  for (const [name, parent, at] of BONES) {
    const bone = new Bone(), from = parent ? placeOf(parent) : [0, 0, 0]
    bone.name = name
    bone.position.set(at[0] - from[0], at[1] - from[1], at[2] - from[2])
    bone.userData.rest = bone.position.clone()
    if (parent) bones[parent].add(bone)
    bones[name] = bone; list.push(bone)
  }
  return { bones, root: bones.hips, skeleton: new Skeleton(list) }
}

export const PART = { head: 0, ear: 1, coat: 2, paw: 3, shorts: 4, leg: 5, boot: 6, scarf: 7, bag: 8, tail: 9, nose: 10, strap: 11, brass: 12 }

const coatWide = (y, a) => {
  const t = clamp((y - 0.52) / 0.56)
  const wide = mix(0.315, 0.135, t ** 0.78) + 0.018 * smooth(0.80, 1.0, y) * (1 - smooth(1.0, 1.08, y))
  const low = smooth(0.80, 0.52, y)
  return wide + low * (0.014 * Math.sin(a * 6 + 0.6) + 0.008 * Math.sin(a * 11 + 2))
}

function solids() {
  const parts = []
  const add = (part, solid, low, high, cell, weigh) => parts.push({ part, low, high, cell, weigh, solid })
  const chain = (names, along) => p => { // Smoothly from one bone to the next along a line from 0 to names.length - 1.
    const k = clamp(along(p), 0, names.length - 1), i = Math.min(names.length - 1, Math.floor(k)), f = smooth(0.12, 0.88, k - i)
    return i >= names.length - 1 ? [[names[i], 1]] : [[names[i], 1 - f], [names[i + 1], f]]
  }

  // The head: a soft pear with cheeks, a small muzzle and tufts of fur at the sides.
  add(PART.head, melt(0.075,
    egg(0, 1.345, -0.01, 0.285, 0.245, 0.255), egg(0.13, 1.245, 0.065, 0.155, 0.125, 0.155), egg(-0.13, 1.245, 0.065, 0.155, 0.125, 0.155),
    egg(0, 1.245, 0.215, 0.098, 0.070, 0.085),
    limb([0.24, 1.25, 0.01], [0.355, 1.185, -0.045], 0.055, 0.006), limb([-0.24, 1.25, 0.01], [-0.355, 1.185, -0.045], 0.055, 0.006),
    limb([0.24, 1.20, 0.01], [0.315, 1.115, -0.03], 0.045, 0.006), limb([-0.24, 1.20, 0.01], [-0.315, 1.115, -0.03], 0.045, 0.006)),
  [-0.40, 1.02, -0.32], [0.40, 1.64, 0.36], 0.0155, () => [['head', 1]])
  add(PART.head, melt(0.03,
    limb([0.0, 1.53, 0.05], [0.055, 1.665, 0.035], 0.05, 0.007), limb([-0.02, 1.53, 0.03], [-0.05, 1.64, -0.02], 0.045, 0.006), limb([0.0, 1.54, 0.08], [0.015, 1.625, 0.14], 0.04, 0.006)),
  [-0.13, 1.45, -0.08], [0.13, 1.70, 0.19], 0.0125, p => [['tuft', smooth(1.55, 1.60, p[1])], ['head', 1 - smooth(1.55, 1.60, p[1])]])
  add(PART.nose, melt(0.02, egg(0, 1.284, 0.298, 0.036, 0.023, 0.020), egg(0, 1.272, 0.296, 0.016, 0.022, 0.016)), [-0.06, 1.23, 0.25], [0.06, 1.32, 0.34], 0.008, () => [['head', 1]])

  // Ears like sails. The cup faces forward and a little out.
  for (const [s, k] of SIDES) {
    const own = carve(0.02, melt(0.05, egg(0, 0.17, 0, 0.118, 0.205, 0.040), limb([0, 0.28, 0], [0, 0.435, -0.012], 0.055, 0.010), limb([0, -0.05, 0], [0, 0.08, 0], 0.06, 0.05)),
      melt(0.04, egg(0, 0.165, 0.042, 0.088, 0.165, 0.034), limb([0, 0.24, 0.042], [0, 0.375, 0.030], 0.030, 0.006)))
    const tilt = { rz: -0.40 * k, ry: 0.30 * k, rx: -0.06 }
    add(PART.ear, turn(own, 0.155 * k, 1.47, -0.03, tilt), [k > 0 ? 0.02 : -0.46, 1.37, -0.17], [k > 0 ? 0.46 : -0.02, 1.95, 0.12], 0.0125,
      p => { const t = smooth(1.58, 1.76, p[1]); return [[`ear${s}`, 1 - t], [`tip${s}`, t]] })
  }

  // The coat and its sleeves are one piece of clay, so the shoulders bend like cloth.
  const sleeve = k => melt(0.045, limb([0.13 * k, 0.975, 0], [0.285 * k, 0.855, 0], 0.088, 0.082), limb([0.285 * k, 0.855, 0], [0.395 * k, 0.755, 0], 0.080, 0.098))
  const cuff = k => limb([0.40 * k, 0.748, 0], [0.52 * k, 0.64, 0], 0.074, 0.080)
  let coat = melt(0.07, bell(coatWide, 0.52, 1.07, { deep: 0.90, soft: 0.022 }), sleeve(1), sleeve(-1))
  coat = melt(0.05, coat, egg(0, 1.045, -0.145, 0.165, 0.075, 0.085)) // The hood, folded down.
  coat = carve(0.016, coat, bell((y, a) => coatWide(y, a) - 0.030, 0.30, 0.76, { deep: 0.90, soft: 0.05 }))
  const roll = p => { const a = Math.atan2(p[0], p[2]); return Math.hypot(Math.hypot(p[0], p[2] / 0.90) - coatWide(0.55, a) + 0.010, (p[1] - 0.552) * 0.8) * 0.92 - 0.027 }
  const turnup = k => p => { // A thick roll at the end of the sleeve.
    const x = p[0] * k - 0.392, y = p[1] - 0.758, along = x * 0.744 - y * 0.668, up = x * 0.668 + y * 0.744
    return Math.hypot(Math.hypot(up, p[2]) - 0.082, along * 0.8) - 0.026
  }
  coat = carve(0.014, carve(0.014, coat, cuff(1)), cuff(-1))
  coat = melt(0.012, coat, roll, turnup(1), turnup(-1))
  const around = p => {
    const a = (Math.atan2(p[0], p[2]) / (Math.PI / 4) + 8) % 8, i = Math.floor(a), f = a - i
    return [[`hem${i}`, 1 - f], [`hem${(i + 1) % 8}`, f]]
  }
  add(PART.coat, coat, [-0.53, 0.49, -0.36], [0.53, 1.14, 0.36], 0.0140, p => {
    const side = p[0] > 0 ? 'L' : 'R', x = Math.abs(p[0])
    const along = ((x - 0.15) * 0.744 + (0.975 - p[1]) * 0.668) // Metres down the arm.
    const low = smooth(0.80, 0.55, p[1])
    const under = (x - 0.15) * 0.668 - (0.975 - p[1]) * 0.744 // How far below the middle of the sleeve.
    const arm = smooth(-0.045, 0.075, along) * smooth(0.10, 0.19, x) * smooth(-0.150, -0.085, under)
    const fore = smooth(0.13, 0.25, along)
    const body = [['spine', 1 - smooth(0.76, 0.92, p[1])], ['chest', smooth(0.76, 0.92, p[1])]]
    return [...body.map(([b, w]) => [b, w * (1 - arm) * (1 - low)]), ...around(p).map(([b, w]) => [b, w * low * (1 - arm)]),
      [`arm${side}`, arm * (1 - fore)], [`fore${side}`, arm * fore]]
  })

  for (const [s, k] of SIDES) {
    // A mitten of a paw with a thumb, closed a little, as one that carries something.
    add(PART.paw, melt(0.022, limb([0.36 * k, 0.785, 0], [0.43 * k, 0.722, 0], 0.050, 0.046), egg(0.462 * k, 0.690, 0.004, 0.058, 0.062, 0.054),
      limb([0.465 * k, 0.690, 0.025], [0.470 * k, 0.645, 0.046], 0.030, 0.026), limb([0.475 * k, 0.690, 0], [0.486 * k, 0.632, 0.014], 0.030, 0.026), limb([0.470 * k, 0.690, -0.025], [0.482 * k, 0.642, -0.024], 0.028, 0.024),
      limb([0.44 * k, 0.70, 0.035], [0.425 * k, 0.665, 0.070], 0.026, 0.022)),
    [k > 0 ? 0.30 : -0.57, 0.57, -0.10], [k > 0 ? 0.57 : -0.30, 0.86, 0.13], 0.0125, p => {
      const t = smooth(0.38, 0.45, Math.abs(p[0]))
      return [[`fore${s}`, 1 - t], [`hand${s}`, t]]
    })
    add(PART.shorts, melt(0.05, egg(0.088 * k, 0.56, 0, 0.125, 0.115, 0.135), bell(() => 0.108, 0.425, 0.55, { soft: 0.02 }) && limb([0.105 * k, 0.55, 0], [0.110 * k, 0.465, 0], 0.100, 0.103)),
      [k > 0 ? -0.07 : -0.25, 0.34, -0.19], [k > 0 ? 0.25 : 0.07, 0.72, 0.19], 0.018, p => {
        const t = smooth(0.60, 0.50, p[1]) * smooth(-0.02, 0.04, p[0] * k)
        return [['hips', 1 - t], [`thigh${s}`, t]]
      })
    add(PART.leg, limb([0.103 * k, 0.50, 0], [0.108 * k, 0.24, -0.004], 0.064, 0.054), [k > 0 ? 0.02 : -0.19, 0.16, -0.09], [k > 0 ? 0.19 : -0.02, 0.60, 0.09], 0.0165, p => {
      const t = smooth(0.40, 0.27, p[1])
      return [[`thigh${s}`, 1 - t], [`shin${s}`, t]]
    })
    // The boot: wide shaft with a rolled top, round toe, a thick sole.
    const x = 0.112 * k
    let boot = melt(0.05, limb([0.107 * k, 0.305, -0.008], [0.110 * k, 0.13, -0.012], 0.084, 0.080), egg(x, 0.085, 0.075, 0.094, 0.088, 0.135), egg(x, 0.07, -0.025, 0.084, 0.075, 0.10))
    boot = melt(0.014, boot, ring(0.107 * k, 0.335, -0.008, 0.080, 0.022))
    boot = carve(0.012, boot, limb([0.107 * k, 0.42, -0.008], [0.107 * k, 0.335, -0.008], 0.075, 0.066))
    boot = carve(0.010, boot, p => p[1] - 0.030)
    boot = melt(0.012, boot, p => { // The sole runs round the boot and sticks out.
      const u = (p[0] - x) / 0.098, w = (p[2] - 0.045) / 0.178
      const a = (Math.hypot(u, w) - 1) * 0.094 + 0.010, h = Math.abs(p[1] - 0.023) - 0.013
      return Math.hypot(Math.max(a, 0), Math.max(h, 0)) + Math.min(Math.max(a, h), 0) - 0.010
    })
    add(PART.boot, boot, [k > 0 ? -0.01 : -0.23, -0.02, -0.17], [k > 0 ? 0.23 : 0.01, 0.38, 0.25], 0.0135, p => {
      const t = smooth(0.19, 0.10, p[1])
      return [[`shin${s}`, 1 - t], [`foot${s}`, t]]
    })
  }

  add(PART.scarf, melt(0.03, ring(0, 1.095, 0.004, 0.142, 0.054, { tilt: 0.14 }), ring(0.005, 1.055, 0.0, 0.158, 0.046, { tilt: -0.12 }), egg(0.055, 1.072, -0.19, 0.060, 0.052, 0.045)),
    [-0.25, 0.96, -0.27], [0.25, 1.20, 0.25], 0.014, p => { const t = smooth(1.06, 1.12, p[1]); return [['chest', 1 - t * 0.7], ['neck', t * 0.7]] })

  const bag = melt(0.008, block(0, 0.795, -0.262, 0.135, 0.110, 0.058, 0.034),
    block(0, 0.842, -0.270, 0.144, 0.072, 0.064, 0.030))
  add(PART.bag, melt(0.02, bag, limb([-0.09, 0.915, -0.265], [0.09, 0.915, -0.265], 0.034, 0.034)), [-0.18, 0.65, -0.37], [0.18, 0.98, -0.17], 0.0125, () => [['bag', 1]])
  add(PART.brass, block(0, 0.772, -0.342, 0.022, 0.026, 0.012, 0.008), [-0.04, 0.73, -0.37], [0.04, 0.82, -0.31], 0.008, () => [['bag', 1]])

  const tail = [['tail0', 0.050], ['tail1', 0.088], ['tail2', 0.116], ['tail3', 0.112], ['tail4', 0.078]].map(([name, r]) => [...placeOf(name), r])
  tail.push([0, 0.90, -0.70, 0.006])
  add(PART.tail, melt(0.05, ...tail.slice(1).map((b, i) => limb(tail[i].slice(0, 3), b.slice(0, 3), tail[i][3], b[3])), limb([0.03, 0.80, -0.66], [0.07, 0.87, -0.72], 0.05, 0.006), limb([-0.02, 0.77, -0.67], [-0.05, 0.82, -0.75], 0.05, 0.006)),
    [-0.17, 0.46, -0.84], [0.17, 0.95, -0.08], 0.0165, chain(['tail0', 'tail1', 'tail2', 'tail3', 'tail4'], p => {
      const spots = ['tail0', 'tail1', 'tail2', 'tail3', 'tail4'].map(placeOf)
      let best = 0, near = 9
      for (let i = 0; i < spots.length - 1; i++) {
        const a = spots[i], b = spots[i + 1], dy = b[1] - a[1], dz = b[2] - a[2]
        const t = clamp(((p[1] - a[1]) * dy + (p[2] - a[2]) * dz) / (dy * dy + dz * dz)), d = Math.hypot(p[1] - a[1] - dy * t, p[2] - a[2] - dz * t)
        if (d < near) { near = d; best = i + t }
      }
      return best
    }))
  return parts
}

// Cloth of the scarf and the strap of the bag, which are surfaces rather than solids.
function cloths() {
  const out = []
  const tails = [['long', 6, 0.155, 0.88, 0.085, 1.07, 0.135, 1], ['short', 5, 0.145, 0.68, 0.03, 1.055, 0.120, -1]]
  for (const [name, bones, gap, length, x, y, wide, hand] of tails) {
    void gap
    const step = placeOf(`${name}0`)[2] - placeOf(`${name}1`)[2]
    const width = v => wide * (0.55 + 0.55 * smooth(0, 0.35, v) + 0.12 * v) * (v > 0.999 ? 1 : 1)
    const face = sign => sheet((u, v) => {
      const end = 0.055 * (1 - Math.abs(u * 2 - 1) * 2) * smooth(0.8, 1, v) // A notch at the end.
      const thick = 0.010 * Math.sqrt(Math.max(0, 1 - (u * 2 - 1) ** 4)) + 0.002
      // The cloth twists on its way out, so that from behind one sees its breadth and not its edge.
      const twist = hand * (0.25 + 0.85 * smooth(0, 0.6, v)), across = (u - 0.5) * width(v), out2 = sign * thick + 0.016 * Math.sin(u * 7 + v * 3) * smooth(0, 0.3, v)
      return [x + out2 * Math.cos(twist) + across * Math.sin(twist), y + across * Math.cos(twist) - out2 * Math.sin(twist), -0.17 - v * length + end]
    }, 10, 30, { flip: sign < 0 })
    for (const sign of [1, -1]) out.push({ part: PART.scarf, ...face(sign), weigh: p => {
      const k = clamp((-0.185 - p[2]) / step, 0, bones - 1), i = Math.floor(k), f = smooth(0.05, 0.95, k - i)
      return i >= bones - 1 ? [[`${name}${bones - 1}`, 1]] : [[`${name}${i}`, 1 - f], [`${name}${i + 1}`, f]]
    } })
  }
  // Over the right shoulder, across the chest to the left hip, and back up.
  const points = []
  for (let i = 0; i <= 28; i++) {
    const t = i / 28 * Math.PI * 2, y = 0.865 + 0.165 * Math.cos(t), a = Math.sin(t)
    const wide = coatWide(y, 0) + 0.010, side = -Math.cos(t) * 0.72
    points.push([side * wide, y, a * Math.sqrt(Math.max(0, 1 - side * side)) * wide * 0.93])
  }
  const strap = rod(points, (_, a) => 0.0085 + 0.013 * Math.abs(Math.cos(a)), 6, 56)
  out.push({ part: PART.strap, ...strap, weigh: p => { const t = smooth(0.76, 0.92, p[1]); return [['spine', 1 - t], ['chest', t]] } })
  return out
}

// One skinned surface for all of Pip. It takes a fraction of a second to make and is shared by both runners.
export function makeBody() {
  const p = [], n = [], i = [], part = [], index = [], weight = []
  const pour = (piece, id, weigh) => {
    const base = p.length / 3
    for (const one of piece.p) p.push(one)
    for (const one of piece.n) n.push(one)
    for (const one of piece.i) i.push(one + base)
    for (let k = 0; k < piece.p.length; k += 3) {
      part.push(id)
      const all = weigh([piece.p[k], piece.p[k + 1], piece.p[k + 2]]).filter(([, w]) => w > 1e-3).sort((a, b) => b[1] - a[1]).slice(0, 4)
      const sum = all.reduce((total, [, w]) => total + w, 0) || 1
      for (let j = 0; j < 4; j++) { index.push(all[j] ? INDEX[all[j][0]] : 0); weight.push(all[j] ? all[j][1] / sum : 0) }
    }
  }
  for (const one of solids()) pour(skin(one.solid, one.low, one.high, one.cell), one.part, one.weigh)
  for (const one of cloths()) pour(one, one.part, one.weigh)
  const g = new BufferGeometry()
  g.setAttribute('position', new BufferAttribute(new Float32Array(p), 3))
  g.setAttribute('normal', new BufferAttribute(new Float32Array(n), 3))
  g.setAttribute('aPart', new BufferAttribute(new Float32Array(part), 1))
  g.setAttribute('skinIndex', new BufferAttribute(new Uint16Array(index), 4))
  g.setAttribute('skinWeight', new BufferAttribute(new Float32Array(weight), 4))
  g.setIndex(new BufferAttribute(new Uint32Array(i), 1))
  return g
}
void ball; void Vector3
