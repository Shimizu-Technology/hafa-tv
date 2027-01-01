// A browser's audio as far as audio.js needs it, for tests, on a clock the test moves. Nothing here makes a sound: the audio is a list.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { GAME, pieceOf } from './piece.mjs'

const code = readFileSync(join(GAME, 'audio.js'), 'utf8')
const settled = () => new Promise(resolve => setImmediate(resolve))

// `now` is in seconds and only goes on by pass(). `late`: files that only come when the test says so, by arrive().
// `music`: another piece than the game's own, as in piece.mjs. `early`: HafaSound.early. `says`: what this browser tells about its sound.
export async function room({ files = true, bus = true, options, late = [], music = pieceOf().music, early = 0, says = {} } = {}) {
  const sources = [], timers = new Map(), asked = [], gains = [], waiting = new Map()
  let now = 10, timer = 0, on = bus
  const param = value => ({ value, last: value, steps: [], setValueAtTime(to, at) { this.last = to; this.steps.push([at, to]) }, linearRampToValueAtTime(to) { this.last = to }, setTargetAtTime() {}, cancelScheduledValues() {} })
  const node = more => ({ connect(to) { this.to = to }, disconnect() { this.to = null }, ...more })
  const audio = Object.assign({
    get currentTime() { return now },
    createGain: () => { const one = node({ gain: param(1) }); gains.push(one); return one },
    createStereoPanner: () => node({ pan: param(0) }),
    createDynamicsCompressor: () => node(Object.fromEntries(['threshold', 'knee', 'ratio', 'attack', 'release'].map(name => [name, param(0)]))),
    createBufferSource: () => {
      const one = node({ playbackRate: param(1), start(at, from, long) { Object.assign(one, { at, from, end: at + (long ?? Infinity) }) }, stop(at = now) { one.end = Math.min(one.end, at) } })
      sources.push(one)
      return one
    }
  })
  for (const [name, value] of Object.entries(says)) audio[name] = value
  const out = node()
  class Offline {
    constructor(_, length, rate) { this.rate = rate }
    decodeAudioData(data, done) { const sound = new Float32Array(this.rate); sound[this.rate / 10] = 0.5; done({ name: data, sampleRate: this.rate, getChannelData: () => sound }) }
  }
  class Request {
    open(_, address) { this.address = address }
    send() {
      const name = /(\w+)\.m4a/.exec(this.address)[1], come = () => { Object.assign(this, { status: files ? 200 : 404, response: files ? name : '' }); this.onload() }
      asked.push(this.address)
      if (late.includes(name)) waiting.set(name, come); else come()
    }
  }
  const window = { OfflineAudioContext: Offline, performance: { now: () => now * 1000 }, setInterval: (run, ms) => { timers.set(++timer, { run, ms, next: now * 1000 + ms }); return timer }, clearInterval: id => timers.delete(id),
    HafaSound: { early, bus: () => on ? { audio, out } : null } }
  runInNewContext(`window.HafaLanternMusic = ${JSON.stringify(music)}`, { window })
  runInNewContext(code, { window, XMLHttpRequest: Request, Promise, Math, Float32Array })
  const player = window.HafaLanternAudio.player(options), pulse = window.HafaLanternAudio.pulse(player)
  await settled(); await settled()
  const pass = ms => { for (let k = 0; k < ms; k += 10) { now += 0.01; for (const one of sources) if (!one.over && one.end <= now) { one.over = true; one.onended?.() } for (const one of timers.values()) if (now * 1000 >= one.next) { one.next += one.ms; one.run() } } }
  let clock = 0
  return {
    audio: window.HafaLanternAudio, player, pulse, sources, timers, asked, pass,
    run(ms, { streak = 0, lanterns } = {}) { for (let k = 0; k < ms; k += 20) { pulse.tick(clock, 0, streak, false, lanterns); pass(20); clock += 20 } },
    from(ms) { clock = ms },
    sound(what) { on = what },
    window,
    async arrive(name) { waiting.get(name)(); for (let i = 0; i < 20; i++) await settled() },
    gains: () => gains.filter(one => { while (one.to) one = one.to; return one === out }).length, // Those that still lead to the speaker.
    now: () => now,
    // Where the music of the run is, in seconds of the course, by what was asked of its recording. null: there's none.
    heard() {
      const one = sources.findLast(source => source.at <= now && source.end > now && source.buffer.name === window.HafaLanternMusic.run.layers[0].file)
      if (!one) return null
      let at = one.at, pos = one.from - 0.25, rate = 1
      for (const [when, to] of one.playbackRate.steps) if (when <= now) { pos += Math.max(0, when - at) * rate; at = Math.max(at, when); rate = to }
      return pos + (now - at) * rate
    },
    playing: () => sources.filter(one => one.at <= now && one.end > now).map(one => one.buffer.name).sort()
  }
}
