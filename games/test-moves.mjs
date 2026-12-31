// What people do in front of a TV, as the thirteen joints on the stage of 960 by 540, for the storybook figure: its test
// (games/storybook/) and its film (evidence/p27.4/). Made up, but for the two that are recorded: those are the joints the
// camera page's own model saw in two free videos. games/camera/README.md says which.

import { readFileSync } from 'node:fs'

export const STAND = [[480, 145], [434, 205], [526, 205], [418, 275], [542, 275], [410, 335], [550, 335], [452, 330], [508, 330], [450, 425], [510, 425], [448, 515], [512, 515]]
export const JOINT = { nose: 0, elbows: [3, 4], hands: [5, 6], hips: [7, 8], knees: [9, 10], feet: [11, 12] }
export const moved = (pose, changes) => pose.map((p, i) => (i in changes ? changes[i] : p))
const from = (pose, x, y = 0) => pose.map(p => [p[0] + x, p[1] + y])
const swing = (a, b, t) => a + (b - a) * (0.5 - 0.5 * Math.cos(Math.min(1, Math.max(0, t)) * Math.PI))

// What people do in front of a TV, as the thirteen joints at a time in ms. `null` for a joint nobody sees.
export const MOVES = {
  'standing still': () => STAND,
  'walking up': ms => from(STAND, swing(-330, 0, ms / 2500)).map(([x, y], i) => [x, i > 8 ? y - Math.max(0, Math.sin(ms / 130 + (i % 2) * Math.PI)) * 34 : y + Math.sin(ms / 65) * 4]),
  'a throw with the left': ms => thrown(ms, 0),
  'a throw with the right': ms => thrown(ms, 1),
  'clapping': ms => moved(STAND, { 5: [480 - 8 - 45 * Math.abs(Math.sin(ms / 110)), 240], 6: [480 + 8 + 45 * Math.abs(Math.sin(ms / 110)), 240] }),
  'leaning': ms => STAND.map(([x, y]) => [x + (515 - y) * 0.32 * Math.sin(ms / 420), y]),
  'turning sideways': ms => STAND.map(([x, y]) => [480 + (x - 480) * Math.cos(ms / 500), y]),
  'both arms up': ms => moved(STAND, { 3: [420, swing(275, 165, ms / 400)], 4: [540, swing(275, 165, ms / 400)], 5: [424, swing(335, 95, ms / 400)], 6: [536, swing(335, 95, ms / 400)] }),
  'on a chair': () => moved(STAND, { 9: [440, 350], 10: [520, 350], 11: [440, 440], 12: [520, 440] }),
  'half in the picture': () => moved(STAND, { 7: null, 8: null, 9: null, 10: null, 11: null, 12: null }),
  'a hand that comes and goes': ms => moved(STAND, { 5: Math.floor(ms / 200) % 2 ? null : [380, 220] }),
  // What a camera gets wrong: a hand that is somewhere else in one look, and the left one for the right one.
  'a hand at the wrong place': ms => (ms % 900 < 100 ? moved(STAND, { 5: [560, 90] }) : STAND),
  'hands mixed up': ms => (ms % 900 < 200 ? moved(STAND, { 5: STAND[6], 6: STAND[5], 3: STAND[4], 4: STAND[3] }) : STAND),
  'one side only': () => STAND.map((p, i) => (i !== 0 && i % 2 === 0 ? null : p)),
  // The camera changes its mind about who it sees, twice.
  'somebody walks through': ms => (ms > 900 && ms < 1300 ? from(STAND, 210, -20) : STAND),
}
function thrown(ms, right) {
  const t = ms % 1600
  const at = right ? 1 : 0
  const way = right ? 1 : -1
  const x = 480 + way * 70
  const back = (t - 1_000) / 500
  const palm = t < 700 ? [x + way * swing(0, 45, t / 700), swing(335, 260, t / 700)]
    : t < 1_000 ? [x + way * swing(45, -20, (t - 700) / 220), swing(260, 150, (t - 700) / 220)]
      : [x + way * swing(-20, 0, back), swing(150, 335, back)]
  return moved(STAND, { [JOINT.hands[at]]: palm, [JOINT.elbows[at]]: [(palm[0] + 480 + way * 46) / 2 + way * 12, (palm[1] + 205) / 2 + 10] })
}

// Recorded ones have shoulders, hips and feet only. As large as anybody else, with the shoulders where they stood at first.
const recording = JSON.parse(readFileSync(new URL('./camera/recorded.json', import.meta.url)))
function recorded(frames, begin) {
  const middle = (n, a, b) => (n[a] + n[b]) / 2
  const first = frames[0][1]
  const torso = Math.abs(middle(first, 7, 10) - middle(first, 1, 4))
  const scale = 125 / torso
  const [cx, cy] = [middle(first, 0, 3), middle(first, 1, 4)]
  return ms => {
    const at = frames[0][0] + begin + ms
    const [, n] = frames.findLast(([time]) => time <= at) ?? frames[0]
    const joint = i => [480 - (n[i * 3] - cx) * scale * 0.75, 205 + (n[i * 3 + 1] - cy) * scale] // Upright pictures, three to four.
    const [l, r, hl, hr, fl, fr] = [0, 1, 2, 3, 4, 5].map(joint)
    return [null, l, r, null, null, null, null, hl, hr, null, null, fl, fr]
  }
}
MOVES['recorded: hops'] = recorded(recording.hops, 4_000)
MOVES['recorded: lunges'] = recorded(recording.lunges, 2_000)

// The same as the camera page sends it: whole percents of its picture, some of them one beside. `torso`: how large somebody is
// in it, in percent of its height. 21 is where they should stand, and 13 is far away or a small child.
export function asSeen(points, { torso = 21, wide = 1.33, noise = Math.random } = {}) {
  const [x, y] = [125 / torso * wide, 125 / torso]
  const about = (n, size) => (Math.round(n / size) + Math.floor(noise() * 3) - 1) * size
  return points.map(p => p && [about(p[0], x), about(p[1], y)])
}
