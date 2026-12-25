// How people play Reef Run, for the harness in games/try and rules.test.mjs. No tests in here.

const AIR = 1
const TURTLE = 8

export default {
  length: [90, 175],

  // One-button jump: returns { x: 0, y: 0, down: true } to tap/hold jump, or null to release.
  steer({ frame, scene, state, id, me }) {
    if (!frame || !scene) return null
    const i = state.runners.findIndex(r => r.id === id)
    if (i === -1) return null
    const [phase, secLeft, dist] = frame[0]
    const x = frame[1][i * 5]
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
        if (dx > 10 && dx < 115 && shells[s + 1] < 390) {
          if (me.chance(me.typeName === 'slow' ? 0.35 : 0.7)) {
            me.holdLeft = shells[s + 1] < 300 ? 2 : 0
            return { x: 0, y: 0, down: true }
          }
        }
      }
      return me.chance(0.08) ? { x: 0, y: 0, down: true } : null
    }

    // Estimate current reef scroll speed from run progress (25 s runs).
    const progress = Math.max(0, Math.min(1, (25 - secLeft - 5) / 20))
    const speed = scene.speed === 'gentle' ? 4.5 + 2.9 * progress : 5.6 + 4.6 * progress
    const waveRatio = scene.waveRatio ?? 0.28

    // Sweet-spot takeoff distance scales with current speed (~8.5 steps before obstacle center).
    const leadSteps = { good: 8.5, normal: 7.5, slow: 5.5, little: 8.0 }[me.typeName] ?? 7.5
    const lead = speed * leadSteps
    const missRate = { good: 0.02, normal: 0.16, slow: 0.32, little: 0.20 }[me.typeName] ?? 0.16

    let nearest = Infinity
    let nearestId = -1
    let needHigh = false

    const gaps = scene.gaps ?? []
    for (let g = 0; g < gaps.length; g += 2) {
      const gx = gaps[g]
      const gw = gaps[g + 1]
      const d = gx - wx
      if (d > -8 && d < nearest) {
        nearest = d
        nearestId = 1000 + g
        needHigh = gw > 90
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
        nearestId = h
        needHigh = kind !== 0
      }
    }

    if (nearest <= lead && nearestId !== me.skipId) {
      if (inAir) {
        // Mid-air flutter save when descending into danger!
        if (vy > 0.8 && me.knows()) return { x: 0, y: 0, down: true }
        return null
      }
      if (me.chance(missRate)) {
        me.skipId = nearestId
        return null
      }
      me.holdLeft = needHigh ? (me.typeName === 'good' ? 4 : me.typeName === 'slow' ? 1 : 3) : 1
      return { x: 0, y: 0, down: true }
    }

    // Good players also hop onto jellyfish and grab high shells when clear of hazards!
    if (!inAir && nearest > lead * 2.2) {
      const jellies = scene.jellies ?? []
      for (let j = 0; j < jellies.length; j += 2) {
        const dj = jellies[j] - wx
        if (dj > 15 && dj < speed * 9 && me.chance(me.typeName === 'good' ? 0.85 : 0.35)) {
          return { x: 0, y: 0, down: true }
        }
      }
      const shells = scene.shells ?? []
      for (let s = 0; s < shells.length; s += 2) {
        const ds = shells[s] - wx
        if (ds > 15 && ds < speed * 9 && shells[s + 1] < 350 && me.chance(me.typeName === 'good' ? 0.65 : 0.2)) {
          me.holdLeft = shells[s + 1] < 290 ? 2 : 0
          return { x: 0, y: 0, down: true }
        }
      }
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
