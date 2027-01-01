// The few things a mix needs, on plain Float32Arrays at 48 kHz with one channel: reading, filters, room, loudness, writing.
// Only for make.mjs and check.mjs. Nothing here can be heard: everything goes from file to file.
import { execFileSync } from 'node:child_process'

export const RATE = 48_000
export const gain = db => 10 ** (db / 20)
export const db = value => 20 * Math.log10(Math.max(1e-9, value))
export const silence = seconds => new Float32Array(Math.round(seconds * RATE))

// One channel: the middle of however many there are.
export function read(path, { from = 0, long = null, rate = RATE } = {}) {
  const bytes = execFileSync('ffmpeg', ['-v', 'error', '-i', path, ...(from ? ['-ss', String(from)] : []), ...(long ? ['-t', String(long)] : []),
    '-ar', String(rate), '-c:a', 'pcm_f32le', '-f', 'wav', '-'], { maxBuffer: 1 << 30 })
  const channels = bytes.readUInt16LE(22), start = bytes.indexOf('data') + 8, out = new Float32Array(Math.floor((bytes.length - start) / 4 / channels))
  for (let i = 0; i < out.length; i++) { for (let k = 0; k < channels; k++) out[i] += bytes.readFloatLE(start + 4 * (i * channels + k)) / channels }
  return out
}

// Everybody's standard filters (RBJ cookbook). Gives back a new array.
export function filter(data, type, hz, { q = Math.SQRT1_2, db: lift = 0 } = {}) {
  const w = 2 * Math.PI * hz / RATE, c = Math.cos(w), s = Math.sin(w), a = s / (2 * q), A = 10 ** (lift / 40), r = 2 * Math.sqrt(A) * a
  const [b0, b1, b2, a0, a1, a2] = {
    low: () => [(1 - c) / 2, 1 - c, (1 - c) / 2, 1 + a, -2 * c, 1 - a],
    high: () => [(1 + c) / 2, -(1 + c), (1 + c) / 2, 1 + a, -2 * c, 1 - a],
    bell: () => [1 + a * A, -2 * c, 1 - a * A, 1 + a / A, -2 * c, 1 - a / A],
    lowshelf: () => [A * (A + 1 - (A - 1) * c + r), 2 * A * (A - 1 - (A + 1) * c), A * (A + 1 - (A - 1) * c - r), A + 1 + (A - 1) * c + r, -2 * (A - 1 + (A + 1) * c), A + 1 + (A - 1) * c - r],
    highshelf: () => [A * (A + 1 + (A - 1) * c + r), -2 * A * (A - 1 + (A + 1) * c), A * (A + 1 + (A - 1) * c - r), A + 1 - (A - 1) * c + r, 2 * (A - 1 - (A + 1) * c), A + 1 - (A - 1) * c - r],
  }[type]()
  const out = new Float32Array(data.length)
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0
  for (let i = 0; i < data.length; i++) {
    const y = (b0 * data[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0
    x2 = x1; x1 = data[i]; y2 = y1; y1 = y; out[i] = y
  }
  return out
}

// How loud an ear finds it, in LUFS (ITU-R BS.1770). One channel counts as the two speakers it comes out of.
export function powers(data, step = 0.1) {
  // The two filters of the standard, near enough to a tenth of a dB of ffmpeg's ebur128 (check.mjs compares them).
  const heard = filter(filter(data, 'highshelf', 1_500, { db: 4 }), 'high', 38, { q: 0.5 }), n = Math.round(step * RATE), out = []
  for (let i = 0; i < heard.length; i += n) {
    let sum = 0
    const end = Math.min(heard.length, i + n)
    for (let k = i; k < end; k++) sum += heard[k] * heard[k]
    out.push(2 * sum / n)
  }
  return out
}
const lufs = power => -0.691 + 10 * Math.log10(Math.max(1e-12, power))
const mean = list => list.reduce((sum, one) => sum + one, 0) / Math.max(1, list.length)
export function loudness(data) {
  const all = powers(data), blocks = all.slice(0, Math.max(1, all.length - 3)).map((_, i) => mean(all.slice(i, i + 4)))
  const loud = blocks.filter(one => lufs(one) > -70), gate = lufs(mean(loud)) - 10
  return lufs(mean(loud.filter(one => lufs(one) > gate)))
}
// The loudest 0.4 s.
export const loudest = data => { const all = powers(data, 0.05); return lufs(Math.max(...all.map((_, i) => all.slice(i, i + 8).reduce((a, b) => a + b, 0) / 8))) }
export const peak = data => data.reduce((most, one) => Math.max(most, Math.abs(one)), 0)
export function scale(data, by) { for (let i = 0; i < data.length; i++) data[i] *= by; return data }
export function add(to, data, at = 0, by = 1) {
  const from = Math.round(at * RATE)
  for (let i = Math.max(0, -from), end = Math.min(data.length, to.length - from); i < end; i++) to[from + i] += data[i] * by
  return to
}
export function fade(data, into, out) {
  const a = Math.round(into * RATE), b = Math.round(out * RATE)
  for (let i = 0; i < a && i < data.length; i++) data[i] *= Math.sin(Math.PI / 2 * i / a) ** 2
  for (let i = 0; i < b && i < data.length; i++) data[data.length - 1 - i] *= Math.sin(Math.PI / 2 * i / b) ** 2
  return data
}
// Loudness over time: [[seconds, dB], ...].
export function ride(data, points) {
  let k = 0
  for (let i = 0; i < data.length; i++) {
    const t = i / RATE
    while (k < points.length - 1 && t >= points[k + 1][0]) k++
    const [a, x] = points[k], [b, y] = points[Math.min(k + 1, points.length - 1)]
    data[i] *= gain(b > a && t > a ? x + (y - x) * Math.min(1, (t - a) / (b - a)) : x)
  }
  return data
}
// Played `by` times as fast, from `from` samples on. Four points and a curve between them.
export function faster(data, by, from = 0, most = Infinity) {
  const out = new Float32Array(Math.min(most, Math.max(0, Math.floor((data.length - from - 3) / by))))
  for (let i = 0; i < out.length; i++) {
    const at = from + i * by, k = Math.floor(at), x = at - k, a = data[k - 1] ?? 0, b = data[k], c = data[k + 1], d = data[k + 2]
    out[i] = b + 0.5 * x * (c - a + x * (2 * a - 5 * b + 4 * c - d + x * (3 * (b - c) + d - a)))
  }
  return out
}
export const warm = (data, drive) => { for (let i = 0; i < data.length; i++) data[i] = Math.tanh(data[i] * drive) / drive; return data } // Overtones, so that a small speaker tells of a low note.
// Turns down what sticks out above `top` dB, a little before it comes.
export function limit(data, top, release = 0.12) {
  const most = gain(top), ahead = Math.round(0.004 * RATE), back = Math.exp(-1 / (release * RATE)), need = new Float32Array(data.length)
  for (let i = 0; i < data.length; i++) need[i] = Math.min(1, most / Math.max(1e-9, Math.abs(data[i])))
  let now = 1
  const held = []
  let head = 0
  for (let i = 0; i < data.length + ahead; i++) {
    if (i < data.length) { while (held.length > head && need[held[held.length - 1]] >= need[i]) held.pop(); held.push(i) }
    if (held[head] < i - ahead) head++
    const k = i - ahead, want = need[held[Math.min(head, held.length - 1)]]
    now = want < now ? now + (want - now) * 0.03 : 1 - (1 - now) * back
    if (k >= 0) data[k] *= Math.min(now, need[k] < 1 ? Math.max(need[k], 0) : 1)
  }
  return data
}

function fft(re, im, back) {
  const n = re.length
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]] }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1, turn = (back ? 2 : -2) * Math.PI / size, cos = new Float64Array(half), sin = new Float64Array(half)
    for (let k = 0; k < half; k++) { cos[k] = Math.cos(turn * k); sin[k] = Math.sin(turn * k) }
    for (let i = 0; i < n; i += size) {
      for (let k = 0; k < half; k++) {
        const a = i + k, b = a + half, x = re[b] * cos[k] - im[b] * sin[k], y = re[b] * sin[k] + im[b] * cos[k]
        re[b] = re[a] - x; im[b] = im[a] - y; re[a] += x; im[a] += y
      }
    }
  }
}
export function convolve(data, answer) {
  const size = 2 ** Math.ceil(Math.log2(answer.length * 4)), step = size - answer.length, out = new Float32Array(data.length + answer.length)
  const hr = new Float64Array(size), hi = new Float64Array(size)
  hr.set(answer); fft(hr, hi)
  for (let at = 0; at < data.length; at += step) {
    const re = new Float64Array(size), im = new Float64Array(size)
    re.set(data.subarray(at, at + step)); fft(re, im)
    for (let i = 0; i < size; i++) { const x = re[i] * hr[i] - im[i] * hi[i]; im[i] = re[i] * hi[i] + im[i] * hr[i]; re[i] = x }
    fft(re, im, true)
    for (let i = 0; i < size && at + i < out.length; i++) out[at + i] += re[i] / size
  }
  return out
}
export function randomFrom(seed) {
  let n = seed >>> 0
  return () => { n = (Math.imul(n, 1_664_525) + 1_013_904_223) >>> 0; return n / 2 ** 32 }
}
// A wooden hall open to the sea: a few early answers, then a soft tail that loses its brightness first.
export function room(seconds = 1.3, seed = 7) {
  const out = silence(seconds * 1.2), random = randomFrom(seed)
  let low = 0
  for (let i = Math.round(0.018 * RATE); i < out.length; i++) {
    const t = i / RATE, dull = 0.55 - 0.42 * Math.min(1, t / seconds)
    low += (random() * 2 - 1 - low) * dull
    out[i] = low * 10 ** (-3 * t / seconds) * Math.min(1, t / 0.05)
  }
  for (const [at, by] of [[0.011, 2.2], [0.019, -1.7], [0.027, 1.5], [0.037, 1.1], [0.043, -0.9]]) out[Math.round(at * RATE)] += by
  const made = filter(out, 'high', 180)
  return scale(made, 1 / Math.sqrt(made.reduce((sum, one) => sum + one * one, 0)))
}

export function wav(data, rate = RATE) {
  const bytes = Buffer.alloc(44 + data.length * 4)
  bytes.write('RIFF', 0); bytes.writeUInt32LE(36 + data.length * 4, 4); bytes.write('WAVEfmt ', 8); bytes.writeUInt32LE(16, 16)
  bytes.writeUInt16LE(3, 20); bytes.writeUInt16LE(1, 22); bytes.writeUInt32LE(rate, 24); bytes.writeUInt32LE(rate * 4, 28); bytes.writeUInt16LE(4, 32); bytes.writeUInt16LE(32, 34)
  bytes.write('data', 36); bytes.writeUInt32LE(data.length * 4, 40)
  for (let i = 0; i < data.length; i++) bytes.writeFloatLE(data[i], 44 + i * 4)
  return bytes
}
