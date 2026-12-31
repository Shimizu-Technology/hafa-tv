// How loud things are on the TV, all measured the same way: the TV's own sounds (games/live/sound.js) and the files of the
// games with the storybook look, in the browser that plays them. For games/storybook/loudness.test.mjs.
//
// `loud` is the loudest 400 ms of a sound as an ear hears it (ITU-R BS.1770, in LUFS), so a short click isn't as loud as a
// long chord with the same peak. `peak` is in dBFS.

import { readFileSync } from 'node:fs'

const read = name => readFileSync(new URL(name, import.meta.url), 'utf8')

/* c8 ignore start: this runs in the browser. */
function inPage() {
  const RATE = 48_000
  // The two filters of the standard: what an ear hears less, and what a head makes louder.
  async function measured(seconds, channels, play) {
    const audio = new OfflineAudioContext(channels * 2, Math.ceil(seconds * RATE), RATE)
    const both = audio.createChannelMerger(channels * 2)
    const out = audio.createGain()
    out.channelCount = channels
    out.channelCountMode = 'explicit'
    const low = audio.createBiquadFilter()
    Object.assign(low, { type: 'highpass' }).frequency.value = 38
    low.Q.value = -6
    const shelf = audio.createBiquadFilter()
    Object.assign(shelf, { type: 'highshelf' }).frequency.value = 1_500
    shelf.gain.value = 4
    out.connect(low).connect(shelf)
    const [plain, heard] = [audio.createChannelSplitter(channels), audio.createChannelSplitter(channels)]
    out.connect(plain)
    shelf.connect(heard)
    for (let i = 0; i < channels; i++) { plain.connect(both, i, i); heard.connect(both, i, channels + i) }
    both.connect(audio.destination)
    await play(audio, out)
    const buffer = await audio.startRendering()
    const all = Array.from({ length: channels * 2 }, (_, i) => buffer.getChannelData(i))
    const peak = all.slice(0, channels).reduce((most, data) => data.reduce((top, v) => Math.max(top, Math.abs(v)), most), 0)
    // One loudspeaker or two: a sound with one channel comes out of both.
    const twice = channels === 1 ? 2 : 1
    const STEP = RATE / 40
    const power = new Float64Array(Math.ceil(buffer.length / STEP) + 16)
    for (const data of all.slice(channels)) for (let i = 0; i < data.length; i++) power[Math.floor(i / STEP)] += data[i] * data[i] * twice
    let most = 0
    for (let i = 0; i < power.length - 15; i++) most = Math.max(most, power.slice(i, i + 16).reduce((sum, v) => sum + v, 0) / (16 * STEP))
    const db = v => Math.round(10 * Math.log10(v) * 10) / 10
    return { loud: Math.round((-0.691 + 10 * Math.log10(most)) * 10) / 10, peak: db(peak * peak) }
  }

  // Each of the TV's own, played by the TV's own code.
  window.ownSounds = async () => {
    const all = {}
    for (const [name, parts] of Object.entries(HafaSound.SOUNDS)) {
      all[name] = await measured(Math.max(...parts.map(part => part[3] + part[4])) / 1000 + 0.45, 1, (audio, out) => {
        const own = { state: 'running', currentTime: 0, sampleRate: audio.sampleRate, destination: out }
        for (const make of ['createGain', 'createOscillator', 'createBuffer', 'createBufferSource', 'createBiquadFilter']) own[make] = (...how) => audio[make](...how)
        const sound = HafaSound.createSound(function () { return own }, () => 0)
        sound.start()
        sound.play(name)
      })
    }
    return all
  }
  // A part of a file, as loud as the look plays it.
  window.filePart = async (bytes, from, long, gainOf) => {
    const data = Uint8Array.from(atob(bytes), c => c.charCodeAt(0)).buffer
    const buffer = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(data)
    return measured(long, buffer.numberOfChannels, (audio, out) => {
      const source = audio.createBufferSource()
      const loud = audio.createGain()
      loud.gain.value = gainOf(buffer)
      source.buffer = buffer
      source.connect(loud).connect(out)
      source.start(0, from, long)
    })
  }
}
/* c8 ignore stop */

export async function openMeter(browser) {
  const page = await browser.page({ width: 320, height: 200, url: 'about:blank' })
  await page.run(`${['live/sound.js', 'storybook/paint.js', 'storybook/figure.js', 'storybook/stage.js'].map(read).join('\n;\n')};(${inPage})();1`)
  return {
    own: () => page.run('ownSounds()'),
    // `gain` is written in the page's own words, and there `sound` is the whole file.
    part: (path, from, long, gain = '1') => page.run(`filePart('${readFileSync(path).toString('base64')}', ${from}, ${long}, sound => ${gain})`),
  }
}
