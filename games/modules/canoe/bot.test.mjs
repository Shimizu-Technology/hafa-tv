// How people play Canoe Race, for the harness in games/try and for the tests here. No tests in here.

import { bestLine, thumbFor } from './rules.mjs'

const CANOE_FIELDS = 5
const WAVE_FIELDS = 4

// How far ahead somebody looks, how sure their choice is, and how many looks (15 a second) until the next one.
const WAYS = {
  good: { far: 430, wobble: 15, every: 5 },
  normal: { far: 340, wobble: 50, every: 7 },
  wanders: { far: 340, wobble: 50, every: 7 },
  slow: { far: 260, wobble: 80, every: 11 },
  little: { far: 200, wobble: 130, every: 12 },
}

export default {
  length: [180, 255],
  slide: true,

  choose: ({ view }) => (view?.step === 'ready' && !view.ready ? ['ready', {}] : null),
  press: hand => hand.tap('.canoe-ready'),

  // The line they like best, a moment after they saw it. Their thumb is never quite where they mean it to be.
  steer({ frame, scene, state, id, me }) {
    const mine = state.canoes.findIndex(canoe => canoe.id === id)
    if (mine === -1) return null // They came late and wait for the next race.
    const way = WAYS[me.typeName] ?? WAYS.normal
    const random = () => me.pick(1_000) / 1_000
    me.looks = (me.looks ?? 0) + 1
    me.thumbs ??= []
    if (me.looks >= (me.nextLook ?? 0)) {
      me.nextLook = me.looks + way.every + me.pick(4)
      const at = mine * CANOE_FIELDS
      const cam = frame[1]
      const list = (flat, size, make) => Array.from({ length: flat.length / size }, (_, n) => make(flat.slice(n * size)))
      const reefs = list(scene.reefs, 4, ([x, d, w, r]) => ({ x, d, w, r }))
      const waves = me.knows() ? list(frame[3], WAVE_FIELDS, ([, x, up]) => ({ x, d: cam + up })) : []
      const to = bestLine({ x: frame[2][at], d: cam + frame[2][at + 1], reefs, waves }, random, way)
      const steps = Math.round((me.reactMs?.() ?? 300) / 1000 * 15)
      me.thumbs.push({ from: me.looks + steps, x: thumbFor(to) + (random() - 0.5) * way.wobble / 500 })
    }
    while (me.thumbs.length > 1 && me.thumbs[1].from <= me.looks) me.thumbs.shift()
    const thumb = me.thumbs[0]
    return thumb && thumb.from <= me.looks ? { x: thumb.x, y: 0, down: false } : null
  },
}
