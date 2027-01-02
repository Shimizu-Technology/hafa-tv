// Where the eye goes when a run is over. It stays on the way, between the walls. A test walks it along the whole course.
import { clamp, mix, smooth } from '../../../painting/mold.js'

export const ASIDE = 1.35 // So far from the middle of the way the eye may stand beside a lost lantern. The parapet begins at 2.5.
// eye: [x, y, z, turn x, turn y, turn z] as world.js wants it. at: where the runner is. pose: { x, deck }.
// The lantern is delivered: the eye goes round Pip on the same path, far enough away to show the whole dance, and later it draws back slowly, and the bay comes in.
export function feast(cam, at, stands, people, show, since) {
  const rise = show * smooth(0.9, 7, since ?? 0)
  return [at.x + mix(Math.min(cam.x, 2.6), stands + 1.5, show) + 0.5 * rise, at.y + mix(cam.y, 1.22, show) + 0.70 * rise, at.z - cam.z * (1 + 0.22 * show) + 1.0 * rise,
    mix(-cam.pitch, people > 1 ? 0.13 : 0.19, show) - 0.05 * rise, mix(-cam.yaw, people > 1 ? 0.80 : 0.70, show), -(cam.roll ?? 0)]
}
// A lantern that went out: the eye comes close and stays low, beside Pip. It looks round the high road instead of through it, and where the way goes down it stays above the boards behind Pip.
export function grief(eye, at, pose, people, sad, { roadAt, grade, raised, high }) {
  const back = people > 1 ? 3.9 : 3.0, here = -at.z, x = at.x + pose.x, middle = roadAt(here - back)
  const boards = high.find(one => [0, 0.5, 1].some(t => raised(here - back * t, one) > 0.05)), beside = boards && pose.x < 0.9 // The high road lies over the right lane.
  const aside = clamp(Math.min(x + (people > 1 ? 0.75 : 1.15), at.x + ASIDE), middle - ASIDE, Math.min(middle, at.x) + (beside ? 0.35 : ASIDE)) - x, turn = Math.atan2(aside, back) + (people > 1 ? 0.21 : 0.20)
  const stands = at.y + pose.deck, floor = Math.max(stands, grade(here - back) + (boards && !beside ? raised(here - back, boards) : 0))
  return [mix(eye[0], x + aside, sad), mix(eye[1], floor + 1.02, sad), mix(eye[2], at.z + back, sad), mix(eye[3], 0.02 - Math.atan2(floor - stands, back), sad), mix(eye[4], turn, sad), 0]
}
