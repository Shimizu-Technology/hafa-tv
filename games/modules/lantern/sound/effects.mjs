// The effects of Lantern Run, each as the recordings it's made of. make.mjs puts them one after the other into effects.m4a.
//
// An effect is { loud, long, takes }. `loud`: its loudest 0.4 s in LUFS, and that's how loud it is beside the music (-20).
// A take is a list of recordings laid over each other: [file, from, { db, speed, high, low, bell: [hz, dB], at, long }].
const fs = id => `freesound/${id}.mp3`, sfx = name => `opengameart/sfx100/${name}.ogg`, sfx2 = name => `opengameart/sfx100b/sfx100v2_${name}.ogg`
const rpg = name => `opengameart/rpg/OGG/${name}.ogg`, bang = name => `opengameart/bangs/${name}.ogg`, water = name => `opengameart/water/${name}.ogg`, steps = name => `opengameart/steps/${name}.ogg`

const boots = [0.51, 0.9, 1.37, 1.79, 2.23, 0.9]
const plank = [[sfx2('footstep_wood_03'), 0], [steps('wood03'), 0], [sfx2('footstep_wood_04'), 0], [steps('wood01'), 0], [steps('wood02'), 0], [rpg('footstep05'), 0]]
const wet = [[sfx2('footstep_wet_01'), 0.11], [sfx2('footstep_wet_02'), 0.13], [sfx2('footstep_wet_03'), 0]]
const whoosh = [0, 0.43, 0.86]

export const EFFECTS = {
  // What the feet say: boards, wet boards, stone.
  stepWood: { loud: -32, long: 0.26, takes: boots.map((from, i) => [[fs(521589), from, { high: 140, low: 4_500, bell: [700, 1], speed: i === 5 ? 0.9 : 1 }], [...plank[i], { high: 110, low: 4_500, db: -3, bell: [420, 1] }]]) },
  stepWet: { loud: -31, long: 0.3, takes: boots.map((from, i) => [[fs(521589), from, { high: 140, db: -3, speed: i === 5 ? 0.86 : 0.95 }], [...wet[i % 3], { high: 350, low: 6_500, speed: i < 3 ? 1 : 0.9 }]]) },
  stepStone: { loud: -32, long: 0.24, takes: [
    [[steps('stone01'), 0], [rpg('footstep07'), 0, { db: -6 }]], [[sfx2('footstep_01'), 0.12], [rpg('footstep00'), 0, { db: -4 }]], [[sfx2('footstep_02'), 0.12], [rpg('footstep02'), 0, { db: -4 }]],
    [[steps('stone01'), 0, { speed: 0.9 }], [rpg('footstep06'), 0, { db: -5 }]], [[rpg('footstep07'), 0], [sfx2('footstep_01'), 0.12, { db: -5, speed: 0.92 }]], [[rpg('footstep01'), 0], [sfx2('footstep_02'), 0.12, { db: -5, speed: 1.08 }]]
  ].map(take => take.map(([file, from, more = {}]) => [file, from, { high: 130, low: 4_500, ...more }])) },
  // What the body does.
  swish: { loud: -24, long: 0.34, takes: whoosh.map((from, i) => [[fs(486234), from, { high: 220, speed: 1.25 }], [rpg(['cloth3', 'cloth1', 'clothBelt2'][i]), [0, 0.12, 0.1][i], { db: -4, low: 6_000 }]]) },
  jump: { loud: -22, long: 0.5, takes: whoosh.map((from, i) => [[rpg(['footstep04', 'footstep05', 'footstep06'][i]), 0, { high: 120, db: -2 }], [fs(486234), from, { at: 0.05, high: 240, speed: 0.95 }], [rpg('dropLeather'), 0, { at: 0.03, db: -5, speed: 1 + i * 0.08 }]]) },
  landWood: { loud: -22.5, long: 0.45, takes: [[sfx2('wood_hit_02'), 0], [sfx('wooden_01'), 0], [sfx('wooded_box_open'), 0]].map((body, i) => [[...body, { high: 90, low: 3_500, bell: [380, 4] }], [fs(521589), boots[i], { at: 0.02, high: 200, db: -4 }], [fs(521589), boots[i + 2], { at: 0.07, high: 200, db: -7 }]]) },
  landStone: { loud: -22.5, long: 0.45, takes: [[sfx2('hit_02'), 0], [rpg('footstep08'), 0], [sfx('hit_04'), 0]].map((body, i) => [[...body, { high: 90, low: 4_000, bell: [420, 3] }], [sfx2('wood_hit_01'), 0, { db: -3, high: 90, low: 900, bell: [300, 4] }], [steps('stone01'), 0, { at: 0.03, db: -5 }], [sfx2(`stones_0${i + 1}`), 0, { at: 0.05, db: -13, low: 5_000 }]]) },
  duck: { loud: -22.5, long: 0.55, takes: ['cloth1', 'cloth3', 'clothBelt2'].map((cloth, i) => [[steps('gravel'), 0.05 * i, { high: 250, low: 5_000, speed: 1 + i * 0.07 }], [rpg(cloth), i ? 0 : 0.1, { db: -2 }], [fs(486234), whoosh[i], { at: 0.04, high: 200, speed: 0.8, db: -4 }]]) },
  // What the way does.
  near: { loud: -23, long: 0.5, takes: whoosh.map((from, i) => [[sfx2('air_02'), 0.02, { high: 300, low: 2_200, db: -3, speed: 0.85 + i * 0.1 }], [fs(486234), from, { high: 200, low: 2_600, speed: 0.7 }]]) },
  crate: { loud: -13, long: 1, takes: [
    [[fs(500902), 0, { high: 90, low: 8_000 }], [sfx2('wood_hit_02'), 0, { db: -4, bell: [320, 4] }]], [[fs(667652), 0, { high: 90, bell: [1_800, 4] }], [fs(66780), 0, { db: -6, low: 8_000 }]], [[fs(856630), 0.53, { high: 100 }], [fs(667654), 0, { db: -1, bell: [350, 3] }]]] },
  rail: { loud: -14, long: 0.6, takes: [[[sfx2('wood_hit_03'), 0, { low: 6_000 }], [sfx2('wood_hit_01'), 0, { high: 110, bell: [350, 4] }]], [[sfx('wooden_02'), 0, { high: 110 }], [sfx2('wood_01'), 0, { db: -4, low: 6_000 }]], [[sfx('wooden_03'), 0, { high: 110 }], [sfx2('wood_hit_02'), 0, { db: -3 }]]] },
  beam: { loud: -14, long: 0.8, takes: [[[sfx('slam_03'), 0, { high: 100, low: 5_000 }], [rpg('creak3'), 0, { at: 0.16, db: -8 }]], [[fs(667654), 0, { speed: 0.8, high: 90 }], [rpg('creak1'), 0.34, { at: 0.18, db: -9 }]], [[sfx('slam_02'), 0, { speed: 0.9, high: 100, low: 5_000 }], [rpg('creak2'), 0.5, { at: 0.15, db: -9 }]]] },
  scrape: { loud: -25, long: 0.45, takes: [[[rpg('creak1'), 0.14, { high: 250, low: 2_000, speed: 0.75 }], [fs(146805), 0.1, { db: -4, high: 200, speed: 1.2 }]], [[rpg('creak2'), 0.31, { high: 250, low: 2_000, speed: 0.75 }], [fs(146805), 0.24, { db: -4, high: 200, speed: 1.3 }]], [[rpg('creak3'), 0, { high: 250, low: 2_000, speed: 0.75 }], [fs(146805), 0.5, { db: -2, high: 200, speed: 1.1 }]]] },
  groan: { loud: -24, long: 0.5, takes: [[[rpg('creak2'), 0, { speed: 0.55, high: 160, low: 1_400, db: -3 }], [fs(486234), 0, { at: 0.06, high: 160, low: 2_000, speed: 0.6 }]], [[rpg('creak1'), 0.1, { speed: 0.5, high: 150, low: 1_200, db: -3 }], [fs(486234), 0.43, { at: 0.06, high: 150, low: 1_800, speed: 0.5 }]]] }, // A rail or a boom ahead.
  knock: { loud: -24, long: 0.35, takes: [[[fs(639428), 1.13, { high: 140, bell: [600, 5] }]], [[fs(639428), 0.49, { high: 140, bell: [600, 5] }]]] }, // Something blocks the way.
  barrel: { loud: -24, long: 2.8, takes: [[[fs(810894), 7.1, { high: 110, bell: [700, 8] }], [fs(810894), 15.8, { high: 500, low: 4_000, db: 4, speed: 1.2 }]]] },
  // The sea and the sky.
  wave: { loud: -25, long: 3.8, takes: [[[fs(847909), 13, { high: 130, low: 7_000, bell: [500, 3] }], [water('splash_11'), 0, { at: 1.5, db: -9, speed: 0.7 }]], [[fs(431851), 5, { high: 130, low: 7_500 }], [fs(847909), 27, { high: 120, low: 3_000, db: -2 }]]] },
  wash: { loud: -22, long: 1.2, takes: [[[water('splash_07'), 0, { low: 6_500, speed: 0.85 }], [water('splash_09'), 0, { db: -6 }]], [[water('splash_11'), 0, { low: 6_500, speed: 0.9 }], [water('splash_13'), 0, { db: -4, at: 0.1 }]]] },
  thunder: { loud: -22, long: 3.4, takes: [[[fs(696550), 2.2, { high: 75, bell: [420, 9], low: 5_000 }], [sfx2('thunder_01'), 0, { db: -6, high: 100 }]], [[fs(476739), 6.3, { high: 75, bell: [420, 10], low: 5_000 }]], [[fs(696550), 0, { high: 75, bell: [500, 9], speed: 0.9, low: 5_000 }]]] },
  // The light.
  flare: { loud: -17, long: 1.1, takes: [[[fs(761330), 2.72, { high: 160, low: 7_000, bell: [500, 4] }]], [[fs(761330), 6.45, { high: 160, low: 7_000, bell: [500, 4] }]]] },
  gone: { loud: -19, long: 0.8, takes: [[[fs(761330), 10.95, { high: 300, low: 4_500, speed: 1.15 }], [sfx2('air_01'), 0.1, { db: -12, low: 4_000 }]]] },
  tower: { loud: -15, long: 2.2, takes: [[[fs(761330), 14.6, { high: 120, low: 6_500, speed: 0.72, bell: [400, 5] }], [fs(761330), 12.85, { at: 0.25, high: 120, low: 6_000, speed: 0.6, db: -3 }]]] },
  // The feast.
  rise: { loud: -28, long: 1, takes: [[[fs(736643), 1.7, { high: 400, low: 7_000 }]], [[fs(736643), 1.2, { high: 400, low: 7_000, speed: 1.15 }]]] },
  burst: { loud: -16.5, long: 2, takes: [[[fs(169014), 1.47, { high: 85, bell: [450, 3] }], [bang('fw_06'), 0, { db: -7 }]], [[fs(736643), 2.76, { high: 85, bell: [450, 3] }]], [[fs(552699), 0, { high: 85, bell: [450, 3] }], [fs(169014), 3.8, { db: -3, high: 100 }]], [[fs(169014), 5.17, { high: 85, bell: [450, 3] }]]] },
  crackle: { loud: -27, long: 1.5, takes: [[[bang('fw_02'), 0.1, { high: 700, low: 7_000 }], [bang('fw_02'), 0.3, { at: 0.5, db: -5, high: 700, low: 6_000, speed: 0.9 }]], [[fs(461086), 5.7, { high: 500, low: 6_500 }], [bang('fw_02'), 0.2, { at: 0.3, db: -4, high: 800, low: 6_000, speed: 1.15 }]]] }
}
// Notes that the game plays itself, in the key of the place it's in: [who, pitch, eighths].
export const NOTES = {
  wood: { loud: -20, long: 1, notes: [['marimba', 72, 1]] },
  wood2: { loud: -20, long: 0.9, notes: [['marimba', 79, 1]] },
  string: { loud: -18, long: 1.4, notes: [['harp', 74, 3], ['guitar', 74, 3]] },
  bell: { loud: -19, long: 1.6, notes: [['glock', 84, 3], ['handchime', 84, 2]] },
  tick: { loud: -21, long: 0.22, notes: [['marimba', 84, 0.2], ['claves', null, 0.2]] },
  count: { loud: -18, long: 0.7, notes: [['marimba', 67, 1], ['block', null, 1]] },
  strum: { loud: -17, long: 1.5, notes: [60, 64, 67, 72].map((note, i) => ['guitar', note, 4, i * 0.07]).concat([['marimba', 72, 2]]) }
}
// Who plays them. `after`: how long it rings once it's let go. `eq`: what makes it sit in a small speaker. `which` of its recordings, or any.
export const PLAYERS = {
  guitar: { after: 0.35, eq: [['high', 140], ['bell', 260, { db: -3, q: 0.9 }], ['bell', 2_800, { db: 2.5, q: 0.8 }]] },
  marimba: { after: 1.2, eq: [['high', 130], ['bell', 1_900, { db: 3, q: 0.7 }]], which: /_loud_/ },
  harp: { after: 1.1, eq: [['high', 170], ['highshelf', 3_000, { db: 2 }]] },
  glock: { after: 1, eq: [['high', 600], ['highshelf', 5_500, { db: -5 }]] },
  handchime: { after: 0.9, eq: [['high', 250]] },
  claves: { after: 0.2, eq: [['high', 400]] },
  block: { after: 0.2, eq: [['high', 300]], which: /click_f_/ }
}
// What lies under the music, for cut.mjs: [file, from, seconds, lowest Hz, highest Hz, dB].
export const BEDS = {
  sea: [[fs(518467), 2, 30, 250, 5_000, 0]],
  storm: [[fs(646874), 2, 30, 170, 4_500, 0], [fs(620213), 2, 30, 200, 4_000, -1], [fs(870414), 4, 30, 400, 6_000, -6]]
}
