// The numbers of one stretch with the camera on. They're kept in the page and gone with it.
//
//   look({ at, model })                          one picture went through the body model: when it was done, how long it took
//   jump({ takenAt, sentAt })  -> its number     sentAt is null in the counting test, where nothing is sent
//   answered(number, ms, ok)                     the server's answer to that press

export function share(values, part) {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * part))]
}

// How often something happened at the start and at the end of a stretch, since a phone that gets warm is slower at its end.
//
//   add(name, ms)      it happened now, and took so long
//   perSecond(name)    ten times as often as in a second, in the first ten seconds and in the last ten
//   half(name)         half of them took no longer, in both
const END_MS = 10_000
export function createEnds(now) {
  const from = now(), all = {}
  const both = name => {
    const to = now(), list = all[name] ?? []
    return [[from, Math.min(to, from + END_MS)], [Math.max(from, to - END_MS), to]].map(([a, b]) => ({ ms: b - a, took: list.filter(([at]) => at >= a && at <= b).map(([, ms]) => ms) }))
  }
  return {
    add(name, ms) { (all[name] ??= []).push([now(), ms]) },
    perSecond: name => both(name).map(({ ms, took }) => (ms ? 10_000 * took.length / ms : 0)),
    half: name => both(name).map(({ took }) => share(took, 0.5) ?? 0),
  }
}

const ms = value => (value === null ? 'no number' : `${Math.round(value)} ms`)
const time = msWhole => {
  const seconds = Math.round(msWhole / 1000)
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`
}
const MINUTE = 60_000

export function createNumbers(startedAt) {
  const looks = []
  const jumps = []
  let endedAt = null

  function summary(now) {
    const end = endedAt ?? now
    const perSecond = (from, to) => (to - from < 1000 ? null : looks.filter(({ at }) => at >= from && at < to).length / (to - from) * 1000)
    const minutes = []
    for (let from = startedAt; from + MINUTE <= end; from += MINUTE) {
      const models = looks.filter(({ at }) => at >= from && at < from + MINUTE).map(({ model }) => model)
      minutes.push({ looks: perSecond(from, from + MINUTE), model: share(models, 0.5) })
    }
    const models = looks.map(({ model }) => model)
    const toSent = jumps.map(({ takenAt, sentAt, foundAt }) => (sentAt ?? foundAt) - takenAt)
    const answers = jumps.filter(({ answer }) => answer !== undefined).map(({ answer }) => answer)
    return {
      ran: end - startedAt,
      looks: looks.length,
      looksPerSecond: perSecond(startedAt, end),
      model: { half: share(models, 0.5), most: share(models, 0.95) },
      toSent: { half: share(toSent, 0.5), most: share(toSent, 0.95) },
      answer: { half: share(answers, 0.5), most: share(answers, 0.95) },
      jumps: jumps.length,
      sent: jumps.filter(({ sentAt }) => sentAt !== null).length,
      taken: jumps.filter(({ ok }) => ok).length,
      minutes,
    }
  }

  return {
    look: look => { looks.push(look) },
    jump(jump) { return jumps.push(jump) - 1 },
    answered(number, answer, ok) { if (jumps[number]) Object.assign(jumps[number], { answer, ok }) },
    count: () => jumps.length,
    end(at) { endedAt ??= at },
    summary,
  }
}

// [what, value] rows, for the page and for copying. `about` has what only the page knows.
export function rowsOf(summary, about) {
  const { minutes } = summary
  const [first, last] = [minutes[0], minutes.at(-1)]
  const slower = minutes.length < 2 ? 'Needs 2 minutes or more'
    : `Minute 1: ${first.looks.toFixed(1)} pictures a second, ${ms(first.model)}. Minute ${minutes.length}: ${last.looks.toFixed(1)}, ${ms(last.model)}`
  const speed = ({ half, bodies, error }) => (error ? `didn't work: ${error}` : `${ms(half)}${bodies ? '' : ' (nobody in the picture)'}`)
  return [
    ['What', about.what],
    ['Pictures a second', summary.looksPerSecond === null ? 'no number' : summary.looksPerSecond.toFixed(1)],
    ['Model, half within', ms(summary.model.half)],
    ['Model, 95% within', ms(summary.model.most)],
    ['Processor', speed(about.speeds.CPU)],
    ['Graphics chip', speed(about.speeds.GPU)],
    ['Used', about.used === 'GPU' ? 'Graphics chip' : 'Processor'],
    [about.sends ? 'Picture to press sent, half within' : 'Picture to jump seen, half within', ms(summary.toSent.half)],
    [about.sends ? 'Picture to press sent, 95% within' : 'Picture to jump seen, 95% within', ms(summary.toSent.most)],
    ['Counted from', about.clock === 'camera' ? 'when the camera took the picture' : 'when the page got the picture. This browser doesn’t say when it was taken, so add the camera’s own delay'],
    ...(about.sends ? [
      ['Press to answer, half within', ms(summary.answer.half)],
      ['Press to answer, 95% within', ms(summary.answer.most)],
      ['Presses the game took', `${summary.taken} of ${summary.sent}`],
    ] : []),
    ['Jumps counted', String(summary.jumps)],
    ['Ran for', time(summary.ran)],
    ['Slower with time?', slower],
    ['Camera', about.camera],
  ]
}

export const textOf = rows => ['Hafa TV camera test', ...rows.map(([what, value]) => `${what}: ${value}`)].join('\n')
