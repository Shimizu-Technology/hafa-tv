// Plays the notes of score.mjs on recordings, into arrays. make.mjs says which and writes the files.
import { RATE, add, convolve, fade, faster, filter, gain, loudness, randomFrom, read, ride, room, scale, silence, warm } from './dsp.mjs'

const EIGHTH = 0.25
// `early`: a bow or a breath needs a moment to speak, so it starts that much before the beat. `after`: how long it rings once it's let go.
// `wet`: how much of the room, in dB. `eq`: what makes it sit in a small speaker beside the others.
export const PLAYERS = {
  guitar: { after: 0.35, wet: -15, eq: [['high', 140], ['bell', 260, { db: -3, q: 0.9 }], ['bell', 2_800, { db: 2.5, q: 0.8 }]] },
  marimba: { after: 1.2, wet: -14, eq: [['high', 130], ['bell', 1_900, { db: 3, q: 0.7 }]] },
  balafon: { after: 1, wet: -15, eq: [['high', 180], ['bell', 2_400, { db: 2, q: 0.8 }]] },
  harp: { after: 1.1, wet: -12, eq: [['high', 170], ['highshelf', 3_000, { db: 2 }]] },
  glock: { after: 1, wet: -11, eq: [['high', 600], ['highshelf', 5_500, { db: -5 }]] },
  handchime: { after: 0.9, wet: -12, eq: [['high', 250]] },
  flute: { early: 0.05, after: 0.14, wet: -10, attack: 0.03, eq: [['high', 250], ['highshelf', 4_500, { db: -2 }]] },
  violins: { early: 0.075, after: 0.2, wet: -10, attack: 0.03, eq: [['high', 200], ['bell', 2_600, { db: 1.5 }], ['highshelf', 6_000, { db: -2 }]] },
  violas: { early: 0.08, after: 0.3, wet: -9, attack: 0.05, eq: [['high', 170], ['bell', 320, { db: -2 }]] },
  cellos: { early: 0.08, after: 0.3, wet: -9, attack: 0.05, eq: [['high', 110], ['bell', 260, { db: -2 }], ['bell', 1_400, { db: 2 }]] },
  cellotrem: { early: 0.05, after: 0.4, wet: -9, attack: 0.05, eq: [['high', 90], ['bell', 1_200, { db: 2 }]] },
  cellospic: { early: 0.012, after: 0.12, wet: -14, eq: [['high', 85], ['bell', 220, { db: -2 }], ['bell', 1_500, { db: 4, q: 0.7 }]], drive: 1.6 },
  violaspic: { early: 0.008, after: 0.1, wet: -14, eq: [['high', 180], ['bell', 1_800, { db: 2, q: 0.7 }]] },
  basspizz: { after: 0.18, wet: -24, eq: [['high', 60], ['bell', 700, { db: 5, q: 0.6 }], ['low', 3_800]], drive: 3 },
  bass: { early: 0.06, after: 0.25, wet: -18, attack: 0.04, eq: [['high', 55], ['bell', 600, { db: 4, q: 0.6 }]], drive: 2.5 },
  horn: { early: 0.05, after: 0.2, wet: -9, attack: 0.02, eq: [['high', 120], ['bell', 1_300, { db: 3, q: 0.7 }]] },
  trumpet: { early: 0.035, after: 0.14, wet: -10, attack: 0.015, eq: [['high', 220], ['highshelf', 5_000, { db: -3 }]] },
  timpani: { after: 1, wet: -12, eq: [['high', 60], ['bell', 320, { db: 3 }]], drive: 1.5 },
  giant: { after: 1, wet: -12, eq: [['high', 62], ['bell', 130, { db: -3 }], ['bell', 380, { db: 4, q: 0.7 }], ['bell', 2_500, { db: 3, q: 0.7 }]], drive: 2 },
  tom: { after: 0.8, wet: -14, eq: [['high', 80], ['bell', 420, { db: 3, q: 0.7 }]], drive: 1.5 },
  frame: { after: 0.7, wet: -14, eq: [['high', 70], ['bell', 350, { db: 3, q: 0.7 }]], drive: 1.5 },
  slit: { after: 0.6, wet: -14, eq: [['high', 80], ['bell', 600, { db: 4, q: 0.7 }]], drive: 2 },
  logdrum: { after: 0.4, wet: -14, eq: [['high', 120]] },
  conga: { after: 0.4, wet: -16, eq: [['high', 110]] },
  shaker: { after: 0.1, wet: -20, eq: [['high', 1_500], ['highshelf', 7_000, { db: -4 }]] },
  claves: { after: 0.2, wet: -15, eq: [['high', 400]] },
  block: { after: 0.2, wet: -14, eq: [['high', 300]] },
  clap: { after: 0.2, wet: -13, eq: [['high', 500]] },
  crash: { after: 1.5, wet: -14, eq: [['high', 300], ['highshelf', 7_000, { db: -3 }]] },
  swell: { after: 0.06, wet: -14, eq: [['high', 300]] },
}
// How long notes are sung: they begin gently, swell a little, and each lets go only when the next one has begun.
export const SUNG = {
  violins: { early: 0.1, after: 0.25, wet: -9.5, attack: 0.06, swell: 1.8, eq: [['high', 190], ['bell', 420, { db: 1.5, q: 0.8 }], ['bell', 2_200, { db: -2.5, q: 0.7 }], ['highshelf', 4_500, { db: -4 }]] },
  horn: { early: 0.07, after: 0.24, wet: -9, attack: 0.04, swell: 1.8, eq: [['high', 120], ['bell', 380, { db: 1.5, q: 0.8 }], ['bell', 1_300, { db: 1, q: 0.7 }]] },
  trumpet: { early: 0.055, after: 0.2, wet: -9.5, attack: 0.04, swell: 1.5, eq: [['high', 210], ['bell', 600, { db: 2, q: 0.8 }], ['bell', 2_000, { db: -2.5, q: 0.7 }], ['highshelf', 4_000, { db: -6 }]] }
}
export const KEPT = { giant: /Mallet_hit_(f|ff)_|Sticks_hit_(f|mf)_/, frame: /Hit_v3/, conga: /Conga_HitN_v3|Quinto_HitN_v3|Conga_HitFM_v2/, shaker: /LowFaster/, marimba: /_loud_/, balafon: /vl3/, horn: /_v3_|[DF]4_v1_/, trumpet: /_v3_/, block: /click_f_/, slit: /_v3_/, logdrum: /_ff_/, timpani: /_v4_|Timpani1_Hit_v3/, tom: /_v4_/, crash: /crash_hit_(ff|fff)_loose\./ }
export const IN = { swell: ['cymbal', /cresc/] }

// `catalog`: 'guitar/A4.flac' -> { at, sha256, midi, on, loud, long }. `home`: the folder they were put in.
export function band(catalog, home) {
  const used = new Set(), heard = new Map(), random = randomFrom(41), hall = room()
  const sound = name => { used.add(name); if (!heard.has(name)) heard.set(name, scale(read(`${home}/${name}`), gain(-20 - catalog[name].loud))); return heard.get(name) } // All equally strong.
  const list = by => { const [folder, which] = IN[by] ?? [by, KEPT[by]]; return Object.entries(catalog).filter(([name]) => name.startsWith(folder + '/') && (!which || which.test(name))) }

  // `sung`: as in SUNG. `loose`: how far from the beat a note may fall, in seconds, for bells that shouldn't tick like a clock.
  function notes(out, { by, notes, ends, sung, loose = 0 }, starts) {
    const own = sung ? SUNG[by] : PLAYERS[by], all = list(by)
    if (!own || all.length === 0) throw new Error(`nobody plays ${by}`)
    let last = null, drift = 0
    for (const [when, pitch, long, strong] of notes) {
      const tuned = typeof pitch === 'number'
      let few = tuned ? all.filter(([, one]) => one.midi !== undefined).sort((a, b) => Math.abs(a[1].midi - pitch) - Math.abs(b[1].midi - pitch)) : pitch ? all.filter(([name]) => name.includes(pitch)) : all
      if (tuned) few = few.filter(([, one]) => Math.abs(one.midi - few[0][1].midi) < 0.5)
      if (few.length > 1) few = few.filter(([name]) => name !== last)
      const [name, one] = few[Math.floor(random() * few.length)]
      last = name
      const data = sound(name), by2 = tuned ? 2 ** ((pitch - one.midi) / 12) : 1 + (random() - 0.5) * 0.02
      if (tuned && Math.abs(pitch - one.midi) > 7.1) throw new Error(`${by} has nothing near ${pitch}`)
      const made = faster(data, by2, Math.round(one.on * RATE), Math.round((long * EIGHTH + (own.early ?? 0) + own.after) * RATE))
      fade(made, own.attack ?? 0.001, Math.min(own.after, made.length / RATE * 0.8))
      if (own.swell && long >= 2) { const s = long * EIGHTH; ride(made, [[0, -own.swell], [(own.early ?? 0) + s * 0.45, 0], [(own.early ?? 0) + s, -own.swell * 0.7]]) }
      let at = starts + when * EIGHTH - (own.early ?? 0) + (random() - 0.5) * 0.008, soft = 1
      if (loose) { // A hand wanders a little before and behind the beat, and leans on some notes.
        drift = drift * 0.7 + (random() - 0.5) * loose * 1.4
        at += drift + (when % 2 ? loose * 0.4 : 0); soft = (when % 4 === 0 ? 1.1 : when % 1 ? 0.72 : 0.9) * (0.8 + random() * 0.4)
      }
      if (ends) { // A swell is loudest just when it's time.
        let most = 0, top = 0, sum = 0
        for (let i = 0; i < made.length; i++) { sum += (Math.abs(made[i]) - sum) * 0.0005; if (sum > most) { most = sum; top = i } }
        at = starts + (when + long) * EIGHTH - top / RATE
      }
      add(out, made, at, soft * strong ** 1.4 * (1 + (random() - 0.5) * 0.1))
    }
  }

  // One after the other, each over the end of the last, so it never stops.
  function bed(out, clip, [when, , long], starts) {
    const over = 1.5, step = clip.length / RATE - over
    for (let at = 0; at < long * EIGHTH; at += step) add(out, fade(Float32Array.from(clip), over, over), starts + when * EIGHTH + at)
  }

  // All parts of a piece, each as loud as it says, in its layer. `tail`: what still rings after the end.
  function piece({ seconds, parts, starts = 0, loops }, beds, tail = 0) {
    const layers = {}
    for (const part of parts) {
      // Only from its first note to its last, and what rings after that.
      const early = Math.max(0, (Math.min(...part.notes.map(one => one[0])) + starts) * EIGHTH - 3), late = Math.min(seconds + tail, (Math.max(...part.notes.map(one => one[0] + one[2])) + starts) * EIGHTH + 4)
      let out = silence(late - early)
      if (beds[part.by]) for (const note of part.notes) bed(out, beds[part.by], note, -early)
      else {
        notes(out, part, starts * EIGHTH - early)
        const own = part.sung ? SUNG[part.by] : PLAYERS[part.by]
        if (own.drive) out = warm(out, own.drive)
        for (const [type, hz, more] of own.eq) out = filter(out, type, hz, more)
        add(out, filter(convolve(out, hall), 'low', 5_000), 0, gain(own.wet))
      }
      if (part.ride) ride(out, part.ride.map(([at, by]) => [at - early, by]))
      scale(out, gain(part.loud - loudness(out)))
      const layer = layers[part.layer] ??= silence(seconds + tail)
      add(layer, out, early)
    }
    if (loops) for (const name in layers) { const all = layers[name], one = all.slice(0, Math.round(seconds * RATE)); add(one, all.subarray(one.length)); layers[name] = one }
    return layers
  }
  return { piece, notes, used, sound, hall, PLAYERS }
}
