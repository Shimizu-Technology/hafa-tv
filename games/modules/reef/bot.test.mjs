// How people play Reef Run, for the harness in games/try and rules.test.mjs. No tests in here.

const AIR = 1
const TURTLE = 8

export default {
  length: [90, 240],

  // One-button jump: returns { x: 0, y: 0, down: true } to tap/hold jump, or null to release.
  steer({ frame, scene, state, id, me }) {
    if (!frame || !scene) return null
    const i = state.runners.findIndex(r => r.id === id)
    if (i === -1) return null
    const [phase, , dist] = frame[0]
    const x = frame[1][i * 5]
    const y = frame[1][i * 5 + 1]
    const vy = frame[1][i * 5 + 2] / 10
    const flags = frame[1][i * 5 + 3]

    // Fun hop during 3-2-1 countdown (also keeps input active for trouble checks).
    if (phase === 0) {
      return me.chance(0.18) ? { x: 0, y: 0, down: true } : null
    }
    if (phase !== 1) return null

    // Continuing a held jump?
    if (me.holdLeft > 0) {
      me.holdLeft -= 1
      return { x: 0, y: 0, down: true }
    }

    const wx = dist + x
    const onTurtle = Boolean(flags & TURTLE)
    const inAir = Boolean(flags & AIR)

    // Turtle rider: tap to hop for passing shells!
    if (onTurtle) {
      const shells = scene.shells ?? []
      for (let s = 0; s < shells.length; s += 2) {
        const dx = shells[s] - wx
        if (dx > 10 && dx < 120 && shells[s + 1] < 390) {
          if (me.chance(me.typeName === 'slow' ? 0.35 : 0.65)) {
            me.holdLeft = shells[s + 1] < 300 ? 2 : 0
            return { x: 0, y: 0, down: true }
          }
        }
      }
      return me.chance(0.08) ? { x: 0, y: 0, down: true } : null
    }

    // Active runner: check nearest gap or hazard ahead.
    const lead = { good: 112, normal: 98, slow: 78, little: 108 }[me.typeName] ?? 95
    const missRate = { good: 0.02, normal: 0.14, slow: 0.28, little: 0.16 }[me.typeName] ?? 0.14
    const waveRatio = scene.waveRatio ?? 0.28

    let nearest = Infinity
    let needHigh = false

    const gaps = scene.gaps ?? []
    for (let g = 0; g < gaps.length; g += 2) {
      const gx = gaps[g]
      const gw = gaps[g + 1]
      const d = gx - wx
      if (d > -8 && d < nearest) {
        nearest = d
        needHigh = gw > 95
      }
    }

    const hazards = scene.hazards ?? []
    for (let h = 0; h < hazards.length; h += 2) {
      const kind = hazards[h]
      const baseX = hazards[h + 1]
      const hx = kind === 2 ? baseX - Math.max(0, dist - (baseX - 980)) * waveRatio : baseX
      const d = (hx - wx) / (kind === 2 ? 1 + waveRatio : 1)
      if (d > -10 && d < nearest) {
        nearest = d
        needHigh = kind !== 0
      }
    }

    if (nearest <= lead) {
      if (inAir) {
        // Mid-air flutter save when falling into danger!
        if (vy > 1 && me.knows()) return { x: 0, y: 0, down: true }
        return null
      }
      if (!me.chance(missRate)) {
        me.holdLeft = needHigh ? (me.typeName === 'good' ? 4 : 3) : 1
        return { x: 0, y: 0, down: true }
      }
    }

    // Occasional cheerful hop for high shells on open reef.
    if (!inAir && me.chance(me.typeName === 'little' ? 0.06 : 0.02)) {
      return { x: 0, y: 0, down: true }
    }
    return null
  },

  points(state, before) {
    if (!state || state.step !== 'count' || before?.step === 'count') return null
    const out = {}
    for (let i = 0; i < state.runners.length; i++) {
      const r = state.runners[i]
      const res = state.results[i]
      if (r.id !== null && res && res.points > 0) out[r.id] = res.points
    }
    return out
  },
}
