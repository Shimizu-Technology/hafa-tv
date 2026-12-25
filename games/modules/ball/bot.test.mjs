// How people play Beach Ball, for the harness in games/try and for rules.test.mjs. No tests in here.
// They're made up on their own and don't use anything of the computer players.

const [X, Y, WIDE] = [480, 304, 396]
const CRAB = 23
const LATE = 4 // They see what was there this many looks of 1/15 s ago.
const SKILL = {
  good: { every: 2, shake: 0.12, kick: 0.85, guess: 0.9, behind: true, dream: 0 },
  normal: { every: 4, shake: 0.35, kick: 0.6, guess: 0.4, behind: true, dream: 0.015 },
  slow: { every: 7, shake: 0.6, kick: 0.4, guess: 0.1, behind: true, dream: 0.04 },
  wanders: { every: 4, shake: 0.4, kick: 0.5, guess: 0.4, behind: true, dream: 0.05 },
  little: { every: 6, shake: 0.9, kick: 0.45, guess: 0, behind: false, dream: 0.05 },
}

export default {
  length: [150, 420],
  button: '.ball-kick',

  steer({ frame, state, id, me }) {
    if (!frame || frame[2].length !== state.crabs.length * 4) return null
    const i = state.crabs.findIndex(crab => crab.id === id)
    if (i === -1) return null
    if (me.typeName === 'untouched') return null
    const skill = SKILL[me.typeName] ?? SKILL.normal
    me.looks ??= []
    me.looks.push(frame)
    if (me.looks.length > (me.late ?? LATE) + 1) me.looks.shift()
    me.turns = (me.turns ?? 0) + 1
    if (me.hold > 0) me.hold -= 1
    const down = me.hold > 0
    if (me.thumb && me.turns % skill.every !== 0) return { ...me.thumb, down }
    const [now, before] = [me.looks[0], me.before ?? me.looks[0]]
    me.before = now
    const { team } = state.crabs[i]
    const way = team === 0 ? 1 : -1
    const at = n => ({ x: now[2][n * 4], y: now[2][n * 4 + 1] })
    const mine = at(i)
    const guess = skill.guess * 8 / (skill.every * 2)
    const ball = { x: now[1][0] + (now[1][0] - before[1][0]) * guess, y: now[1][1] + (now[1][1] - before[1][1]) * guess }
    const go = (x, y, hard = 1) => {
      if (Math.hypot(x, y) < 10) return me.thumb = { x: 0, y: 0 }
      const turn = Math.atan2(y, x) + (me.pick(1000) / 1000 - 0.5) * 2 * skill.shake
      return me.thumb = { x: Math.cos(turn) * 0.85 * hard, y: Math.sin(turn) * 0.85 * hard }
    }
    if (me.chance(skill.dream)) return { ...(me.thumb = { x: 0, y: 0 }), down }
    const [bx, by] = [ball.x - mine.x, ball.y - mine.y]
    const near = Math.hypot(bx, by)
    // Somebody of my team is nearer: stay behind the ball a little, but not always.
    const mates = state.crabs.map((_, n) => n).filter(n => n !== i && state.crabs[n].team === team && !(now[2][n * 4 + 3] & 1))
    const nearer = mates.filter(n => Math.hypot(ball.x - at(n).x, ball.y - at(n).y) < near - 20).length
    if (nearer > 0 && me.typeName !== 'little' && near > 90) {
      const own = X - way * WIDE
      return { ...go(own + (ball.x - own) * 0.5 - mine.x, Y + (ball.y - Y) * 0.6 + (i % 2 ? 50 : -50) - mine.y), down }
    }
    const goal = { x: X + way * (WIDE + 10), y: Y + (me.aim ?? 0) }
    if (me.chance(0.1)) me.aim = me.pick(100) - 50
    const long = Math.hypot(goal.x - ball.x, goal.y - ball.y) || 1
    const [gx, gy] = [(goal.x - ball.x) / long, (goal.y - ball.y) / long]
    const straight = (bx * gx + by * gy) / (near || 1)
    if (straight > 0.55 || !skill.behind) {
      if (near < 95 && !down && me.chance(skill.kick)) me.hold = 1 + me.pick(long > 300 ? 14 : 6)
      return { ...go(bx + gx * 20, by + gy * 20), down: me.hold > 0 }
    }
    const side = Math.sign(gx * -by + gy * bx) || 1
    if (straight < 0.1 && near < 140) return { ...go(bx - gy * side * 72 - gx * 20, by + gx * side * 72 - gy * 20), down }
    return { ...go(bx - gx * (CRAB + 40), by - gy * (CRAB + 40)), down }
  },
}

// One made-up person, for a test without the harness.
export function person(random, typeName = 'normal') {
  const chance = share => random() < share
  return { typeName, chance, pick: n => Math.floor(random() * n), knows: () => chance(0.75) }
}
