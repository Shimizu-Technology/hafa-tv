// When Lantern Run's sound begins, follows and stops, on a clock the test moves. Nothing here makes a sound: the audio is a list.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

const code = readFileSync(new URL('../audio.js', import.meta.url), 'utf8')
const settled = () => new Promise(resolve => setImmediate(resolve))

// A browser's audio as far as audio.js needs it. `now` is in seconds and only goes on by pass().
// `late`: files that only come when the test says so, by arrive().
async function room({ files = true, bus = true, options, late = [] } = {}) {
  const sources = [], timers = new Map(), asked = [], gains = [], waiting = new Map()
  let now = 10, timer = 0, on = bus
  const param = value => ({ value, last: value, setValueAtTime(to) { this.last = to }, linearRampToValueAtTime(to) { this.last = to }, setTargetAtTime() {}, cancelScheduledValues() {} })
  const node = more => ({ connect(to) { this.to = to }, disconnect() { this.to = null }, ...more })
  const audio = {
    get currentTime() { return now },
    createGain: () => { const one = node({ gain: param(1) }); gains.push(one); return one },
    createStereoPanner: () => node({ pan: param(0) }),
    createDynamicsCompressor: () => node(Object.fromEntries(['threshold', 'knee', 'ratio', 'attack', 'release'].map(name => [name, param(0)]))),
    createBufferSource: () => {
      const one = node({ playbackRate: param(1), start(at, from, long) { Object.assign(one, { at, from, end: at + (long ?? Infinity) }) }, stop(at = now) { one.end = Math.min(one.end, at) } })
      sources.push(one)
      return one
    }
  }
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
    HafaSound: { bus: () => on ? { audio, out } : null } }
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
    async arrive(name) { waiting.get(name)(); for (let i = 0; i < 20; i++) await settled() },
    gains: () => gains.filter(one => { while (one.to) one = one.to; return one === out }).length, // Those that still lead to the speaker.
    now: () => now,
    playing: () => sources.filter(one => one.at <= now && one.end > now).map(one => one.buffer.name).sort()
  }
}
const RUN = ['core', 'glow', 'lead', 'warm']

test('the title plays as soon as it is there, and the run takes over on its first beat', async () => {
  const one = await room()
  assert.equal(one.asked.length, 8)
  one.pass(200)
  assert.deepEqual(one.playing(), ['title'])
  one.pulse.reset(); one.pass(1000)
  assert.deepEqual(one.playing(), ['title'], 'softly under the counting')
  one.run(1000)
  assert.deepEqual(one.playing(), RUN)
})

test('a pause stops the music at once, and it goes on where the course is', async () => {
  const one = await room()
  one.pulse.reset(); one.run(5000)
  one.pass(330)
  assert.deepEqual(one.playing(), [])
  one.pass(4000)
  assert.deepEqual(one.playing(), [], 'and it stays quiet')
  one.run(100)
  assert.deepEqual(one.playing(), RUN)
  const again = one.sources.findLast(source => source.buffer.name === 'lead')
  assert.ok(Math.abs(again.from - 0.25 - 5) < 0.05, `from ${again.from}`)
})

test('it follows the clock of the course, and begins again only when it is really off', async () => {
  const one = await room(), starts = () => one.sources.filter(source => source.buffer.name === 'core').length
  one.pulse.reset(); one.run(3000)
  assert.equal(starts(), 1)
  one.from(3040); one.run(1000)
  assert.equal(starts(), 1, 'forty milliseconds are made up for on the way')
  one.from(9000); one.run(500)
  assert.equal(starts(), 2)
  assert.deepEqual(one.playing(), RUN)
})

test('leaving stops everything and gives the memory back', async () => {
  const one = await room()
  one.pulse.reset(); one.run(2000); one.player('finish'); one.pass(1000)
  assert.ok(one.playing().length > 0)
  one.player.close()
  assert.deepEqual(one.playing(), [])
  assert.equal(one.sources.filter(source => source.end > one.now()).length, 0, 'nothing waits to be played either')
  assert.equal(one.timers.size, 0)
  one.player('hit'); one.pass(100)
  assert.deepEqual(one.playing(), [])
  await one.audio.load() // Only because nothing was kept.
  assert.equal(one.asked.length, 16)
})

test('another game ends the last ending at once', async () => {
  for (const end of ['finish', 'out']) {
    const one = await room()
    one.pulse.reset(); one.run(2000); one.player(end); one.pass(3000)
    assert.ok(one.playing().length > 0, end)
    one.pulse.reset(); one.pass(450)
    assert.deepEqual(one.playing(), ['title'], end)
    assert.equal(one.sources.filter(source => source.at > one.now() && source.end > source.at).length, 0, `${end}: no fireworks from before`)
  }
})

test('while anybody still runs there is nothing of an ending, not even in a pause', async () => {
  for (const paused of [20, 100, 400, 700, 1200, 2000]) {
    const one = await room()
    one.pulse.reset(); one.run(5000); one.player('out'); one.run(paused)
    assert.deepEqual(one.playing().filter(name => name !== 'effects'), RUN, `${paused} ms after the first one's last lantern`)
    one.pass(3000)
    assert.deepEqual(one.playing(), [], `paused ${paused} ms after it`)
    one.run(300)
    assert.deepEqual(one.playing(), RUN)
    assert.ok(!one.sources.some(source => source.buffer.name === 'lost'), 'it was never even begun')
    one.player('out'); one.pass(900)
    assert.ok(one.playing().includes('lost'), 'until the other one is out as well')
  }
})

test('after the last lantern the ending comes, also when its word is late', async () => {
  for (const late of [0, 100, 400]) {
    const one = await room()
    one.pulse.reset(); one.run(5000); one.pass(late)
    const out = one.now()
    one.player('out'); one.pass(900)
    assert.deepEqual(one.playing().filter(name => name !== 'effects'), ['lost'], `${late} ms later`)
    assert.ok(Math.abs(one.sources.find(source => source.buffer.name === 'lost').at - out - 0.57) < 0.03, 'with the picture')
    one.pass(8000)
    assert.ok(one.playing().includes('title'), 'and then the title again, until somebody runs')
  }
})

test('on a slow TV each part of the music joins in when it has come, in step with the others', async () => {
  const one = await room({ late: ['lead', 'warm', 'glow'] }), last = name => one.sources.findLast(source => source.buffer.name === name)
  one.pulse.reset(); one.run(3000)
  assert.deepEqual(one.playing(), ['core'])
  for (const name of ['lead', 'warm', 'glow']) {
    await one.arrive(name); one.run(1500)
    assert.ok(one.playing().includes(name), name)
    const core = last('core'), mine = last(name)
    assert.ok(Math.abs((mine.from - mine.at) - (core.from - core.at)) < 0.02, `${name} is ${mine.from - mine.at - core.from + core.at} s off`)
  }
  assert.equal(one.sources.filter(source => source.buffer.name === 'core').length, 1, 'and nothing had to begin again')
  assert.deepEqual(one.playing(), RUN)
})

test('switched off and on again, the title is back, and a run has the lanterns and the streak it had', async () => {
  const one = await room()
  one.pass(300); one.sound(false); one.pass(200)
  assert.deepEqual(one.playing(), [])
  one.sound(true); one.pass(200)
  assert.deepEqual(one.playing(), ['title'])
  one.pulse.reset(); one.run(3000, { streak: 6 }); one.player('hit')
  const loud = () => Object.fromEntries(['warm', 'glow'].map(name => [name, one.sources.findLast(source => source.buffer.name === name).to.gain.last]))
  one.run(200, { streak: 6 }); one.pulse.tick(3200, 0, 3); one.pulse.tick(3220, 0, 6)
  const before = loud()
  one.sound(false); one.pass(100)
  one.player('hit') // Nobody hears it, and it counts.
  one.pulse.tick(3240, 0, 3); one.sound(true); one.pulse.tick(3260, 0, 3); one.from(3300); one.run(600, { streak: 3 })
  const after = loud()
  assert.ok(before.warm === 0.7 && before.glow === 1.5, JSON.stringify(before))
  assert.ok(after.warm === 0 && after.glow === 0.95, JSON.stringify(after))
  one.player('finish'); one.sound(false); one.pass(400); one.sound(true); one.pass(300)
  assert.deepEqual(one.playing(), ['title'], 'under the card')
})

test('an ending that is over leaves nothing behind', async () => {
  const one = await room()
  one.pulse.reset(); one.run(1000); one.pass(600); one.pulse.reset(); one.pass(1000)
  const before = one.gains()
  for (const end of ['finish', 'out', 'finish']) for (const long of [3000, 15000]) {
    one.from(0); one.run(1000); one.player(end); one.pass(long); one.pulse.reset(); one.pass(4000)
    assert.equal(one.gains(), before, `${end}, left after ${long} ms`)
  }
})

test('without its files, or with the sound off, the game goes on in silence', async () => {
  const none = await room({ files: false })
  none.pulse.reset(); none.run(1000); none.player('hit'); none.player('finish'); none.pass(1000); none.player.close()
  assert.equal(none.sources.length, 0)
  const off = await room({ bus: false })
  off.pulse.reset(); off.run(1000); off.player('hit')
  assert.equal(off.sources.length, 0)
  off.sound(true); off.run(500)
  assert.deepEqual(off.playing(), RUN, 'switched on in the middle')
  off.sound(false); off.pass(100)
  assert.deepEqual(off.playing(), [])
})

test('never more than twenty voices, whatever comes at once', async () => {
  const one = await room()
  one.pulse.reset(); one.run(1000, { streak: 6 })
  for (let i = 0; i < 60; i++) { for (const cue of ['hit', 'flare', 'streak', 'spark', 'step', 'land']) one.player(cue); one.pass(60); assert.ok(one.playing().length <= 20, `${one.playing().length}`) }
})

test('the ending is got ready a little at a time, and all before it is needed', async () => {
  const one = await room()
  one.pulse.reset(); one.run(1000)
  const before = one.sources.length, starts = one.now()
  one.player('finish')
  assert.ok(one.sources.length - before <= 3)
  let most = 0
  for (let k = 0; k < 20; k++) { const was = one.sources.length; one.pass(60); most = Math.max(most, one.sources.length - was) }
  assert.ok(most <= 4, `${most} in one go`)
  const party = one.sources.slice(before)
  assert.ok(party.length > 30)
  assert.ok(party.every(source => source.at > starts), 'none of them late')
})

test('no fireworks where things are to stay calm', async () => {
  const count = async options => { const one = await room({ options }); one.pulse.reset(); one.run(1000); one.player('finish'); one.pass(1100); return one.sources.length }
  assert.ok(await count({ steady: true }) < await count({}) - 10)
})
