// The light of each place, and how one turns into the next on the way. A mood is a handful of colours and amounts; the run mixes them by distance.
import { aim, hex, light } from './light.js'
import { mix, smooth } from './mold.js'

// Where the places begin at the pace of this run, in metres, and how high the sea stands there. world.js knows it for each pace (COURSES).
// All single spots in this folder were chosen on the standard run: `real` says where one of them lies now, `standard` is the way back.
export const PLACES = { pier: 0, grove: 192, storm: 453, tower: 759, goal: 907 }
let course = { real: d => d, standard: d => d }
export function setCourse(next) { course = next; [PLACES.pier, PLACES.grove, PLACES.storm, PLACES.tower, PLACES.goal] = next.places }
export const real = d => course.real(d), standard = d => course.standard(d)
export const LEVEL = -2.55
export const levelAt = d => { const s = standard(d); return LEVEL - 1.25 * smooth(385, 440, s) + 1.25 * smooth(590, 690, s) }

const c = (value, times = 1) => hex(value).multiplyScalar(times)
const MOODS = {
  // Golden hour. The sun stands further to the side than the road ever points, so that nobody runs into the glare.
  pier: {
    uSunDir: aim(68, 31), uSunSpot: aim(36, 9.5), uSunColor: c('#ffdfb4', 1.34), uCool: c('#7a74d0', 0.52), uWarm: c('#f5b0a2', 0.36), uBounce: c('#d08a60', 0.34), uRim: c('#ffcf8f', 0.85), uOwn: 0, uFill: c('#ffc79a', 0.42),
    uHorizonSun: c('#f9bd7c', 0.94), uHorizonFar: c('#e8918f', 0.96), uMiddleSun: c('#ee9f74'), uMiddleFar: c('#8d5a93'), uTopSun: c('#94619a'), uTopFar: c('#3b3276'), uGlow: c('#ffb65c', 0.62),
    uBellySun: c([0.52, 0.17, 0.20]), uBellyFar: c([0.105, 0.060, 0.175]), uTopsSun: c([1.10, 0.52, 0.30]), uTopsFar: c([0.42, 0.20, 0.33]), uEdge: c([1.15, 0.62, 0.30]),
    uDeep: c('#1c5f7d'), uNight: c('#2c3f78'), uShallow: c('#35c2b4'), uFoam: c('#fff1dc'),
    uAir: [0.0036, 0.72, 26, 0], uSky: [0.20, 1, 0, 0.5], uWater: [0, 0.52, 1, 0], uWind: [0.55, 0.62, 0, 1], uWet: 0, glow: 0.20, shaft: 0.10, mirror: 1, lamp: 1,
  },
  // Under leaves. Green and gold, and the light falls in through holes.
  grove: {
    uSunDir: aim(42, 58), uSunSpot: aim(30, 15), uSunColor: c('#ffcf78', 1.75), uCool: c('#1c7488', 0.60), uWarm: c('#6fa070', 0.28), uBounce: c('#2f7564', 0.30), uRim: c('#ffd06a', 0.95), uOwn: 0.7, uFill: c('#b4e2d2', 0.40),
    uHorizonSun: c('#ffcb6c', 1.0), uHorizonFar: c('#2c8480', 0.60), uMiddleSun: c('#b9a858', 0.62), uMiddleFar: c('#1b5c68', 0.62), uTopSun: c('#2f7468', 0.56), uTopFar: c('#103a4c', 0.66), uGlow: c('#ffc458', 0.70),
    uBellySun: c([0.16, 0.24, 0.16]), uBellyFar: c([0.03, 0.12, 0.15]), uTopsSun: c([0.80, 0.56, 0.22]), uTopsFar: c([0.09, 0.28, 0.27]), uEdge: c([0.95, 0.68, 0.24]),
    uDeep: c('#0d4650'), uNight: c('#0a2f40'), uShallow: c('#1f6f66'), uFoam: c('#6fae98', 0.55),
    uAir: [0.0125, 0.80, 15, 0], uSky: [0.24, 0.4, 0, 0], uWater: [0, 0.06, 0.16, 0], uWind: [0.3, 0.3, 0, 0.55], uWet: 0.22, glow: 0.28, shaft: 0.16, mirror: 1, lamp: 1.15,
  },
  // The storm: slate and jade, a burning slit of evening under the clouds, and every lamp worth gold. The main light comes over the left shoulder, so that what lies ahead shows its face.
  storm: {
    uSunDir: aim(-128, 47), uSunSpot: aim(31, 4.5), uSunColor: c('#b4cfe6', 0.80), uCool: c('#3f5c96', 0.44), uWarm: c('#c98a6a', 0.26), uBounce: c('#2f5a6c', 0.30), uRim: c('#ffb46a', 1.05), uOwn: 0.25, uFill: c('#c6dcec', 0.50),
    uHorizonSun: c('#ffa855', 1.28), uHorizonFar: c('#3f7c80', 0.66), uMiddleSun: c('#4b5570', 0.62), uMiddleFar: c('#27385a', 0.66), uTopSun: c('#232c4a', 0.72), uTopFar: c('#141c38', 0.80), uGlow: c('#ff9a48', 0.46),
    uBellySun: c([0.040, 0.046, 0.088]), uBellyFar: c([0.014, 0.027, 0.060]), uTopsSun: c([0.150, 0.180, 0.250]), uTopsFar: c([0.052, 0.112, 0.160]), uEdge: c([1.35, 0.60, 0.22]),
    uDeep: c('#14505c'), uNight: c('#122c46'), uShallow: c('#2b8a84'), uFoam: c('#cfeae6'),
    uAir: [0.0085, 0.80, 20, 0], uSky: [0.085, 0, 1, 0], uWater: [1, 0.30, 0.55, 0], uWind: [-0.80, 0.66, 1.9, 2.3], uWet: 1, glow: 0.26, shaft: 0.05, mirror: 0, lamp: 1.5,
  },
  // After the storm: violet, stars, a last rose at the edge of the sea, and the tower.
  tower: {
    uSunDir: aim(-120, 44), uSunSpot: aim(34, 2.5), uSunColor: c('#b6b4f0', 0.66), uCool: c('#5650b8', 0.50), uWarm: c('#d27a8c', 0.32), uBounce: c('#5f4a86', 0.32), uRim: c('#ffae8a', 0.80), uOwn: 0.2, uFill: c('#d4c8ff', 0.46),
    uHorizonSun: c('#ff9d7c', 0.90), uHorizonFar: c('#a5648f', 0.70), uMiddleSun: c('#a1558f', 0.72), uMiddleFar: c('#54407f', 0.74), uTopSun: c('#372c6c', 0.80), uTopFar: c('#1b1a4a', 0.86), uGlow: c('#ff8f66', 0.40),
    uBellySun: c([0.20, 0.085, 0.20]), uBellyFar: c([0.045, 0.040, 0.125]), uTopsSun: c([0.66, 0.27, 0.32]), uTopsFar: c([0.17, 0.12, 0.27]), uEdge: c([1.0, 0.42, 0.32]),
    uDeep: c('#25407c'), uNight: c('#1d2358'), uShallow: c('#3a78a0'), uFoam: c('#e6dcf4'),
    uAir: [0.0050, 0.66, 26, 0], uSky: [0.16, 0, 0.12, 1], uWater: [0.18, 0.50, 0.75, 0], uWind: [0.1, 0.62, 0.35, 1.1], uWet: 0.45, glow: 0.27, shaft: 0.05, mirror: 1, lamp: 1.4,
  },
}
// From here to there it changes from one to the other. In between the main light goes nearly out, since it comes from somewhere else afterwards.
const TURNS = [['pier', 'grove', 176, 214], ['grove', 'storm', 418, 470], ['storm', 'tower', 738, 806]]

export const mood = { glow: 0.2, shaft: 0.1, lamp: 1, mirror: 1, storm: 0 }
function put(key, a, b, t) {
  const to = light[key]
  if (!to) { mood[key] = mix(a, b, t); return }
  if (typeof a === 'number') to.value = mix(a, b, t)
  else if (Array.isArray(a)) to.value.set(...a.map((one, i) => mix(one, b[i], t)))
  else if (key === 'uSunDir' || key === 'uSunSpot') to.value.copy(a).lerp(b, t).normalize()
  else to.value.copy(a).lerp(b, t)
}
export function setMood(here) {
  const distance = standard(here)
  let from = 'pier', to = 'pier', t = 0
  for (const [a, b, start, end] of TURNS) if (distance >= start) { from = a; to = b; t = smooth(start, end, distance) }
  const A = MOODS[from], B = MOODS[to]
  for (const key of Object.keys(A)) put(key, A[key], B[key], t)
  if (from !== to && from !== 'pier' && to === 'storm') { // The main light goes round behind: dim it on the way, and let it jump where nobody sees it.
    const low = Math.abs(t - 0.5) * 2
    light.uSunDir.value.copy(t < 0.5 ? A.uSunDir : B.uSunDir); light.uSunColor.value.copy(t < 0.5 ? A.uSunColor : B.uSunColor).multiplyScalar(smooth(0, 1, low))
  }
  mood.storm = light.uSky.value.z
  return mood
}
