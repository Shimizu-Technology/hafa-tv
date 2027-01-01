// Optional, visual-only starts for a camera game. Codes travel in the normally unused x and y of
// that game's wide pose packet, one per body place. The 69-number pose and the jump count are unchanged.
export const INTENT = Object.freeze({ none: 0, left: 1, right: 2, jump: 3, duck: 4, arms: 5 })
const SIDE_PREVIEW = 15
const SIDE_RELEASE = 9
const LOW_PREVIEW = 35
const ARMS_PREVIEW = 58
const MAX_GAP_MS = 220
const REARM_MS = 160

export function createIntent() {
  let before = null
  let side = 0
  const zone = value => value <= -SIDE_PREVIEW || (side < 0 && value < -SIDE_RELEASE) ? -1
    : value >= SIDE_PREVIEW || (side > 0 && value > SIDE_RELEASE) ? 1 : 0
  let sentAt = -Infinity
  let was = INTENT.none
  return (pose, at) => {
    if (!pose || ![0, 2, 3, 7, 8].includes(pose.sign)) {
      before = null
      return INTENT.none
    }
    if (!before || at - before.at > MAX_GAP_MS || at <= before.at) {
      side = zone(pose.side)
      before = { at, left: pose.left, right: pose.right, crouch: pose.crouch, lifting: pose.lifting, jump: pose.jump }
      return INTENT.none
    }
    const nextSide = zone(pose.side)
    const arm = Math.min(pose.left, pose.right)
    const wasArm = Math.min(before.left, before.right)
    const code = (pose.lifting || pose.jump) && !(before.lifting || before.jump) ? INTENT.jump
      : arm >= ARMS_PREVIEW && wasArm < ARMS_PREVIEW ? INTENT.arms
      : pose.crouch >= LOW_PREVIEW && before.crouch < LOW_PREVIEW ? INTENT.duck
      : nextSide !== side ? (nextSide < side ? INTENT.left : INTENT.right)
      : INTENT.none
    side = nextSide
    before = { at, left: pose.left, right: pose.right, crouch: pose.crouch, lifting: pose.lifting, jump: pose.jump }
    if (code === INTENT.none || (code === was && at - sentAt < REARM_MS)) return INTENT.none
    sentAt = at
    was = code
    return code
  }
}
